/**
 * Encryption key tools: node scripts/keys.js <rotate|generate>
 *   generate  print a new 32-byte base64 key for APP_ENCRYPTION_KEY
 *   rotate    re-encrypt every stored secret with the current key (old one in APP_ENCRYPTION_KEY_PREVIOUS)
 */
import crypto from 'node:crypto';

const cmd = process.argv[2];
if (cmd === 'generate') {
  console.log(crypto.randomBytes(32).toString('base64'));
  process.exit(0);
}
if (cmd !== 'rotate') {
  console.error('Usage: node scripts/keys.js <rotate|generate>');
  process.exit(1);
}
const { env } = await import('../src/config/env.js');
const { db } = await import('../src/db/knex.js');
const { rotateKeys } = await import('../src/lib/keyRotation.js');
if (!env.APP_ENCRYPTION_KEY_PREVIOUS)
  console.warn(
    'APP_ENCRYPTION_KEY_PREVIOUS is empty: only values already on the current key can be read.',
  );
console.log('Re-encrypting stored secrets with the current key…');
const r = await rotateKeys({ log: console.log });
console.log(`Done: ${r.rotated} re-encrypted, ${r.failed.length} failed.`);
for (const f of r.failed.slice(0, 20)) console.log(`  ✗ ${f.table}#${f.id}: ${f.error}`);
if (!r.failed.length) console.log('You can now remove APP_ENCRYPTION_KEY_PREVIOUS and restart.');
await db.destroy();
process.exit(r.failed.length ? 1 : 0);
