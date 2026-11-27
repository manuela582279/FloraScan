const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const Database = require('better-sqlite3');
const { createApplication } = require('../server');

const webhookSecret = 'test-secret-with-at-least-32-characters';
const pairingAdminSecret = 'test-pairing-admin-secret-with-32-bytes';

test('webhook autentica, valida, persiste e ignora eventos duplicados', async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'flora-scan-readings-'));
  const application = createApplication({
    dbPath: path.join(directory, 'test.sqlite'),
    webhookSecret,
    pairingAdminSecret
  });
  application.server.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => {
    application.server.once('listening', resolve);
    application.server.once('error', reject);
  });

  t.after(async () => {
    await new Promise((resolve) => application.server.close(resolve));
    application.close();
    fs.rmSync(directory, { recursive: true, force: true });
  });

  const endpoint = `http://127.0.0.1:${application.server.address().port}/api/florascan/leituras`;
  const rfidEndpoint = `http://127.0.0.1:${application.server.address().port}/api/florascan/rfid`;
  const pairingCodeEndpoint = `http://127.0.0.1:${application.server.address().port}/api/florascan/pairing-code`;
  async function postTo(url, body, authorization = `Bearer ${webhookSecret}`) {
    return fetch(url, {
      method: 'POST',
      headers: {
        Authorization: authorization,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(body)
    });
  }
  const rfidEvent = { tipo: 'rfid', uid: '04A1B2C3D4E5F6' };
  const unauthorizedTag = await postTo(rfidEndpoint, rfidEvent, 'wrong-secret');
  assert.equal(unauthorizedTag.status, 401);
  const invalidTag = await postTo(rfidEndpoint, { tipo: 'rfid', uid: 'not-an-uid' });
  assert.equal(invalidTag.status, 400);
  const tagRegistered = await postTo(rfidEndpoint, rfidEvent);
  assert.equal(tagRegistered.status, 201);
  const duplicateTag = await postTo(rfidEndpoint, rfidEvent);
  assert.equal(duplicateTag.status, 200);
  assert.equal((await duplicateTag.json()).duplicate, true);
  const missingAdminCredential = await postTo(pairingCodeEndpoint, { uid: rfidEvent.uid });
  assert.equal(missingAdminCredential.status, 401);
  const pairingCodeResponse = await postTo(
    pairingCodeEndpoint,
    { uid: rfidEvent.uid },
    `Bearer ${pairingAdminSecret}`
  );
  assert.equal(pairingCodeResponse.status, 201);
  const pairingCodeResult = await pairingCodeResponse.json();
  assert.match(pairingCodeResult.pairing_code, /^[A-Za-z0-9_-]{22}$/);
  assert.ok(Date.parse(pairingCodeResult.expires_at) > Date.now());

  const event = {
    evento_id: 'sensor-event-001',
    ldr: 512,
    referencia_ldr: 480,
    modo: 'aleatorio',
    resultado: 'Atencao',
    simulado: false,
    device_uid: '04A1B2C3D4E5F6'
  };

  const initial = await fetch(endpoint);
  assert.equal(initial.status, 200);
  assert.deepEqual((await initial.json()).reading, null);

  const unauthorized = await postTo(endpoint, event, 'wrong-secret');
  assert.equal(unauthorized.status, 401);

  const invalid = await postTo(endpoint, { ...event, resultado: 'UNKNOWN' });
  assert.equal(invalid.status, 400);

  const invalidUid = await postTo(endpoint, { ...event, device_uid: 'NOT-A-UID' });
  assert.equal(invalidUid.status, 400);

  const inserted = await postTo(endpoint, event);
  assert.equal(inserted.status, 201);
  const insertedBody = await inserted.json();
  assert.equal(insertedBody.duplicate, false);
  assert.equal(insertedBody.reading.evento_id, event.evento_id);
  assert.equal(insertedBody.reading.simulado, false);
  assert.equal(insertedBody.reading.device_uid, '04A1B2C3D4E5F6');
  assert.ok(Number.isFinite(Date.parse(insertedBody.reading.received_at)));

  const duplicate = await postTo(endpoint, { ...event, ldr: 999 });
  assert.equal(duplicate.status, 200);
  const duplicateBody = await duplicate.json();
  assert.equal(duplicateBody.duplicate, true);
  assert.equal(duplicateBody.reading.ldr, event.ldr);

  const latest = await fetch(endpoint);
  assert.equal((await latest.json()).reading.evento_id, event.evento_id);
});

test('migra a tabela de leituras existente para incluir o UID NFC', (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'flora-scan-migration-'));
  const dbPath = path.join(directory, 'legacy.sqlite');
  const legacyDb = new Database(dbPath);
  legacyDb.exec(`
    CREATE TABLE florascan_readings (
      event_id TEXT PRIMARY KEY,
      ldr REAL NOT NULL,
      referencia_ldr REAL NOT NULL,
      modo TEXT NOT NULL,
      resultado TEXT NOT NULL,
      simulado INTEGER NOT NULL,
      received_at TEXT NOT NULL
    )
  `);
  legacyDb.close();

  const application = createApplication({ dbPath });
  t.after(() => {
    application.close();
    fs.rmSync(directory, { recursive: true, force: true });
  });

  const migratedDb = new Database(dbPath, { readonly: true });
  const columns = migratedDb.prepare('PRAGMA table_info(florascan_readings)').all();
  assert.ok(columns.some((column) => column.name === 'device_uid'));
  assert.ok(migratedDb.prepare(`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'nfc_tags'
  `).get());
  migratedDb.close();
});
