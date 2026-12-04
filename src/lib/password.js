/**
 * Password hashing: argon2id via @node-rs/argon2 (prebuilt binaries). Falls back
 * to bcryptjs (cost 12) if the native module cannot load on the host (D-007).
 * Both hash formats are self-describing, so verify() handles either.
 */
import { createRequire } from 'node:module';
import bcrypt from 'bcryptjs';

// Loaded synchronously (no top-level await, so hosts can require() the app: D-080).
let argon2 = null;
try {
  argon2 = createRequire(import.meta.url)('@node-rs/argon2');
} catch {
  argon2 = null;
}

// OWASP-recommended argon2id parameters (m=19 MiB, t=2, p=1).
const ARGON_OPTS = { memoryCost: 19456, timeCost: 2, parallelism: 1, algorithm: 2 };

export const hashDriver = () => (argon2 ? 'argon2id' : 'bcrypt');

export async function hashPassword(plain) {
  if (argon2) return argon2.hash(plain, ARGON_OPTS);
  return bcrypt.hash(plain, 12);
}

export async function verifyPassword(hash, plain) {
  if (!hash) return false;
  try {
    if (hash.startsWith('$argon2')) return argon2 ? await argon2.verify(hash, plain) : false;
    if (hash.startsWith('$2')) return bcrypt.compare(plain, hash);
  } catch {
    return false;
  }
  return false;
}

/** Hash used to equalise timing when the user does not exist. */
let dummyHash;
export async function dummyVerify(plain) {
  dummyHash ??= await hashPassword('dummy-password-for-timing');
  await verifyPassword(dummyHash, plain);
  return false;
}
