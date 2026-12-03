const crypto = require('node:crypto');
const { promisify } = require('node:util');
const postgres = require('postgres');
const { hashPairingCode, normalizeNfcUid } = require('./florascan');

const SESSION_COOKIE = 'flora_scan_session';
const SESSION_DURATION_MS = 7 * 24 * 60 * 60 * 1000;
const PASSWORD_BYTES = 64;
const PASSWORD_OPTIONS = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const MAX_REQUEST_BYTES = 10 * 1024;
const scrypt = promisify(crypto.scrypt);
const DUMMY_SALT = Buffer.alloc(16, 0x5a);
const DUMMY_PASSWORD_HASH = crypto.scryptSync(
  'invalid-account-password',
  DUMMY_SALT,
  PASSWORD_BYTES,
  PASSWORD_OPTIONS
);
let sql;
let schemaReady;

class AuthError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function getDatabase() {
  if (sql) return sql;

  const connectionString = process.env.DATABASE_URL || process.env.POSTGRES_URL;
  if (!connectionString) {
    throw new Error('Configure DATABASE_URL or POSTGRES_URL for Vercel authentication.');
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
      CREATE TABLE IF NOT EXISTS users (
        id BIGSERIAL PRIMARY KEY,
        name TEXT NOT NULL CHECK (char_length(name) BETWEEN 2 AND 100),
        email TEXT NOT NULL UNIQUE,
        password_salt TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL
      )
    `.then(() => database`
      CREATE TABLE IF NOT EXISTS devices (
        device_id TEXT PRIMARY KEY,
        user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at TIMESTAMPTZ NOT NULL,
        UNIQUE (user_id)
      )
    `).then(() => database`
      CREATE TABLE IF NOT EXISTS florascan_nfc_tags (
        uid TEXT PRIMARY KEY,
        user_id BIGINT REFERENCES users(id) ON DELETE CASCADE,
        pairing_code_hash TEXT,
        pairing_expires_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL,
        last_seen_at TIMESTAMPTZ NOT NULL
      )
    `).then(() => database`
      ALTER TABLE florascan_nfc_tags
      ADD COLUMN IF NOT EXISTS user_id BIGINT REFERENCES users(id) ON DELETE CASCADE
    `).then(() => database`
      ALTER TABLE florascan_nfc_tags
      ADD COLUMN IF NOT EXISTS pairing_code_hash TEXT
    `).then(() => database`
      ALTER TABLE florascan_nfc_tags
      ADD COLUMN IF NOT EXISTS pairing_expires_at TIMESTAMPTZ
    `).then(() => database`
      CREATE TABLE IF NOT EXISTS sessions (
        token_hash TEXT PRIMARY KEY,
        user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        expires_at TIMESTAMPTZ NOT NULL,
        created_at TIMESTAMPTZ NOT NULL
      )
    `).then(() => database`
      CREATE INDEX IF NOT EXISTS sessions_expires_at_idx ON sessions (expires_at)
    `);
  }
  await schemaReady;
}

function sendJson(response, status, body, headers = {}) {
  response.statusCode = status;
  response.setHeader('Content-Type', 'application/json; charset=utf-8');
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('X-Content-Type-Options', 'nosniff');
  for (const [name, value] of Object.entries(headers)) {
    response.setHeader(name, value);
  }
  response.end(JSON.stringify(body));
}

function requestBody(request) {
  let body = request.body;
  if (typeof body === 'string') {
    try {
      body = JSON.parse(body);
    } catch {
      throw new AuthError(400, 'Os dados enviados são inválidos.');
    }
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new AuthError(400, 'Os dados enviados são inválidos.');
  }
  return body;
}

function validateCredentials(body, registering) {
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  const password = typeof body.password === 'string' ? body.password : '';

  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new AuthError(400, 'Informe um endereço de e-mail válido.');
  }
  if (password.length < 8 || password.length > 128) {
    throw new AuthError(400, 'A senha deve ter entre 8 e 128 caracteres.');
  }
  if (!registering) return { email, password };

  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (name.length < 2 || name.length > 100) {
    throw new AuthError(400, 'Informe seu nome (de 2 a 100 caracteres).');
  }
  return { email, password, name };
}

function validateDeviceCredentials(body) {
  const deviceId = normalizeNfcUid(body.deviceId);
  if (!deviceId) throw new AuthError(400, 'Informe um UID NFC hexadecimal válido.');
  const pairingCode = typeof body.pairingCode === 'string' ? body.pairingCode.trim() : '';
  if (!/^[A-Za-z0-9_-]{22}$/.test(pairingCode)) {
    throw new AuthError(400, 'Informe o código de pareamento válido recebido com o dispositivo.');
  }
  return { deviceId, pairingCode };
}

function getSessionToken(request) {
  const cookies = String(request.headers.cookie || '').split(';');
  for (const part of cookies) {
    const separator = part.indexOf('=');
    if (separator < 0 || part.slice(0, separator).trim() !== SESSION_COOKIE) continue;
    const token = part.slice(separator + 1).trim();
    return /^[A-Za-z0-9_-]{40,60}$/.test(token) ? token : null;
  }
  return null;
}

function sessionCookie(token) {
  return [
    `${SESSION_COOKIE}=${token}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Secure',
    `Max-Age=${Math.floor(SESSION_DURATION_MS / 1000)}`
  ].join('; ');
}

