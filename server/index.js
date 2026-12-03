const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { promisify } = require('node:util');
const Database = require('better-sqlite3');
const {
  ReadingRequestError,
  createPairingCodeApi,
  createReadingApi,
  createRfidApi,
  hashPairingCode,
  normalizeNfcUid
} = require('../lib/florascan');

const scrypt = promisify(crypto.scrypt);
const SESSION_COOKIE = 'flora_scan_session';
const SESSION_DURATION_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_REQUEST_BYTES = 10 * 1024;
const PASSWORD_BYTES = 64;
const PASSWORD_OPTIONS = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const DUMMY_SALT = Buffer.alloc(16, 0x5a);
const DUMMY_PASSWORD_HASH = crypto.scryptSync(
  'invalid-account-password',
  DUMMY_SALT,
  PASSWORD_BYTES,
  PASSWORD_OPTIONS
);
const PUBLIC_FILES = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/index.html', ['index.html', 'text/html; charset=utf-8']],
  ['/manifest.json', ['manifest.json', 'application/manifest+json; charset=utf-8']],
  ['/css/styles.css', ['css/styles.css', 'text/css; charset=utf-8']],
  ['/js/auth.js', ['js/auth.js', 'text/javascript; charset=utf-8']],
  ['/js/readings.js', ['js/readings.js', 'text/javascript; charset=utf-8']],
  ['/js/interface.js', ['js/interface.js', 'text/javascript; charset=utf-8']],
  ['/js/dashboard.js', ['js/dashboard.js', 'text/javascript; charset=utf-8']],
  ['/js/device.js', ['js/device.js', 'text/javascript; charset=utf-8']]
]);

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function createDatabase(dbPath) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new Database(dbPath);
  db.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;

    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL CHECK (length(name) BETWEEN 2 AND 100),
      email TEXT NOT NULL COLLATE NOCASE UNIQUE,
      password_salt TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS devices (
      device_id TEXT PRIMARY KEY COLLATE NOCASE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS nfc_tags (
      uid TEXT PRIMARY KEY COLLATE NOCASE,
      user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
      pairing_code_hash TEXT,
      pairing_expires_at TEXT,
      created_at TEXT NOT NULL,
      last_seen_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at INTEGER NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS sessions_expires_at_idx
      ON sessions(expires_at);

    CREATE TABLE IF NOT EXISTS florascan_readings (
      event_id TEXT PRIMARY KEY,
      ldr REAL NOT NULL CHECK (ldr >= 0),
      referencia_ldr REAL NOT NULL CHECK (referencia_ldr >= 0),
      modo TEXT NOT NULL CHECK (modo IN ('aleatorio', 'ok_fixo')),
      resultado TEXT NOT NULL CHECK (resultado IN ('OK', 'Atencao', 'Critico')),
      simulado INTEGER NOT NULL CHECK (simulado IN (0, 1)),
      device_uid TEXT,
      received_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS florascan_readings_received_at_idx
      ON florascan_readings(received_at);
  `);
  const tagColumns = db.prepare('PRAGMA table_info(nfc_tags)').all();
  if (!tagColumns.some((column) => column.name === 'pairing_code_hash')) {
    db.exec('ALTER TABLE nfc_tags ADD COLUMN pairing_code_hash TEXT');
  }
  if (!tagColumns.some((column) => column.name === 'pairing_expires_at')) {
    db.exec('ALTER TABLE nfc_tags ADD COLUMN pairing_expires_at TEXT');
  }
  const readingColumns = db.prepare('PRAGMA table_info(florascan_readings)').all();
  if (!readingColumns.some((column) => column.name === 'device_uid')) {
    db.exec('ALTER TABLE florascan_readings ADD COLUMN device_uid TEXT');
  }
  db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(Date.now());
  return db;
}

function sendJson(response, status, body, headers = {}) {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...headers
  });
  response.end(JSON.stringify(body));
}

function getCookies(request) {
  return Object.fromEntries(
    (request.headers.cookie || '')
      .split(';')
      .map((part) => part.trim())
      .filter(Boolean)
      .map((part) => {
        const separator = part.indexOf('=');
        return separator === -1
          ? [part, '']
          : [part.slice(0, separator), part.slice(separator + 1)];
      })
  );
}

function sessionCookie(token, request) {
  const secure = process.env.NODE_ENV === 'production' || Boolean(request.socket.encrypted);
  return [
    `${SESSION_COOKIE}=${token}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${Math.floor(SESSION_DURATION_MS / 1000)}`,
    secure ? 'Secure' : ''
  ].filter(Boolean).join('; ');
}

function expiredSessionCookie(request) {
  const secure = process.env.NODE_ENV === 'production' || Boolean(request.socket.encrypted);
  return [
    `${SESSION_COOKIE}=`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=0',
    secure ? 'Secure' : ''
  ].filter(Boolean).join('; ');
}

function checkRateLimit(request, rateLimits, now) {
  const key = `${request.socket.remoteAddress || 'unknown'}:${new URL(request.url, 'http://localhost').pathname}`;
  const current = rateLimits.get(key);
  if (!current || now - current.startedAt >= 15 * 60 * 1000) {
    rateLimits.set(key, { startedAt: now, count: 1 });
    return;
  }
  if (current.count >= 12) {
    throw new HttpError(429, 'Muitas tentativas. Aguarde alguns minutos e tente novamente.');
  }
  current.count += 1;
}

async function readJson(request) {
  if (!String(request.headers['content-type'] || '').toLowerCase().startsWith('application/json')) {
    throw new HttpError(415, 'Envie os dados no formato JSON.');
  }
  if (Number(request.headers['content-length'] || 0) > MAX_REQUEST_BYTES) {
    throw new HttpError(413, 'A solicitação excede o tamanho permitido.');
  }

  const chunks = [];
  let length = 0;
  for await (const chunk of request) {
    length += chunk.length;
    if (length > MAX_REQUEST_BYTES) {
      throw new HttpError(413, 'A solicitação excede o tamanho permitido.');
    }
    chunks.push(chunk);
  }

  try {
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new Error('Expected a JSON object');
    }
    return body;
  } catch {
    throw new HttpError(400, 'Os dados enviados são inválidos.');
  }
}

function validateCredentials(body, registering) {
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  const password = typeof body.password === 'string' ? body.password : '';

  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new HttpError(400, 'Informe um endereço de e-mail válido.');
  }
  if (password.length < 8 || password.length > 128) {
    throw new HttpError(400, 'A senha deve ter entre 8 e 128 caracteres.');
  }

  if (!registering) return { email, password };

  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (name.length < 2 || name.length > 100) {
    throw new HttpError(400, 'Informe seu nome (de 2 a 100 caracteres).');
  }
  return { email, password, name };
}

function validateDeviceCredentials(body) {
  const deviceId = normalizeNfcUid(body.deviceId);
  if (!deviceId) throw new HttpError(400, 'Informe um UID NFC hexadecimal válido.');
  const pairingCode = typeof body.pairingCode === 'string' ? body.pairingCode.trim() : '';
  if (!/^[A-Za-z0-9_-]{22}$/.test(pairingCode)) {
    throw new HttpError(400, 'Informe o código de pareamento válido recebido com o dispositivo.');
  }
  return { deviceId, pairingCode };
}

async function hashPassword(password, salt) {
  return scrypt(password, salt, PASSWORD_BYTES, PASSWORD_OPTIONS);
}

function createApplication(options = {}) {
  const root = path.resolve(__dirname, '..');
  const dbPath = options.dbPath || process.env.FLORASCAN_DB_PATH ||
    path.join(root, 'data', 'florascan.sqlite');
  const db = createDatabase(dbPath);
  const rateLimits = new Map();
  const webhookSecret = options.webhookSecret ?? process.env.FLORASCAN_WEBHOOK_SECRET;
  const pairingCodeApi = createPairingCodeApi({
    adminSecret: options.pairingAdminSecret ?? process.env.FLORASCAN_PAIRING_ADMIN_SECRET,
    async provisionTag(uid, codeHash, expiresAt) {
      const result = db.prepare(`
        UPDATE nfc_tags
        SET pairing_code_hash = ?, pairing_expires_at = ?
        WHERE uid = ? AND user_id IS NULL
      `).run(codeHash, expiresAt.toISOString(), uid);
      return result.changes === 1;
    }
  });
  const readingApi = createReadingApi({
    webhookSecret,
    async getLatest() {
      return db.prepare(`
        SELECT event_id, ldr, referencia_ldr, modo, resultado, simulado, device_uid, received_at
        FROM florascan_readings
        ORDER BY received_at DESC, rowid DESC
        LIMIT 1
      `).get() || null;
    },
    async saveReading(reading) {
      if (reading.deviceUid && !db.prepare('SELECT 1 FROM nfc_tags WHERE uid = ?').get(reading.deviceUid)) {
        throw new ReadingRequestError(400, 'device_uid ainda não foi reconhecido pelo leitor NFC.');
      }
      const receivedAt = new Date().toISOString();
      const inserted = db.prepare(`
        INSERT INTO florascan_readings
          (event_id, ldr, referencia_ldr, modo, resultado, simulado, device_uid, received_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(event_id) DO NOTHING
      `).run(
        reading.eventId,
        reading.ldr,
        reading.referenciaLdr,
        reading.mode,
        reading.result,
        reading.simulated ? 1 : 0,
        reading.deviceUid,
        receivedAt
      );
      const saved = db.prepare(`
        SELECT event_id, ldr, referencia_ldr, modo, resultado, simulado, device_uid, received_at
        FROM florascan_readings
        WHERE event_id = ?
      `).get(reading.eventId);
      if (!saved) throw new Error('Stored MQTT reading was not available after insert.');
      return { duplicate: inserted.changes === 0, reading: saved };
    }
  });
  const rfidApi = createRfidApi({
    webhookSecret,
    async saveTag(uid) {
      const now = new Date().toISOString();
      const inserted = db.prepare(`
        INSERT INTO nfc_tags (uid, created_at, last_seen_at)
        VALUES (?, ?, ?)
        ON CONFLICT(uid) DO NOTHING
      `).run(uid, now, now);
      if (inserted.changes === 0) {
        db.prepare('UPDATE nfc_tags SET last_seen_at = ? WHERE uid = ?').run(now, uid);
      }
      return { duplicate: inserted.changes === 0 };
    }
  });

  function getCurrentUser(request) {
    const token = getCookies(request)[SESSION_COOKIE];
    if (!token || !/^[A-Za-z0-9_-]{40,60}$/.test(token)) return null;

    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
    const session = db.prepare(`
      SELECT users.id, users.name, users.email, devices.device_id
      FROM sessions
      JOIN users ON users.id = sessions.user_id
      LEFT JOIN devices ON devices.user_id = users.id
      WHERE sessions.token_hash = ? AND sessions.expires_at > ?
    `).get(tokenHash, Date.now());

    if (!session) {
      db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
      return null;
    }
    return {
      id: Number(session.id),
      name: session.name,
      email: session.email,
      deviceId: session.device_id || null
    };
  }

  async function createSession(userId, request, response) {
    const token = crypto.randomBytes(32).toString('base64url');
    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
    const now = Date.now();
    db.prepare(`
      INSERT INTO sessions (token_hash, user_id, expires_at, created_at)
      VALUES (?, ?, ?, ?)
    `).run(tokenHash, userId, now + SESSION_DURATION_MS, new Date(now).toISOString());
    response.setHeader('Set-Cookie', sessionCookie(token, request));
  }

  async function register(body, request, response) {
    const credentials = validateCredentials(body, true);
    const salt = crypto.randomBytes(16);
    const passwordHash = await hashPassword(credentials.password, salt);
    const createdAt = new Date().toISOString();
    let result;
    try {
      result = db.prepare(`
        INSERT INTO users (name, email, password_salt, password_hash, created_at)
        VALUES (?, ?, ?, ?, ?)
      `).run(
        credentials.name,
        credentials.email,
        salt.toString('hex'),
        passwordHash.toString('hex'),
        createdAt
      );
    } catch (error) {
      if (String(error.message).includes('UNIQUE constraint failed')) {
        throw new HttpError(409, 'Este e-mail já está vinculado a uma conta.');
      }
      throw error;
    }

    const userId = Number(result.lastInsertRowid);
    await createSession(userId, request, response);
    return {
      id: userId,
      name: credentials.name,
      email: credentials.email,
      deviceId: null
    };
  }

  async function pairDevice(body, request) {
    const credentials = validateDeviceCredentials(body);
    const user = getCurrentUser(request);
    if (!user) throw new HttpError(401, 'Entre na sua conta para vincular um dispositivo.');

    db.exec('BEGIN IMMEDIATE');
    try {
      if (db.prepare('SELECT 1 FROM devices WHERE user_id = ?').get(user.id)) {
        throw new HttpError(409, 'Esta conta já possui um dispositivo vinculado.');
      }

      const tag = db.prepare(`
        SELECT user_id, pairing_code_hash, pairing_expires_at
        FROM nfc_tags WHERE uid = ?
      `).get(credentials.deviceId);
      if (!tag) {
        throw new HttpError(400, 'Aproxime a etiqueta ao leitor FloraScan antes de vinculá-la.');
      }
      if (tag.user_id !== null) {
        throw new HttpError(409, 'Este dispositivo já está vinculado a outra conta.');
      }

      const submittedCodeHash = Buffer.from(hashPairingCode(credentials.pairingCode), 'hex');
      const storedCodeHash = tag.pairing_code_hash
        ? Buffer.from(tag.pairing_code_hash, 'hex')
        : Buffer.alloc(32);
      const pairingCodeMatches = submittedCodeHash.length === storedCodeHash.length &&
        crypto.timingSafeEqual(submittedCodeHash, storedCodeHash);
      if (!pairingCodeMatches ||
          !tag.pairing_expires_at ||
          Date.parse(tag.pairing_expires_at) <= Date.now()) {
        throw new HttpError(400, 'Código inválido ou expirado. Solicite um novo código de pareamento.');
      }

      const claimedTag = db.prepare(`
        UPDATE nfc_tags
        SET user_id = ?, pairing_code_hash = NULL, pairing_expires_at = NULL
        WHERE uid = ? AND user_id IS NULL
          AND pairing_code_hash = ?
          AND pairing_expires_at > ?
      `).run(
        user.id,
        credentials.deviceId,
        tag.pairing_code_hash,
        new Date().toISOString()
      );
      if (claimedTag.changes !== 1) {
        throw new HttpError(409, 'Este dispositivo já está vinculado ou o código expirou.');
      }
      db.prepare(`
        INSERT INTO devices (device_id, user_id, created_at)
        VALUES (?, ?, ?)
      `).run(credentials.deviceId, user.id, new Date().toISOString());
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      if (String(error.message).includes('UNIQUE constraint failed')) {
        throw new HttpError(409, 'Este dispositivo já está vinculado a uma conta.');
      }
      throw error;
    }

    return {
      id: user.id,
      name: user.name,
      email: user.email,
      deviceId: credentials.deviceId
    };
  }

  async function login(body, request, response) {
    const credentials = validateCredentials(body, false);
    const user = db.prepare(`
      SELECT id, name, email, password_salt, password_hash
      FROM users
      WHERE email = ?
    `).get(credentials.email);

    const salt = user ? Buffer.from(user.password_salt, 'hex') : DUMMY_SALT;
    const expectedHash = user
      ? Buffer.from(user.password_hash, 'hex')
      : DUMMY_PASSWORD_HASH;
    const submittedHash = await hashPassword(credentials.password, salt);
    const passwordMatches = submittedHash.length === expectedHash.length &&
      crypto.timingSafeEqual(submittedHash, expectedHash);

    if (!user || !passwordMatches) {
      throw new HttpError(401, 'E-mail ou senha inválidos.');
    }

    await createSession(Number(user.id), request, response);
    const device = db.prepare('SELECT device_id FROM devices WHERE user_id = ?').get(user.id);
    return {
      id: Number(user.id),
      name: user.name,
      email: user.email,
      deviceId: device ? device.device_id : null
    };
  }

  async function handleRequest(request, response) {
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('X-Frame-Options', 'DENY');
    response.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    response.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self' https://cdnjs.cloudflare.com https://cdn.jsdelivr.net; " +
      "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; " +
      "img-src 'self' data: blob:; connect-src 'self'; media-src 'self' blob:; " +
      "object-src 'none'; base-uri 'self'; frame-ancestors 'none'"
    );

    const url = new URL(request.url, 'http://localhost');
    try {
      if (url.pathname.startsWith('/api/')) {
        if (url.pathname === '/api/florascan/rfid') {
          const result = await rfidApi.handle({
            method: request.method,
            headers: request.headers,
            readBody: () => readJson(request)
          });
          return sendJson(response, result.status, result.body, result.headers);
        }

        if (url.pathname === '/api/florascan/pairing-code') {
          const result = await pairingCodeApi.handle({
            method: request.method,
            headers: request.headers,
            readBody: () => readJson(request)
          });
          return sendJson(response, result.status, result.body, result.headers);
        }

        if (url.pathname === '/api/florascan/leituras') {
          const result = await readingApi.handle({
            method: request.method,
            headers: request.headers,
            readBody: () => readJson(request)
          });
          return sendJson(response, result.status, result.body, result.headers);
        }

        if (url.pathname === '/api/auth/me' && request.method === 'GET') {
          return sendJson(response, 200, { user: getCurrentUser(request) });
        }

        if (url.pathname === '/api/auth/logout' && request.method === 'POST') {
          const token = getCookies(request)[SESSION_COOKIE];
          if (token && /^[A-Za-z0-9_-]{40,60}$/.test(token)) {
            const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
            db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
          }
          return sendJson(response, 200, { ok: true }, {
            'Set-Cookie': expiredSessionCookie(request)
          });
        }

        if (url.pathname === '/api/auth/device') {
          if (request.method !== 'POST') {
            return sendJson(response, 405, { error: 'Método não permitido.' }, { Allow: 'POST' });
          }
          checkRateLimit(request, rateLimits, Date.now());
          const user = await pairDevice(await readJson(request), request);
          return sendJson(response, 200, { user });
        }

        const authRoutes = new Map([
          ['/api/auth/register', register],
          ['/api/auth/login', login]
        ]);
        const authHandler = authRoutes.get(url.pathname);
        if (!authHandler) return sendJson(response, 404, { error: 'Endpoint não encontrado.' });
        if (request.method !== 'POST') {
          return sendJson(response, 405, { error: 'Método não permitido.' }, { Allow: 'POST' });
        }

        checkRateLimit(request, rateLimits, Date.now());
        const body = await readJson(request);
        const user = await authHandler(body, request, response);
        return sendJson(response, url.pathname.endsWith('/register') ? 201 : 200, { user });
      }

      if (request.method !== 'GET' && request.method !== 'HEAD') {
        return sendJson(response, 405, { error: 'Método não permitido.' }, { Allow: 'GET, HEAD' });
      }
      const publicFile = PUBLIC_FILES.get(url.pathname);
      if (!publicFile) return sendJson(response, 404, { error: 'Página não encontrada.' });

      const [relativePath, contentType] = publicFile;
      const file = fs.readFileSync(path.join(root, relativePath));
      response.writeHead(200, {
        'Content-Type': contentType,
        'Cache-Control': 'no-cache'
      });
      response.end(request.method === 'HEAD' ? undefined : file);
    } catch (error) {
      if (response.headersSent) {
        response.destroy(error);
        return;
      }
      if (error instanceof HttpError) {
        return sendJson(response, error.status, { error: error.message });
      }
      if (String(error.message).includes('UNIQUE constraint failed')) {
        return sendJson(response, 409, { error: 'Este e-mail ou dispositivo já está vinculado a uma conta.' });
      }
      console.error('Flora Scan request failed:', error);
      return sendJson(response, 500, { error: 'Ocorreu um erro interno. Tente novamente.' });
    }
  }

  const server = http.createServer((request, response) => {
    handleRequest(request, response);
  });

  return {
    server,
    close() {
      db.close();
    }
  };
}

if (require.main === module) {
  const application = createApplication();
  const port = Number(process.env.PORT || 4173);
  const host = process.env.HOST || '127.0.0.1';

  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error('PORT precisa ser um número entre 0 e 65535.');
  }

  application.server.listen(port, host, () => {
    const address = application.server.address();
    console.log(`Flora Scan disponível em http://${host}:${address.port}`);
  });

  function shutdown() {
    application.server.close(() => {
      application.close();
      process.exit(0);
    });
  }

  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}

module.exports = { createApplication };
