/**
 * AES-256-GCM encryption for third-party secrets, with key rotation.
 *
 * Blob layout: version(1) | key_id(1) | iv(12) | tag(16) | ciphertext
 * key_id 1 = APP_ENCRYPTION_KEY, key_id 0 = APP_ENCRYPTION_KEY_PREVIOUS.
 * The current key id is derived from a fingerprint, so rotating keys never
 * silently decrypts with the wrong key: decrypt() tries the key whose
 * fingerprint byte matches.
 */
import crypto from 'node:crypto';
import { env } from '../config/env.js';

const VERSION = 1;

function keyFromB64(b64) {
  if (!b64) return null;
  const buf = Buffer.from(b64, 'base64');
  return buf.length === 32 ? buf : null;
}

/** One-byte fingerprint of a key (first byte of its SHA-256). */
function fingerprint(key) {
  return crypto.createHash('sha256').update(key).digest()[0];
}

let keys = null;
function loadKeys() {
  if (keys) return keys;
  let current = keyFromB64(env.APP_ENCRYPTION_KEY);
  if (!current) {
    if (env.NODE_ENV === 'production') throw new Error('APP_ENCRYPTION_KEY is not set');
    // Development/test fallback: deterministic key derived from SESSION_SECRET or a constant.
    current = crypto
      .createHash('sha256')
      .update(`dev-only:${env.SESSION_SECRET || 'insecure'}`)
      .digest();
  }
  const previous = keyFromB64(env.APP_ENCRYPTION_KEY_PREVIOUS);
  keys = { current, previous };
  return keys;
}

/** For tests: override keys. */
export function _setKeys(current, previous = null) {
  keys = { current, previous };
}

/**
 * Encrypt a UTF-8 string (or Buffer). Returns a Buffer blob.
 * @param {string|Buffer} plaintext
 */
export function encrypt(plaintext) {
  const { current } = loadKeys();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', current, iv);
  const data = Buffer.isBuffer(plaintext) ? plaintext : Buffer.from(String(plaintext), 'utf8');
  const ct = Buffer.concat([cipher.update(data), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([Buffer.from([VERSION, fingerprint(current)]), iv, tag, ct]);
}

/**
 * Decrypt a blob produced by encrypt(). Returns a UTF-8 string.
 * @param {Buffer} blob
 */
export function decrypt(blob) {
  const buf = Buffer.isBuffer(blob) ? blob : Buffer.from(blob);
  if (buf.length < 30 || buf[0] !== VERSION) throw new Error('Unsupported ciphertext');
  const { current, previous } = loadKeys();
  const candidates = [current, previous].filter(Boolean);
  const keyId = buf[1];
  const key = candidates.find((k) => fingerprint(k) === keyId);
  if (!key) throw new Error('No encryption key matches this ciphertext');
  const iv = buf.subarray(2, 14);
  const tag = buf.subarray(14, 30);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(buf.subarray(30)), decipher.final()]).toString('utf8');
}

/** True if the blob was encrypted with the previous key (needs re-encryption). */
export function needsRotation(blob) {
  const { current } = loadKeys();
  return Buffer.from(blob)[1] !== fingerprint(current);
}

/** "sk-proj-abc…a9F2" style mask for showing secrets. */
export function maskSecret(value, { head = 3, tail = 4 } = {}) {
  if (!value) return '';
  const s = String(value);
  if (s.length <= head + tail) return '•'.repeat(s.length);
  return `${s.slice(0, head)}…${s.slice(-tail)}`;
}

/** URL-safe random token. */
export function randomToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString('base64url');
}

export function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

export function hmac(secret, value, alg = 'sha256', enc = 'hex') {
  return crypto.createHmac(alg, secret).update(value).digest(enc);
}

/** Constant-time string comparison. */
export function safeEqual(a, b) {
  const ba = Buffer.from(String(a ?? ''));
  const bb = Buffer.from(String(b ?? ''));
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}