function expiredSessionCookie() {
  return [
    `${SESSION_COOKIE}=`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Secure',
    'Max-Age=0'
  ].join('; ');
}

function createSessionToken() {
  const token = crypto.randomBytes(32).toString('base64url');
  return {
    token,
    tokenHash: crypto.createHash('sha256').update(token).digest('hex')
  };
}

async function hashPassword(password, salt) {
  return scrypt(password, salt, PASSWORD_BYTES, PASSWORD_OPTIONS);
}

function publicUser(user) {
  return {
    id: Number(user.id),
    name: user.name,
    email: user.email,
    deviceId: user.device_id || null
  };
}

async function register(database, credentials) {
  const salt = crypto.randomBytes(16);
  const passwordHash = await hashPassword(credentials.password, salt);
  const createdAt = new Date();
  const expiresAt = new Date(Date.now() + SESSION_DURATION_MS);
  const session = createSessionToken();

  return database.begin(async (transaction) => {
    const [user] = await transaction`
      INSERT INTO users (name, email, password_salt, password_hash, created_at)
      VALUES (
        ${credentials.name},
        ${credentials.email},
        ${salt.toString('hex')},
        ${passwordHash.toString('hex')},
        ${createdAt}
      )
      RETURNING id, name, email
    `;
    await transaction`
      INSERT INTO sessions (token_hash, user_id, expires_at, created_at)
      VALUES (${session.tokenHash}, ${user.id}, ${expiresAt}, ${createdAt})
    `;

    return { user: { ...user, device_id: null }, token: session.token };
  });
}

async function pairDevice(database, userId, credentials) {
  await database.begin(async (transaction) => {
    const [account] = await transaction`
      SELECT id FROM users WHERE id = ${userId} FOR UPDATE
    `;
    if (!account) throw new AuthError(401, 'Entre na sua conta para vincular um dispositivo.');

    const [existingDevice] = await transaction`
      SELECT device_id FROM devices WHERE user_id = ${userId} LIMIT 1
    `;
    if (existingDevice) {
      throw new AuthError(409, 'Esta conta já possui um dispositivo vinculado.');
    }

    const [tag] = await transaction`
      SELECT uid, user_id, pairing_code_hash, pairing_expires_at
      FROM florascan_nfc_tags
      WHERE uid = ${credentials.deviceId}
      FOR UPDATE
    `;
    if (!tag) {
      throw new AuthError(400, 'Aproxime a etiqueta ao leitor FloraScan antes de vinculá-la.');
    }
    if (tag.user_id !== null) {
      throw new AuthError(409, 'Este dispositivo já está vinculado a outra conta.');
    }

    const submittedCodeHash = Buffer.from(hashPairingCode(credentials.pairingCode), 'hex');
    const storedCodeHash = tag.pairing_code_hash
      ? Buffer.from(tag.pairing_code_hash, 'hex')
      : Buffer.alloc(32);
    const pairingCodeMatches = submittedCodeHash.length === storedCodeHash.length &&
      crypto.timingSafeEqual(submittedCodeHash, storedCodeHash);
    if (!pairingCodeMatches ||
        !tag.pairing_expires_at ||
        new Date(tag.pairing_expires_at).getTime() <= Date.now()) {
      throw new AuthError(400, 'Código inválido ou expirado. Solicite um novo código de pareamento.');
    }

    const claimed = await transaction`
      UPDATE florascan_nfc_tags
      SET user_id = ${userId}, pairing_code_hash = NULL, pairing_expires_at = NULL
      WHERE uid = ${credentials.deviceId}
        AND user_id IS NULL
        AND pairing_code_hash = ${tag.pairing_code_hash}
        AND pairing_expires_at > ${new Date()}
    `;
    if (claimed.count !== 1) {
      throw new AuthError(409, 'Este dispositivo já está vinculado ou o código expirou.');
    }
    await transaction`
      INSERT INTO devices (device_id, user_id, created_at)
      VALUES (${credentials.deviceId}, ${userId}, ${new Date()})
    `;
  });
}

