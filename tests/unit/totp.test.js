import { describe, expect, it } from 'vitest';
import {
  base32Encode,
  base32Decode,
  hotp,
  totp,
  verifyTotp,
  generateSecret,
} from '../../src/lib/totp.js';
import { hashPassword, verifyPassword, hashDriver } from '../../src/lib/password.js';

const RFC_SECRET = base32Encode(Buffer.from('12345678901234567890'));

describe('TOTP (RFC 4226 / 6238)', () => {
  it('matches the RFC 4226 HOTP test vectors', () => {
    const expected = ['755224', '287082', '359152', '969429', '338314'];
    expected.forEach((code, i) => expect(hotp(RFC_SECRET, i)).toBe(code));
  });

  it('matches the RFC 6238 SHA-1 vector at T=59s (6-digit truncation)', () => {
    expect(totp(RFC_SECRET, 59_000)).toBe('287082');
  });

  it('base32 round-trips', () => {
    const buf = Buffer.from('hello world!');
    expect(base32Decode(base32Encode(buf)).equals(buf)).toBe(true);
  });

  it('accepts codes within ±1 step and rejects others', () => {
    const secret = generateSecret();
    const now = Date.now();
    expect(verifyTotp(secret, totp(secret, now - 30_000), { now })).not.toBeNull();
    expect(verifyTotp(secret, totp(secret, now - 90_000), { now })).toBeNull();
    expect(verifyTotp(secret, 'abcdef', { now })).toBeNull();
  });
});

describe('password hashing', () => {
  it('uses argon2id and verifies', async () => {
    const h = await hashPassword('s3cret-pass-word');
    expect(hashDriver()).toBe('argon2id');
    expect(h.startsWith('$argon2id$')).toBe(true);
    expect(await verifyPassword(h, 's3cret-pass-word')).toBe(true);
    expect(await verifyPassword(h, 'wrong')).toBe(false);
  });
  it('still verifies legacy bcrypt hashes', async () => {
    const bcrypt = (await import('bcryptjs')).default;
    const h = await bcrypt.hash('legacy-pass', 4);
    expect(await verifyPassword(h, 'legacy-pass')).toBe(true);
  });
});
