const assert = require('node:assert/strict');
const test = require('node:test');
const { AuthError, validateCredentials } = require('../lib/vercel-auth');

test('validação do cadastro serverless normaliza o UID da etiqueta NFC', () => {
  const credentials = validateCredentials({
    name: 'Maria Silva',
    email: 'MARIA@example.com',
    password: 'senha-segura-123',
    deviceId: '04:a1:b2:c3:d4:e5:f6',
    pairingCode: 'a'.repeat(22)
  }, true);

  assert.equal(credentials.email, 'maria@example.com');
  assert.equal(credentials.deviceId, '04A1B2C3D4E5F6');
});

test('validação do cadastro serverless rejeita um identificador que não seja UID NFC', () => {
  assert.throws(
    () => validateCredentials({
      name: 'Maria Silva',
      email: 'maria@example.com',
      password: 'senha-segura-123',
      deviceId: 'FL-123456'
    }, true),
    (error) => error instanceof AuthError && error.status === 400
  );
});
