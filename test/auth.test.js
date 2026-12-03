const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const Database = require('better-sqlite3');
const { createApplication } = require('../server');

const webhookSecret = 'test-secret-with-at-least-32-characters';
const pairingAdminSecret = 'test-pairing-admin-secret-with-32-bytes';

test('cadastro, login, sessão persistida e logout', async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'flora-scan-test-'));
  const dbPath = path.join(directory, 'test.sqlite');
  let application;
  async function startApplication() {
    const nextApplication = createApplication({ dbPath, webhookSecret, pairingAdminSecret });
    nextApplication.server.listen(0, '127.0.0.1');
    await new Promise((resolve, reject) => {
      nextApplication.server.once('listening', resolve);
      nextApplication.server.once('error', reject);
    });
    return nextApplication;
  }
  application = await startApplication();
  t.after(async () => {
    await new Promise((resolve) => application.server.close(resolve));
    application.close();
    fs.rmSync(directory, { recursive: true, force: true });
  });

  function baseUrl() {
    return `http://127.0.0.1:${application.server.address().port}`;
  }
  async function post(route, body, cookie) {
    return fetch(`${baseUrl()}${route}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${webhookSecret}`,
        ...(cookie ? { Cookie: cookie } : {})
      },
      body: JSON.stringify(body)
    });
  }

  const registeredTag = await post('/api/florascan/rfid', {
    tipo: 'rfid',
    uid: '04:a1:b2:c3:d4:e5:f6'
  });
  assert.equal(registeredTag.status, 201);

  const pairingCodeResponse = await fetch(`${baseUrl()}/api/florascan/pairing-code`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${pairingAdminSecret}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ uid: '04A1B2C3D4E5F6' })
  });
  assert.equal(pairingCodeResponse.status, 201);
  const { pairing_code: pairingCode } = await pairingCodeResponse.json();
  assert.match(pairingCode, /^[A-Za-z0-9_-]{22}$/);

  const registration = await post('/api/auth/register', {
    name: 'Maria Silva',
    email: 'maria@example.com',
    password: 'senha-segura-123'
  });
  assert.equal(registration.status, 201);
  const registrationBody = await registration.json();
  assert.equal(registrationBody.user.name, 'Maria Silva');
  assert.equal(registrationBody.user.deviceId, null);
  const cookie = registration.headers.get('set-cookie').split(';')[0];
  assert.match(registration.headers.get('set-cookie'), /HttpOnly/);
  assert.match(registration.headers.get('set-cookie'), /SameSite=Lax/);

  const unauthenticatedPairing = await post('/api/auth/device', {
    deviceId: '04A1B2C3D4E5F6',
    pairingCode
  });
  assert.equal(unauthenticatedPairing.status, 401);

  const invalidPairingCode = await post('/api/auth/device', {
    deviceId: '04A1B2C3D4E5F6',
    pairingCode: 'a'.repeat(22)
  }, cookie);
  assert.equal(invalidPairingCode.status, 400);

  const pairing = await post('/api/auth/device', {
    deviceId: '04A1B2C3D4E5F6',
    pairingCode
  }, cookie);
  assert.equal(pairing.status, 200);
  assert.equal((await pairing.json()).user.deviceId, '04A1B2C3D4E5F6');

  const database = new Database(path.join(directory, 'test.sqlite'), { readonly: true });
  const storedUser = database.prepare('SELECT password_hash FROM users WHERE email = ?')
    .get('maria@example.com');
  assert.ok(storedUser.password_hash);
  assert.notEqual(storedUser.password_hash, 'senha-segura-123');
  const claimedTag = database.prepare(`
    SELECT user_id, pairing_code_hash, pairing_expires_at
    FROM nfc_tags WHERE uid = ?
  `).get('04A1B2C3D4E5F6');
  assert.ok(claimedTag.user_id);
  assert.equal(claimedTag.pairing_code_hash, null);
  assert.equal(claimedTag.pairing_expires_at, null);
  database.close();

  await new Promise((resolve) => application.server.close(resolve));
  application.close();
  application = await startApplication();

  const restoredSession = await fetch(`${baseUrl()}/api/auth/me`, {
    headers: { Cookie: cookie }
  });
  assert.equal((await restoredSession.json()).user.email, 'maria@example.com');

  const duplicate = await post('/api/auth/register', {
    name: 'Outra Pessoa',
    email: 'MARIA@example.com',
    password: 'senha-segura-123'
  });
  assert.equal(duplicate.status, 409);

  const secondAccount = await post('/api/auth/register', {
    name: 'Outra Pessoa',
    email: 'outra@example.com',
    password: 'senha-segura-123'
  });
  assert.equal(secondAccount.status, 201);
  const secondCookie = secondAccount.headers.get('set-cookie').split(';')[0];
  const reusedPairingCode = await post('/api/auth/device', {
    deviceId: '04A1B2C3D4E5F6',
    pairingCode
  }, secondCookie);
  assert.equal(reusedPairingCode.status, 409);

  const wrongPassword = await post('/api/auth/login', {
    email: 'maria@example.com',
    password: 'senha-errada-123'
  });
  assert.equal(wrongPassword.status, 401);

  const login = await post('/api/auth/login', {
    email: 'MARIA@example.com',
    password: 'senha-segura-123'
  });
  assert.equal(login.status, 200);
  const loginBody = await login.json();
  assert.equal(loginBody.user.deviceId, '04A1B2C3D4E5F6');
  const loginCookie = login.headers.get('set-cookie').split(';')[0];

  const otherSession = await fetch(`${baseUrl()}/api/auth/me`, {
    headers: { Cookie: cookie }
  });
  assert.equal((await otherSession.json()).user.email, 'maria@example.com');

  const logout = await post('/api/auth/logout', {}, loginCookie);
  assert.equal(logout.status, 200);
  const endedSession = await fetch(`${baseUrl()}/api/auth/me`, {
    headers: { Cookie: loginCookie }
  });
  assert.equal((await endedSession.json()).user, null);

  const page = await fetch(baseUrl());
  assert.equal(page.status, 200);
  assert.match(await page.text(), /js\/auth\.js/);

  const manifest = await fetch(`${baseUrl()}/manifest.json`);
  assert.equal(manifest.status, 200);
  assert.match(manifest.headers.get('content-type'), /application\/manifest\+json/);
  assert.equal((await manifest.json()).name, 'FloraScan Early');
});
