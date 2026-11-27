const crypto = require('node:crypto');

const WEBHOOK_SECRET_MIN_BYTES = 32;
const MAX_READING_REQUEST_BYTES = 10 * 1024;
const PAIRING_CODE_TTL_MS = 24 * 60 * 60 * 1000;
const NFC_UID_PATTERN = /^(?:[0-9a-f]{8}|[0-9a-f]{14}|[0-9a-f]{20})$/i;

class ReadingRequestError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function normalizeNfcUid(value) {
  if (typeof value !== 'string') return null;
  const uid = value.replace(/[:-]/g, '').trim();
  return NFC_UID_PATTERN.test(uid) ? uid.toUpperCase() : null;
}

function parseReading(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new ReadingRequestError(400, 'O corpo deve ser um objeto JSON.');
  }

  const eventId = typeof payload.evento_id === 'string' ? payload.evento_id.trim() : '';
  if (!eventId || eventId.length > 128) {
    throw new ReadingRequestError(400, 'evento_id deve conter de 1 a 128 caracteres.');
  }
  if (!Number.isFinite(payload.ldr) || payload.ldr < 0) {
    throw new ReadingRequestError(400, 'ldr deve ser um número finito maior ou igual a zero.');
  }
  if (!Number.isFinite(payload.referencia_ldr) || payload.referencia_ldr < 0) {
    throw new ReadingRequestError(400, 'referencia_ldr deve ser um número finito maior ou igual a zero.');
  }
  if (!['aleatorio', 'ok_fixo'].includes(payload.modo)) {
    throw new ReadingRequestError(400, 'modo deve ser aleatorio ou ok_fixo.');
  }
  if (!['OK', 'Atencao', 'Critico'].includes(payload.resultado)) {
    throw new ReadingRequestError(400, 'resultado deve ser OK, Atencao ou Critico.');
  }
  if (typeof payload.simulado !== 'boolean') {
    throw new ReadingRequestError(400, 'simulado deve ser true ou false.');
  }
  const deviceUid = payload.device_uid === undefined
    ? null
    : normalizeNfcUid(payload.device_uid);
  if (payload.device_uid !== undefined && !deviceUid) {
    throw new ReadingRequestError(400, 'device_uid deve ser um UID NFC hexadecimal válido.');
  }

  return {
    eventId,
    ldr: payload.ldr,
    referenciaLdr: payload.referencia_ldr,
    mode: payload.modo,
    result: payload.resultado,
    simulated: payload.simulado,
    deviceUid
  };
}

function isAuthorizedWebhook(headers, secret) {
  if (typeof secret !== 'string' || Buffer.byteLength(secret, 'utf8') < WEBHOOK_SECRET_MIN_BYTES) {
    return false;
  }

  const authorization = headers.authorization;
  if (typeof authorization !== 'string') return false;
  const match = authorization.trim().match(/^(?:Bearer\s+)?(.+)$/i);
  if (!match) return false;

  const supplied = Buffer.from(match[1], 'utf8');
  const expected = Buffer.from(secret, 'utf8');
  return supplied.length === expected.length && crypto.timingSafeEqual(supplied, expected);
}

function hashPairingCode(code) {
  return crypto.createHash('sha256').update(code, 'utf8').digest('hex');
}

function isAuthorizedPairingAdmin(headers, secret) {
  if (typeof secret !== 'string' ||
      Buffer.byteLength(secret, 'utf8') < WEBHOOK_SECRET_MIN_BYTES) {
    return false;
  }
  const authorization = headers.authorization;
  if (typeof authorization !== 'string') return false;
  const match = authorization.trim().match(/^Bearer\s+(.+)$/i);
  if (!match) return false;
  const supplied = Buffer.from(match[1], 'utf8');
  const expected = Buffer.from(secret, 'utf8');
  return supplied.length === expected.length && crypto.timingSafeEqual(supplied, expected);
}

function createPairingCodeApi(options) {
  return {
    async handle(request) {
      if (request.method !== 'POST') {
        return {
          status: 405,
          headers: { Allow: 'POST' },
          body: { error: 'Método não permitido.' }
        };
      }
      if (!options.adminSecret ||
          Buffer.byteLength(options.adminSecret, 'utf8') < WEBHOOK_SECRET_MIN_BYTES) {
        return {
          status: 503,
          body: { error: 'Provisionamento não configurado. Defina FLORASCAN_PAIRING_ADMIN_SECRET.' }
        };
      }
      if (Number(request.headers['content-length'] || 0) > MAX_READING_REQUEST_BYTES) {
        return { status: 413, body: { error: 'A solicitação excede o tamanho permitido.' } };
      }
      if (!isAuthorizedPairingAdmin(request.headers, options.adminSecret)) {
        return { status: 401, body: { error: 'Credencial de provisionamento inválida.' } };
      }
      if (!String(request.headers['content-type'] || '').toLowerCase().startsWith('application/json')) {
        return { status: 415, body: { error: 'Envie os dados no formato JSON.' } };
      }

      try {
        const payload = typeof request.readBody === 'function'
          ? await request.readBody()
          : request.body;
        const uid = normalizeNfcUid(payload && payload.uid);
        if (!uid) {
          throw new ReadingRequestError(400, 'uid deve conter um UID NFC hexadecimal válido.');
        }

        const pairingCode = crypto.randomBytes(16).toString('base64url');
        const expiresAt = new Date(Date.now() + PAIRING_CODE_TTL_MS);
        const provisioned = await options.provisionTag(uid, hashPairingCode(pairingCode), expiresAt);
        if (!provisioned) {
          throw new ReadingRequestError(404, 'UID ainda não foi reconhecido pelo leitor FloraScan.');
        }

        return {
          status: 201,
          body: { ok: true, uid, pairing_code: pairingCode, expires_at: expiresAt.toISOString() }
        };
      } catch (error) {
        if (error instanceof ReadingRequestError || Number.isInteger(error.status)) {
          return { status: error.status, body: { error: error.message } };
        }
        throw error;
      }
    }
  };
}

