import crypto from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import {
  encrypt,
  decrypt,
  maskSecret,
  safeEqual,
  needsRotation,
  _setKeys,
} from '../../src/lib/crypto.js';

const k1 = crypto.randomBytes(32);
// Key fingerprints are one byte: pick a second key whose fingerprint differs (1 in 256 would collide).
const fp = (k) => {
  _setKeys(k);
  return encrypt('x')[1];
};
let k2 = crypto.randomBytes(32);
while (fp(k2) === fp(k1)) k2 = crypto.randomBytes(32);

describe('AES-256-GCM secrets', () => {
  afterAll(() => _setKeys(crypto.createHash('sha256').update('dev-only:insecure').digest()));

  it('round-trips and uses a fresh IV each time', () => {
    _setKeys(k1);
    const a = encrypt('sk-test-123');
    const b = encrypt('sk-test-123');
    expect(a.equals(b)).toBe(false);
    expect(decrypt(a)).toBe('sk-test-123');
  });

  it('detects tampering', () => {
    _setKeys(k1);
    const blob = encrypt('secret');
    blob[blob.length - 1] ^= 1;
    expect(() => decrypt(blob)).toThrow();
  });

  it('decrypts old blobs with the previous key during rotation', () => {
    _setKeys(k1);
    const old = encrypt('rotate-me');
    _setKeys(k2, k1);
    expect(decrypt(old)).toBe('rotate-me');
    expect(needsRotation(old)).toBe(true);
    expect(needsRotation(encrypt('new'))).toBe(false);
  });

  it('refuses blobs from an unknown key', () => {
    _setKeys(k1);
    const blob = encrypt('x');
    _setKeys(k2);
    expect(() => decrypt(blob)).toThrow(/No encryption key/);
  });

  it('masks secrets and compares in constant time', () => {
    expect(maskSecret('sk-proj-abcdefghija9F2')).toBe('sk-…a9F2');
    expect(maskSecret('short')).toBe('•••••');
    expect(safeEqual('abc', 'abc')).toBe(true);
    expect(safeEqual('abc', 'abd')).toBe(false);
    expect(safeEqual('abc', 'abcd')).toBe(false);
  });
});
