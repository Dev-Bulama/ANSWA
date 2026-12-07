/**
 * Recurring business email jobs (Phase 9B):
 *   email.dns_check  every few minutes: domains whose next_check_at is due (setup: every 5 min; ready: daily)
 *   email.health     hourly: abuse signals per sending domain (bounce/complaint rate, volume spikes)
 */
import { db } from '../../db/knex.js';
import { logger } from '../../lib/logger.js';
import { registerJob } from '../../jobs/registry.js';
import { checkDomain, rebuildRecords } from './domains.js';
import { evaluateDomain } from './deliverability.js';
import './send.js';
import './ai.js';

registerJob('email.dns_check', async () => {
  const due = await db('email_domains')
    .whereNotNull('option')
    .where((q) => q.whereNull('next_check_at').orWhere('next_check_at', '<=', new Date()))
    .orderBy('next_check_at')
    .limit(50);
  for (const d of due) {
    try {
      if (!d.dns_ok_at) await rebuildRecords(d);
      await checkDomain(d);
    } catch (err) {
      logger.warn({ err: err.message, domain: d.public_id }, 'email DNS check failed');
      await db('email_domains')
        .where({ id: d.id })
        .update({ next_check_at: new Date(Date.now() + 15 * 60_000) });
    }
  }
  return { checked: due.length };
});

registerJob('email.health', async () => {
  const domains = await db('email_domains')
    .whereNotNull('sending_verified_at')
    .whereNull('sending_paused_at');
  let paused = 0;
  for (const d of domains) {
    const r = await evaluateDomain(d).catch((err) =>
      logger.warn({ err: err.message }, 'email health failed'),
    );
    if (r?.reason) paused += 1;
  }
  return { domains: domains.length, paused };
});
