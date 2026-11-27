const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const Database = require('better-sqlite3');
const { createApplication } = require('../server');

test('cadastro, login, sessão persistida e logout', async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'flora-scan-test-'));
  const dbPath = path.join(directory, 'test.sqlite');
  let application;
  async function startApplication() {
    const nextApplication = createApplication({ dbPath });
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
        ...(cookie ? { Cookie: cookie } : {})
      },
      body: JSON.stringify(body)
    });
  }

  const registration = await post('/api/auth/register', {
    name: 'Maria Silva',
    email: 'maria@example.com',
    password: 'senha-segura-123',
    deviceId: 'FL-123456'
  });
  assert.equal(registration.status, 201);
  const registrationBody = await registration.json();
  assert.equal(registrationBody.user.name, 'Maria Silva');
  assert.equal(registrationBody.user.deviceId, 'FL-123456');
  const cookie = registration.headers.get('set-cookie').split(';')[0];
  assert.match(registration.headers.get('set-cookie'), /HttpOnly/);
  assert.match(registration.headers.get('set-cookie'), /SameSite=Lax/);

  const database = new Database(path.join(directory, 'test.sqlite'), { readonly: true });
  const storedUser = database.prepare('SELECT password_hash FROM users WHERE email = ?')
    .get('maria@example.com');
  assert.ok(storedUser.password_hash);
  assert.notEqual(storedUser.password_hash, 'senha-segura-123');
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
    password: 'senha-segura-123',
    deviceId: 'FL-999999'
  });
  assert.equal(duplicate.status, 409);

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
  assert.equal(loginBody.user.deviceId, 'FL-123456');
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
});
