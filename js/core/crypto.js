/* ==========================================================================
   Taskio — core/crypto.js
   All cryptography uses the browser's Web Crypto API (SubtleCrypto).

   Design:
   • Master password is never stored anywhere.
   • A random 16-byte salt is generated per vault and stored alongside the data.
   • The AES-256-GCM key is derived with PBKDF2-HMAC-SHA-256 (310,000 iterations).
   • Every encrypted record gets a fresh 12-byte IV; GCM provides integrity.
   • A "verifier" ciphertext proves the master password without storing it.
   ========================================================================== */

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export const PBKDF2_ITERATIONS = 310_000;
export const VERIFIER_PLAINTEXT = 'taskio-vault-verifier-v1';

/* -------------------------------------------------------------------------- */
/* Encoding                                                                    */
/* -------------------------------------------------------------------------- */

export function toBase64(buffer) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export function fromBase64(value) {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export function randomBytes(length) {
  return crypto.getRandomValues(new Uint8Array(length));
}

export function randomBase64(length = 16) {
  return toBase64(randomBytes(length));
}

/* -------------------------------------------------------------------------- */
/* Key derivation                                                              */
/* -------------------------------------------------------------------------- */

async function deriveKey(password, saltBytes, iterations = PBKDF2_ITERATIONS) {
  const baseKey = await crypto.subtle.importKey(
    'raw',
    encoder.encode(password),
    'PBKDF2',
    false,
    ['deriveKey'],
  );
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt: saltBytes, iterations, hash: 'SHA-256' },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false, // non-extractable
    ['encrypt', 'decrypt'],
  );
}

/**
 * Create a brand-new vault descriptor. The returned key only lives in memory.
 * @returns {Promise<{salt: string, verifier: string, iterations: number, key: CryptoKey}>}
 */
export async function createVault(password, iterations = PBKDF2_ITERATIONS) {
  if (!password || password.length < 8) throw new Error('Master password must be at least 8 characters.');
  const saltBytes = randomBytes(16);
  const key = await deriveKey(password, saltBytes, iterations);
  const verifier = await encryptText(key, VERIFIER_PLAINTEXT);
  return { salt: toBase64(saltBytes), verifier, iterations, key };
}

/**
 * Unlock an existing vault. Throws on a wrong password.
 */
export async function unlockVault(password, meta) {
  if (!password) throw new Error('Enter your master password.');
  if (!meta?.salt || !meta?.verifier) throw new Error('Vault metadata is missing or corrupted.');
  const saltBytes = fromBase64(meta.salt);
  const key = await deriveKey(password, saltBytes, meta.iterations || PBKDF2_ITERATIONS);
  const check = await decryptText(key, meta.verifier);
  if (check !== VERIFIER_PLAINTEXT) throw new Error('Incorrect master password.');
  return key;
}

export async function verifyVaultKey(key, verifier) {
  try {
    return (await decryptText(key, verifier)) === VERIFIER_PLAINTEXT;
  } catch {
    return false;
  }
}

/* -------------------------------------------------------------------------- */
/* AES-GCM                                                                     */
/* -------------------------------------------------------------------------- */

/**
 * Encrypt a string. Returns a compact JSON payload string.
 */
export async function encryptText(key, plaintext) {
  const iv = randomBytes(12);
  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    key,
    encoder.encode(String(plaintext)),
  );
  return JSON.stringify({ v: 1, iv: toBase64(iv), ct: toBase64(ciphertext) });
}

export async function decryptText(key, payload) {
  let parsed;
  try {
    parsed = typeof payload === 'string' ? JSON.parse(payload) : payload;
  } catch {
    throw new Error('Encrypted data is corrupted.');
  }
  if (!parsed?.iv || !parsed?.ct) throw new Error('Encrypted data is malformed.');
  try {
    const plaintext = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: fromBase64(parsed.iv) },
      key,
      fromBase64(parsed.ct),
    );
    return decoder.decode(plaintext);
  } catch {
    throw new Error('Unable to decrypt — the master password may be incorrect.');
  }
}

export async function encryptJson(key, value) {
  return encryptText(key, JSON.stringify(value));
}

export async function decryptJson(key, payload) {
  return JSON.parse(await decryptText(key, payload));
}

/** Encrypt raw bytes (used by FileBox). */
export async function encryptBytes(key, arrayBuffer) {
  const iv = randomBytes(12);
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, arrayBuffer);
  return { iv: toBase64(iv), data: toBase64(ciphertext) };
}

export async function decryptBytes(key, ivBase64, dataBase64) {
  const plaintext = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: fromBase64(ivBase64) },
    key,
    fromBase64(dataBase64),
  );
  return plaintext;
}

/* -------------------------------------------------------------------------- */
/* Password generation & strength                                              */
/* -------------------------------------------------------------------------- */

const SETS = {
  lower: 'abcdefghijkmnopqrstuvwxyz',
  upper: 'ABCDEFGHJKLMNPQRSTUVWXYZ',
  digits: '23456789',
  symbols: '!@#$%^&*()-_=+[]{};:,.?/',
};
const AMBIGUOUS = 'Il1O0o';

