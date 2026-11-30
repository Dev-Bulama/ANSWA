import crypto from 'node:crypto';

/** Constant-time string comparison (false for empty/mismatched lengths). */
export function safeEqual(a, b) {
  const x = Buffer.from(String(a ?? ''));
  const y = Buffer.from(String(b ?? ''));
  return x.length > 0 && x.length === y.length && crypto.timingSafeEqual(x, y);
}

/** Minor units → major units string for APIs that want decimals (e.g. 150000 kobo → "1500.00"). */
export const toMajor = (minor) => (Number(minor) / 100).toFixed(2);
export const toMinor = (major) => Math.round(Number(major) * 100);
