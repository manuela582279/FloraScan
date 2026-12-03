const assert = require('node:assert/strict');
const test = require('node:test');
const {
  AuthError,
  validateCredentials,
  validateDeviceCredentials
} = require('../lib/vercel-auth');

test('cadastro serverless não exige dados do dispositivo', () => {
  const credentials = validateCredentials({
    name: 'Maria Silva',
    email: 'MARIA@example.com',
    password: 'senha-segura-123'
  }, true);

  assert.equal(credentials.email, 'maria@example.com');
  assert.equal(credentials.name, 'Maria Silva');
});

test('validação do dispositivo serverless normaliza o UID da etiqueta NFC', () => {
  const credentials = validateDeviceCredentials({
    deviceId: '04:a1:b2:c3:d4:e5:f6',
    pairingCode: 'a'.repeat(22)
  });
  assert.equal(credentials.deviceId, '04A1B2C3D4E5F6');
});

test('validação do dispositivo serverless rejeita um identificador inválido', () => {
  assert.throws(
    () => validateDeviceCredentials({
      deviceId: 'FL-123456'
    }),
    (error) => error instanceof AuthError && error.status === 400
  );
});
