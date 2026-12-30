/**
 * Encryption key rotation (Section 7): every encrypted column, re-encrypted with the current
 * APP_ENCRYPTION_KEY. Procedure (DEPLOY.md): move the old key to APP_ENCRYPTION_KEY_PREVIOUS, set a
 * new APP_ENCRYPTION_KEY, restart, run `npm run keys:rotate`, then remove the previous key.
 */
import { db } from '../db/knex.js';
import { decrypt, encrypt, needsRotation } from './crypto.js';

/** [table, column]: keep in step with migrations (a test checks the schema for *_enc columns). */
export const ENCRYPTED_COLUMNS = [
  ['platform_settings', 'value_enc', 'key'],
  ['two_factor', 'secret_enc'],
  ['ai_keys', 'key_enc'],
  ['channels', 'credentials_enc'],
  ['webhooks', 'secret_enc'],
  ['integrations', 'credentials_enc'],
  ['payment_accounts', 'credentials_enc'],
  ['calendar_connections', 'credentials_enc'],
  ['lead_sources', 'credentials_enc'],
  ['payment_methods', 'token_enc'],
  ['payouts', 'details_enc'],
  ['marketer_payouts', 'details_enc'],
  ['agencies', 'smtp_enc'],
  ['email_domains', 'cloudflare_token_enc'],
  ['email_domains', 'smtp_password_enc'],
  ['email_mailbox_connections', 'password_enc'],
  ['social_accounts', 'token_enc'],
  ['ai_actions', 'header_value_enc'],
  ['voice_providers', 'secret_enc'],
  ['voice_pool_numbers', 'sip_password_enc'],
  ['voice_agents', 'api_key_enc'],
  ['voice_activations', 'secrets_enc'],
];

/** @returns {Promise<{rotated: number, failed: Array<{table:string,id:number,error:string}>, byTable: object}>} */
export async function rotateKeys({ batch = 200, log = () => {} } = {}) {
  let rotated = 0;
  const failed = [];
  const byTable = {};
  for (const [table, column, pk = 'id'] of ENCRYPTED_COLUMNS) {
    if (!(await db.schema.hasTable(table))) continue;
    let last = pk === 'id' ? 0 : '';
    byTable[table] = 0;
    for (;;) {
      const rows = await db(table)
        .whereNotNull(column)
        .where(pk, '>', last)
        .orderBy(pk)
        .limit(batch)
        .select({ rowKey: pk }, column);
      if (!rows.length) break;
      for (const r of rows) {
        last = r.rowKey;
        try {
          if (!needsRotation(r[column])) continue;
          await db(table)
            .where({ [pk]: r.rowKey })
            .update({ [column]: encrypt(decrypt(r[column])) });
          rotated++;
          byTable[table]++;
        } catch (err) {
          failed.push({ table, id: r.rowKey, error: err.message });
        }
      }
    }
    if (byTable[table]) log(`  ${table}.${column}: ${byTable[table]} re-encrypted`);
  }
  return { rotated, failed, byTable };
}

/** Every *_enc column in the live schema (used by the test that keeps ENCRYPTED_COLUMNS complete). */
export async function encryptedColumnsInSchema() {
  const [rows] = await db.raw(
    "SELECT table_name AS t, column_name AS c FROM information_schema.columns WHERE table_schema = DATABASE() AND column_name LIKE '%\\_enc'",
  );
  return rows.map((r) => [r.t ?? r.TABLE_NAME, r.c ?? r.COLUMN_NAME]);
}
