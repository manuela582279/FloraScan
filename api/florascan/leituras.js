const postgres = require('postgres');
const { createReadingApi } = require('../../lib/florascan');

let sql;
let schemaReady;

function getDatabase() {
  if (sql) return sql;

  const connectionString = process.env.DATABASE_URL || process.env.POSTGRES_URL;
  if (!connectionString) {
    throw new Error('Configure DATABASE_URL or POSTGRES_URL for the MQTT readings API.');
  }

  sql = postgres(connectionString, {
    ssl: 'require',
    max: 1,
    idle_timeout: 20,
    connect_timeout: 10,
    prepare: false
  });
  return sql;
}

async function ensureSchema(database) {
  if (!schemaReady) {
    schemaReady = database`
      CREATE TABLE IF NOT EXISTS florascan_nfc_tags (
        uid TEXT PRIMARY KEY,
        created_at TIMESTAMPTZ NOT NULL,
        last_seen_at TIMESTAMPTZ NOT NULL
      )
    `.then(() => database`
      CREATE TABLE IF NOT EXISTS florascan_readings (
        event_id TEXT PRIMARY KEY,
        ldr DOUBLE PRECISION NOT NULL CHECK (ldr >= 0),
        referencia_ldr DOUBLE PRECISION NOT NULL CHECK (referencia_ldr >= 0),
        modo TEXT NOT NULL CHECK (modo IN ('aleatorio', 'ok_fixo')),
        resultado TEXT NOT NULL CHECK (resultado IN ('OK', 'Atencao', 'Critico')),
        simulado BOOLEAN NOT NULL,
        device_uid TEXT,
        received_at TIMESTAMPTZ NOT NULL
      )
    `).then(() => database`
      ALTER TABLE florascan_readings
      ADD COLUMN IF NOT EXISTS device_uid TEXT
    `).then(() => database`
      CREATE INDEX IF NOT EXISTS florascan_readings_received_at_idx
      ON florascan_readings (received_at DESC)
    `);
  }
  await schemaReady;
}

function mapReading(row) {
  if (!row) return null;
  return {
    event_id: row.event_id,
    ldr: row.ldr,
    referencia_ldr: row.referencia_ldr,
    modo: row.modo,
    resultado: row.resultado,
    simulado: row.simulado,
    device_uid: row.device_uid || null,
    received_at: row.received_at
  };
}

const readingApi = createReadingApi({
  webhookSecret: process.env.FLORASCAN_WEBHOOK_SECRET,
  async getLatest() {
    const database = getDatabase();
    await ensureSchema(database);
    const [row] = await database`
      SELECT event_id, ldr, referencia_ldr, modo, resultado, simulado, device_uid, received_at
      FROM florascan_readings
      ORDER BY received_at DESC, event_id DESC
      LIMIT 1
    `;
    return mapReading(row);
  },
  async saveReading(reading) {
    const database = getDatabase();
    await ensureSchema(database);
    if (reading.deviceUid) {
      const [tag] = await database`
        SELECT uid FROM florascan_nfc_tags WHERE uid = ${reading.deviceUid}
      `;
      if (!tag) {
        const error = new Error('device_uid ainda não foi reconhecido pelo leitor NFC.');
        error.status = 400;
        throw error;
      }
    }
    const receivedAt = new Date();
    const [inserted] = await database`
      INSERT INTO florascan_readings
        (event_id, ldr, referencia_ldr, modo, resultado, simulado, device_uid, received_at)
      VALUES
        (${reading.eventId}, ${reading.ldr}, ${reading.referenciaLdr},
         ${reading.mode}, ${reading.result}, ${reading.simulated}, ${reading.deviceUid}, ${receivedAt})
      ON CONFLICT (event_id) DO NOTHING
      RETURNING event_id, ldr, referencia_ldr, modo, resultado, simulado, device_uid, received_at
    `;

    if (inserted) {
      return { duplicate: false, reading: mapReading(inserted) };
    }

    const [existing] = await database`
      SELECT event_id, ldr, referencia_ldr, modo, resultado, simulado, device_uid, received_at
      FROM florascan_readings
      WHERE event_id = ${reading.eventId}
    `;
    if (!existing) throw new Error('Duplicate MQTT reading was not available after insert conflict.');
    return { duplicate: true, reading: mapReading(existing) };
  }
});

module.exports = async function handler(request, response) {
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Cache-Control', 'no-store');

  try {
    const result = await readingApi.handle({
      method: request.method,
      headers: request.headers,
      body: request.body
    });
    response.statusCode = result.status;
    for (const [name, value] of Object.entries(result.headers || {})) {
      response.setHeader(name, value);
    }
    response.setHeader('Content-Type', 'application/json; charset=utf-8');
    response.end(JSON.stringify(result.body));
  } catch (error) {
    console.error('Flora Scan MQTT API failed:', error);
    response.statusCode = 500;
    response.setHeader('Content-Type', 'application/json; charset=utf-8');
    response.end(JSON.stringify({ error: 'Não foi possível consultar ou salvar a leitura.' }));
  }
};