async function login(database, credentials) {
  const [user] = await database`
    SELECT id, name, email, password_salt, password_hash
    FROM users WHERE email = ${credentials.email}
  `;
  const salt = user ? Buffer.from(user.password_salt, 'hex') : DUMMY_SALT;
  const expectedHash = user ? Buffer.from(user.password_hash, 'hex') : DUMMY_PASSWORD_HASH;
  const submittedHash = await hashPassword(credentials.password, salt);
  const passwordMatches = submittedHash.length === expectedHash.length &&
    crypto.timingSafeEqual(submittedHash, expectedHash);

  if (!user || !passwordMatches) {
    throw new AuthError(401, 'E-mail ou senha inválidos.');
  }

  const [device] = await database`
    SELECT device_id FROM devices WHERE user_id = ${user.id} LIMIT 1
  `;
  const session = createSessionToken();
  const now = new Date();
  await database`
    INSERT INTO sessions (token_hash, user_id, expires_at, created_at)
    VALUES (
      ${session.tokenHash},
      ${user.id},
      ${new Date(now.getTime() + SESSION_DURATION_MS)},
      ${now}
    )
  `;
  return {
    user: { ...user, device_id: device ? device.device_id : null },
    token: session.token
  };
}

async function currentUser(database, request) {
  const token = getSessionToken(request);
  if (!token) return null;
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
  const [user] = await database`
    SELECT users.id, users.name, users.email, devices.device_id
    FROM sessions
    JOIN users ON users.id = sessions.user_id
    LEFT JOIN devices ON devices.user_id = users.id
    WHERE sessions.token_hash = ${tokenHash}
      AND sessions.expires_at > ${new Date()}
    LIMIT 1
  `;
  return user ? publicUser(user) : null;
}

async function logout(database, request) {
  const token = getSessionToken(request);
  if (token) {
    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
    await database`DELETE FROM sessions WHERE token_hash = ${tokenHash}`;
  }
}

function createAuthHandler(action) {
  return async function handler(request, response) {
    if (Number(request.headers['content-length'] || 0) > MAX_REQUEST_BYTES) {
      return sendJson(response, 413, { error: 'A solicitação excede o tamanho permitido.' });
    }

    try {
      const database = getDatabase();
      await ensureSchema(database);

      if (action === 'me') {
        if (request.method !== 'GET') {
          return sendJson(response, 405, { error: 'Método não permitido.' }, { Allow: 'GET' });
        }
        return sendJson(response, 200, { user: await currentUser(database, request) });
      }

      if (action === 'logout') {
        if (request.method !== 'POST') {
          return sendJson(response, 405, { error: 'Método não permitido.' }, { Allow: 'POST' });
        }
        await logout(database, request);
        return sendJson(response, 200, { ok: true }, { 'Set-Cookie': expiredSessionCookie() });
      }

      if (request.method !== 'POST') {
        return sendJson(response, 405, { error: 'Método não permitido.' }, { Allow: 'POST' });
      }
      if (!String(request.headers['content-type'] || '').toLowerCase().startsWith('application/json')) {
        return sendJson(response, 415, { error: 'Envie os dados no formato JSON.' });
      }

      if (action === 'device') {
        const user = await currentUser(database, request);
        if (!user) {
          throw new AuthError(401, 'Entre na sua conta para vincular um dispositivo.');
        }
        const credentials = validateDeviceCredentials(requestBody(request));
        try {
          await pairDevice(database, user.id, credentials);
        } catch (error) {
          if (error instanceof AuthError) throw error;
          if (error.code === '23505') {
            throw new AuthError(409, 'Este dispositivo já está vinculado a uma conta.');
          }
          throw error;
        }
        return sendJson(response, 200, {
          user: { ...user, deviceId: credentials.deviceId }
        });
      }

      const registering = action === 'register';
      const credentials = validateCredentials(requestBody(request), registering);
      let result;
      try {
        result = registering
          ? await register(database, credentials)
          : await login(database, credentials);
      } catch (error) {
        if (error instanceof AuthError) throw error;
        if (error.code === '23505') {
          throw new AuthError(409, 'Este e-mail ou dispositivo já está vinculado a uma conta.');
        }
        throw error;
      }

      return sendJson(
        response,
        registering ? 201 : 200,
        { user: publicUser({ ...result.user, device_id: result.user.device_id }) },
        { 'Set-Cookie': sessionCookie(result.token) }
      );
    } catch (error) {
      if (error instanceof AuthError) {
        return sendJson(response, error.status, { error: error.message });
      }
      console.error(`Flora Scan auth ${action} failed:`, error);
      return sendJson(response, 500, { error: 'Ocorreu um erro interno. Tente novamente.' });
    }
  };
}

module.exports = {
  AuthError,
  createAuthHandler,
  normalizeNfcUid,
  validateCredentials,
  validateDeviceCredentials
};
