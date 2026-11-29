/** E2E setup helpers (own DB connection per call, so spec files don't share a closed pool). */
import knexFactory from 'knex';
import { dbConfig } from '../src/db/knex.js';

export async function resetRateLimits() {
  const k = knexFactory(dbConfig());
  try {
    await k('rate_limits').delete();
  } finally {
    await k.destroy();
  }
}

/** Wait until the TOTP step is newer than the last one this user consumed (replay protection). */
export async function waitForFreshTotpStep(email) {
  const k = knexFactory(dbConfig());
  try {
    const row = await k('two_factor as t')
      .join('users as u', 'u.id', 't.user_id')
      .where('u.email', email)
      .first('t.last_used_step');
    const last = Number(row?.last_used_step ?? 0);
    for (;;) {
      const step = Math.floor(Date.now() / 30000);
      const remaining = 30 - (Math.floor(Date.now() / 1000) % 30);
      if (step > last && remaining > 3) return;
      await new Promise((r) => setTimeout(r, 1000));
    }
  } finally {
    await k.destroy();
  }
}