export function generatePassword({
  length = 20,
  lower = true,
  upper = true,
  digits = true,
  symbols = true,
  avoidAmbiguous = true,
} = {}) {
  let pool = '';
  const required = [];
  if (lower) { pool += SETS.lower; required.push(SETS.lower); }
  if (upper) { pool += SETS.upper; required.push(SETS.upper); }
  if (digits) { pool += SETS.digits; required.push(SETS.digits); }
  if (symbols) { pool += SETS.symbols; required.push(SETS.symbols); }
  if (!pool) { pool = SETS.lower; required.push(SETS.lower); }
  if (avoidAmbiguous) pool = [...pool].filter((c) => !AMBIGUOUS.includes(c)).join('');

  const len = Math.max(4, Math.min(128, Number(length) || 20));
  const randomIndex = (max) => {
    const buf = new Uint32Array(1);
    crypto.getRandomValues(buf);
    return buf[0] % max;
  };
  const chars = required.map((set) => {
    const filtered = avoidAmbiguous ? [...set].filter((c) => !AMBIGUOUS.includes(c)).join('') : set;
    return filtered[randomIndex(filtered.length)];
  });
  while (chars.length < len) chars.push(pool[randomIndex(pool.length)]);
  // Fisher–Yates shuffle with cryptographic randomness.
  for (let i = chars.length - 1; i > 0; i -= 1) {
    const j = randomIndex(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join('');
}

const COMMON_PASSWORDS = new Set([
  'password', 'password1', 'password123', '123456', '12345678', '123456789', 'qwerty',
  'qwerty123', 'letmein', 'admin', 'welcome', 'iloveyou', 'monkey', 'dragon', 'abc123',
  '111111', '000000', 'sunshine', 'princess', 'football', 'baseball', 'master', 'shadow',
]);

/**
 * Estimate password strength from length and character pool, with penalties for
 * common patterns. Returns { score: 0-4, label, entropy, color }.
 */
export function passwordStrength(password) {
  const pw = String(password || '');
  if (!pw) return { score: 0, label: 'Empty', entropy: 0, color: 'var(--text-3)' };

  let pool = 0;
  if (/[a-z]/.test(pw)) pool += 26;
  if (/[A-Z]/.test(pw)) pool += 26;
  if (/[0-9]/.test(pw)) pool += 10;
  if (/[^a-zA-Z0-9]/.test(pw)) pool += 32;
  let entropy = pw.length * Math.log2(Math.max(pool, 2));

  if (COMMON_PASSWORDS.has(pw.toLowerCase())) entropy = Math.min(entropy, 12);
  if (/^(.)\1+$/.test(pw)) entropy = Math.min(entropy, 10);
  if (/^\d+$/.test(pw)) entropy *= 0.6;
  if (/(19|20)\d{2}$/.test(pw)) entropy -= 8;
  if (/^(abc|qwe|asd|123)/i.test(pw)) entropy -= 6;
  entropy = Math.max(0, Math.round(entropy));

  let score;
  if (entropy < 28) score = 0;
  else if (entropy < 40) score = 1;
  else if (entropy < 60) score = 2;
  else if (entropy < 80) score = 3;
  else score = 4;

  const labels = ['Very weak', 'Weak', 'Fair', 'Strong', 'Very strong'];
  const colors = ['var(--danger)', 'var(--danger)', 'var(--warning)', 'var(--info)', 'var(--success)'];
  return { score, label: labels[score], entropy, color: colors[score] };
}

/* -------------------------------------------------------------------------- */
/* Encrypted portable backups                                                  */
/* -------------------------------------------------------------------------- */

/**
 * Encrypt an arbitrary export object with a passphrase for cross-device
 * migration. Format is self-describing and versioned.
 */
export async function encryptExport(payload, passphrase) {
  if (!passphrase || passphrase.length < 8) throw new Error('Backup passphrase must be at least 8 characters.');
  const salt = randomBytes(16);
  const key = await deriveKey(passphrase, salt);
  const body = await encryptJson(key, payload);
  return JSON.stringify({
    format: 'taskio-encrypted-backup',
    version: 1,
    kdf: { name: 'PBKDF2', hash: 'SHA-256', iterations: PBKDF2_ITERATIONS, salt: toBase64(salt) },
    cipher: 'AES-256-GCM',
    body,
    createdAt: new Date().toISOString(),
  }, null, 2);
}

export async function decryptExport(text, passphrase) {
  let envelope;
  try { envelope = JSON.parse(text); } catch { throw new Error('This is not a valid Taskio backup file.'); }
  if (envelope.format !== 'taskio-encrypted-backup') throw new Error('Unsupported backup format.');
  const salt = fromBase64(envelope.kdf?.salt || '');
  if (!salt.length) throw new Error('Backup file is missing its salt.');
  const key = await deriveKey(passphrase, salt, envelope.kdf?.iterations || PBKDF2_ITERATIONS);
  return decryptJson(key, envelope.body);
}
