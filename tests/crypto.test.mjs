/* ==========================================================================
   Taskio — cryptography tests
   Run with: npm test
   ========================================================================== */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createVault,
  unlockVault,
  encryptText,
  decryptText,
  encryptJson,
  decryptJson,
  encryptBytes,
  decryptBytes,
  encryptExport,
  decryptExport,
  generatePassword,
  passwordStrength,
  toBase64,
  fromBase64,
  randomBytes,
  PBKDF2_ITERATIONS,
  VERIFIER_PLAINTEXT,
} from '../app/js/core/crypto.js';

// Tests use a reduced iteration count so the suite stays fast. Production
// vaults always use PBKDF2_ITERATIONS (310,000).
const FAST_ITERATIONS = 1_000;

test('base64 round-trips arbitrary bytes', () => {
  const bytes = randomBytes(257);
  const restored = fromBase64(toBase64(bytes));
  assert.deepEqual(Array.from(restored), Array.from(bytes));
});

test('createVault derives a non-extractable AES-GCM key and a verifier', async () => {
  const vault = await createVault('correct horse battery staple', FAST_ITERATIONS);
  assert.equal(vault.iterations, FAST_ITERATIONS);
  assert.ok(vault.salt.length > 0);
  assert.equal(vault.key.algorithm.name, 'AES-GCM');
  assert.equal(vault.key.algorithm.length, 256);
  assert.equal(vault.key.extractable, false);

  const verifier = JSON.parse(vault.verifier);
  assert.ok(verifier.iv && verifier.ct);

  const unlocked = await unlockVault('correct horse battery staple', {
    salt: vault.salt,
    verifier: vault.verifier,
    iterations: vault.iterations,
  });
  assert.equal(unlocked.algorithm.name, 'AES-GCM');
});

test('unlockVault rejects the wrong master password', async () => {
  const vault = await createVault('the right password', FAST_ITERATIONS);
  await assert.rejects(
    () => unlockVault('the wrong password', { salt: vault.salt, verifier: vault.verifier, iterations: vault.iterations }),
    /Incorrect master password|Unable to decrypt/,
  );
});

test('text and JSON encryption round-trip with unique IVs', async () => {
  const vault = await createVault('a strong master password', FAST_ITERATIONS);
  const first = await encryptText(vault.key, 'hello vault');
  const second = await encryptText(vault.key, 'hello vault');
  assert.notEqual(first, second, 'each encryption must use a fresh IV');
  assert.equal(await decryptText(vault.key, first), 'hello vault');

  const payload = { id: 'abc', nested: { list: [1, 2, 3] }, note: 'secret' };
  const sealed = await encryptJson(vault.key, payload);
  assert.deepEqual(await decryptJson(vault.key, sealed), payload);
  assert.ok(!sealed.includes('secret'), 'ciphertext must not leak plaintext');
});

test('tampered ciphertext fails authentication', async () => {
  const vault = await createVault('a strong master password', FAST_ITERATIONS);
  const sealed = JSON.parse(await encryptText(vault.key, 'integrity matters'));
  const bytes = fromBase64(sealed.ct);
  bytes[0] ^= 0xff;
  sealed.ct = toBase64(bytes);
  await assert.rejects(() => decryptText(vault.key, sealed), /Unable to decrypt/);
});

test('raw byte encryption round-trips (FileBox)', async () => {
  const vault = await createVault('filebox password', FAST_ITERATIONS);
  const source = randomBytes(4096);
  const { iv, data } = await encryptBytes(vault.key, source.buffer);
  assert.ok(iv.length > 0);
  assert.ok(data.length > 0);
  const restored = await decryptBytes(vault.key, iv, data);
  assert.deepEqual(Array.from(new Uint8Array(restored)), Array.from(source));
});

test('portable encrypted backups require the correct passphrase', async () => {
  const payload = { actions: [{ id: '1', title: 'Private' }], version: 1 };
  const envelope = await encryptExport(payload, 'backup passphrase');
  const parsed = JSON.parse(envelope);
  assert.equal(parsed.format, 'taskio-encrypted-backup');
  assert.equal(parsed.cipher, 'AES-256-GCM');
  assert.equal(parsed.kdf.iterations, PBKDF2_ITERATIONS);
  assert.ok(!envelope.includes('Private'), 'backup must not leak plaintext');

  assert.deepEqual(await decryptExport(envelope, 'backup passphrase'), payload);
  await assert.rejects(() => decryptExport(envelope, 'wrong passphrase'));
});

test('generated passwords honour length and character options', () => {
  for (let i = 0; i < 25; i += 1) {
    const password = generatePassword({ length: 24 });
    assert.equal(password.length, 24);
    assert.match(password, /[a-z]/);
    assert.match(password, /[A-Z]/);
    assert.match(password, /[0-9]/);
    assert.match(password, /[^a-zA-Z0-9]/);
  }

  const digitsOnly = generatePassword({ length: 12, lower: false, upper: false, symbols: false });
  assert.equal(digitsOnly.length, 12);
  assert.match(digitsOnly, /^\d+$/);
});

test('password strength scores weak and strong passwords differently', () => {
  assert.ok(passwordStrength('password').score <= 1);
  assert.ok(passwordStrength('123456').score <= 1);
  assert.ok(passwordStrength('Tr0ub4dor&3-Sunflower!Quartz').score >= 3);
  assert.equal(passwordStrength('').score, 0);
});

test('verifier constant is stable', () => {
  assert.equal(VERIFIER_PLAINTEXT, 'taskio-vault-verifier-v1');
});
