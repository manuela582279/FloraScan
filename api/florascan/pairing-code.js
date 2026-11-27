const postgres = require('postgres');
const { createPairingCodeApi } = require('../../lib/florascan');

let sql;
let schemaReady;

function getDatabase() {
  if (sql) return sql;

  const connectionString = process.env.DATABASE_URL || process.env.POSTGRES_URL;
  if (!connectionString) {
    throw new Error('Configure DATABASE_URL or POSTGRES_URL for the pairing-code API.');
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
        user_id BIGINT,
        pairing_code_hash TEXT,
        pairing_expires_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL,
        last_seen_at TIMESTAMPTZ NOT NULL
      )
    `.then(() => database`
      ALTER TABLE florascan_nfc_tags
      ADD COLUMN IF NOT EXISTS user_id BIGINT
    `).then(() => database`
      ALTER TABLE florascan_nfc_tags
      ADD COLUMN IF NOT EXISTS pairing_code_hash TEXT
    `).then(() => database`
      ALTER TABLE florascan_nfc_tags
      ADD COLUMN IF NOT EXISTS pairing_expires_at TIMESTAMPTZ
    `);
  }
  await schemaReady;
}

const pairingCodeApi = createPairingCodeApi({
  adminSecret: process.env.FLORASCAN_PAIRING_ADMIN_SECRET,
  async provisionTag(uid, codeHash, expiresAt) {
    const database = getDatabase();
    await ensureSchema(database);
    const result = await database`
      UPDATE florascan_nfc_tags
      SET pairing_code_hash = ${codeHash}, pairing_expires_at = ${expiresAt}
      WHERE uid = ${uid} AND user_id IS NULL
      RETURNING uid
    `;
    return result.count === 1;
  }
});

module.exports = async function handler(request, response) {
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Cache-Control', 'no-store');
  try {
    const result = await pairingCodeApi.handle({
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
    console.error('Flora Scan pairing-code API failed:', error);
    response.statusCode = 500;
    response.setHeader('Content-Type', 'application/json; charset=utf-8');
    response.end(JSON.stringify({ error: 'Não foi possível gerar o código de pareamento.' }));
  }
};