function publicReading(row) {
  if (!row) return null;
  return {
    evento_id: row.eventId ?? row.event_id,
    ldr: row.ldr,
    referencia_ldr: row.referenciaLdr ?? row.referencia_ldr,
    modo: row.mode ?? row.modo,
    resultado: row.result ?? row.resultado,
    simulado: typeof row.simulated === 'boolean' ? row.simulated : Boolean(row.simulado),
    device_uid: row.deviceUid ?? row.device_uid ?? null,
    received_at: new Date(row.receivedAt ?? row.received_at).toISOString()
  };
}

function createRfidApi(options) {
  return {
    async handle(request) {
      if (request.method !== 'POST') {
        return {
          status: 405,
          headers: { Allow: 'POST' },
          body: { error: 'Método não permitido.' }
        };
      }

      if (!options.webhookSecret ||
          Buffer.byteLength(options.webhookSecret, 'utf8') < WEBHOOK_SECRET_MIN_BYTES) {
        return {
          status: 503,
          body: { error: 'Webhook não configurado. Defina FLORASCAN_WEBHOOK_SECRET.' }
        };
      }
      if (Number(request.headers['content-length'] || 0) > MAX_READING_REQUEST_BYTES) {
        return { status: 413, body: { error: 'A solicitação excede o tamanho permitido.' } };
      }
      if (!isAuthorizedWebhook(request.headers, options.webhookSecret)) {
        return { status: 401, body: { error: 'Token do webhook inválido.' } };
      }
      if (!String(request.headers['content-type'] || '').toLowerCase().startsWith('application/json')) {
        return { status: 415, body: { error: 'Envie o evento como application/json.' } };
      }

      try {
        const payload = typeof request.readBody === 'function'
          ? await request.readBody()
          : request.body;
        if (!payload || payload.tipo !== 'rfid') {
          throw new ReadingRequestError(400, 'tipo deve ser rfid.');
        }
        const uid = normalizeNfcUid(payload.uid);
        if (!uid) {
          throw new ReadingRequestError(400, 'uid deve conter um UID NFC hexadecimal válido.');
        }

        const result = await options.saveTag(uid);
        return {
          status: result.duplicate ? 200 : 201,
          body: { ok: true, duplicate: result.duplicate, device_uid: uid }
        };
      } catch (error) {
        if (error instanceof ReadingRequestError || Number.isInteger(error.status)) {
          return { status: error.status, body: { error: error.message } };
        }
        throw error;
      }
    }
  };
}

function createReadingApi(options) {
  return {
    async handle(request) {
      if (request.method === 'GET') {
        const row = await options.getLatest();
        return { status: 200, body: { reading: publicReading(row) } };
      }

      if (request.method !== 'POST') {
        return {
          status: 405,
          headers: { Allow: 'GET, POST' },
          body: { error: 'Método não permitido.' }
        };
      }

      if (!options.webhookSecret ||
          Buffer.byteLength(options.webhookSecret, 'utf8') < WEBHOOK_SECRET_MIN_BYTES) {
        return {
          status: 503,
          body: { error: 'Webhook não configurado. Defina FLORASCAN_WEBHOOK_SECRET.' }
        };
      }
      if (Number(request.headers['content-length'] || 0) > MAX_READING_REQUEST_BYTES) {
        return { status: 413, body: { error: 'A solicitação excede o tamanho permitido.' } };
      }
      if (!isAuthorizedWebhook(request.headers, options.webhookSecret)) {
        return { status: 401, body: { error: 'Token do webhook inválido.' } };
      }
      if (!String(request.headers['content-type'] || '').toLowerCase().startsWith('application/json')) {
        return { status: 415, body: { error: 'Envie o evento como application/json.' } };
      }

      try {
        const body = typeof request.readBody === 'function'
          ? await request.readBody()
          : request.body;
        const reading = parseReading(body);
        const saved = await options.saveReading(reading);
        return {
          status: saved.duplicate ? 200 : 201,
          body: {
            ok: true,
            duplicate: saved.duplicate,
            reading: publicReading(saved.reading)
          }
        };
      } catch (error) {
        if (error instanceof ReadingRequestError || Number.isInteger(error.status)) {
          return { status: error.status, body: { error: error.message } };
        }
        throw error;
      }
    }
  };
}

module.exports = {
  WEBHOOK_SECRET_MIN_BYTES,
  PAIRING_CODE_TTL_MS,
  NFC_UID_PATTERN,
  ReadingRequestError,
  createPairingCodeApi,
  createRfidApi,
  createReadingApi,
  hashPairingCode,
  isAuthorizedPairingAdmin,
  isAuthorizedWebhook,
  normalizeNfcUid,
  parseReading,
  publicReading
};
