const postgres = require('postgres');
const { createRfidApi } = require('../../lib/florascan');

let sql;
let schemaReady;

function getDatabase() {
  if (sql) return sql;

  const connectionString = process.env.DATABASE_URL || process.env.POSTGRES_URL;
  if (!connectionString) {
    throw new Error('Configure DATABASE_URL or POSTGRES_URL for the NFC webhook.');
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
    `;
  }
  await schemaReady;
}

const rfidApi = createRfidApi({
  webhookSecret: process.env.FLORASCAN_WEBHOOK_SECRET,
  async saveTag(uid) {
    const database = getDatabase();
    await ensureSchema(database);
    const now = new Date();
    const [inserted] = await database`
      INSERT INTO florascan_nfc_tags (uid, created_at, last_seen_at)
      VALUES (${uid}, ${now}, ${now})
      ON CONFLICT (uid) DO NOTHING
      RETURNING uid
    `;
    if (!inserted) {
      await database`
        UPDATE florascan_nfc_tags
        SET last_seen_at = ${now}
        WHERE uid = ${uid}
      `;
    }
    return { duplicate: !inserted };
  }
});

module.exports = async function handler(request, response) {
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Cache-Control', 'no-store');

  try {
    const result = await rfidApi.handle({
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
    console.error('Flora Scan NFC API failed:', error);
    response.statusCode = 500;
    response.setHeader('Content-Type', 'application/json; charset=utf-8');
    response.end(JSON.stringify({ error: 'Não foi possível registrar a etiqueta NFC.' }));
  }
};
