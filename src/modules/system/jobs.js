import { db } from '../../db/knex.js';
import { registerJob } from '../../jobs/registry.js';
import { pruneJobs } from '../../jobs/queue.js';
import { pruneRateLimits } from '../../middleware/rateLimit.js';
import { sessionStore } from '../../middleware/session.js';

/** Hourly housekeeping. */
registerJob('system.prune', async () => {
  const day = 86400_000;
  await Promise.all([
    sessionStore.prune(),
    pruneRateLimits(),
    pruneJobs(7),
    db('password_resets')
      .where('expires_at', '<', new Date(Date.now() - day))
      .delete(),
    db('email_verifications')
      .where('expires_at', '<', new Date(Date.now() - 7 * day))
      .delete(),
    db('user_sessions')
      .whereNotNull('revoked_at')
      .where('revoked_at', '<', new Date(Date.now() - 30 * day))
      .delete(),
    db('error_logs')
      .where('created_at', '<', new Date(Date.now() - 90 * day))
      .delete(),
    db('email_logs')
      .where('created_at', '<', new Date(Date.now() - 90 * day))
      .delete(),
    db('login_history')
      .where('created_at', '<', new Date(Date.now() - 180 * day))
      .delete(),
    // Demo-mode previews are only kept for a week.
    db('email_logs')
      .whereNotNull('preview_html')
      .where('created_at', '<', new Date(Date.now() - 7 * day))
      .update({ preview_html: null }),
  ]);
});

/** Proves the worker is processing jobs; shown on Admin → System. */
registerJob('system.heartbeat', async () => {
  await db.raw(
    `INSERT INTO cron_runs (task, source, last_run_at, runs) VALUES ('worker.heartbeat', 'scheduler', NOW(3), 1)
     ON DUPLICATE KEY UPDATE last_run_at = NOW(3), runs = runs + 1`,
  );
});
