/**
 * POST /internal/cron/tick?token=…  hPanel Cron Jobs backup (every minute).
 * Enqueues due scheduled tasks and works the queue for up to ~20 s, in case the
 * process was asleep and the in-process scheduler missed its slot.
 */
import { Router } from 'express';
import { env } from '../../config/env.js';
import { safeEqual } from '../../lib/crypto.js';
import { AppError } from '../../lib/errors.js';
import { runDueTasks } from '../../jobs/scheduler.js';
import { rateLimit } from '../../middleware/rateLimit.js';

export function internalRouter(worker) {
  const r = Router();
  r.post('/cron/tick', rateLimit({ name: 'cron', limit: 12, windowSec: 60 }), async (req, res) => {
    const token = req.query.token ?? req.get('x-cron-token');
    if (!env.CRON_TOKEN || !safeEqual(token, env.CRON_TOKEN)) {
      throw new AppError('FORBIDDEN', 'Invalid cron token', 403);
    }
    const enqueued = await runDueTasks('tick');
    const started = Date.now();
    if (worker) {
      await Promise.race([worker.drain(20), new Promise((r2) => setTimeout(r2, 20_000))]);
    }
    res.json({ ok: true, enqueued, workedMs: Date.now() - started });
  });
  return r;
}
