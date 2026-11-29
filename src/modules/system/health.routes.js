import { Router } from 'express';
import { env } from '../../config/env.js';
import { db, capabilities } from '../../db/knex.js';
import { realtimeHealth } from '../../realtime/io.js';

const startedAt = new Date();

export const healthRouter = Router();

/** Liveness/readiness probe: process, database, realtime. */
healthRouter.get('/health', async (req, res) => {
  const checks = {};
  let ok = true;
  try {
    const t = Date.now();
    await db.raw('SELECT 1');
    checks.database = {
      ok: true,
      ms: Date.now() - t,
      engine: capabilities.engine,
      skipLocked: capabilities.skipLocked,
    };
  } catch (err) {
    ok = false;
    checks.database = { ok: false, error: err.code || 'unavailable' };
  }
  checks.realtime = realtimeHealth();
  res.status(ok ? 200 : 503).json({
    status: ok ? 'ok' : 'degraded',
    env: env.NODE_ENV,
    demoMode: env.DEMO_MODE,
    uptimeSeconds: Math.round(process.uptime()),
    startedAt: startedAt.toISOString(),
    node: process.version,
    checks,
  });
});

healthRouter.get('/health/realtime', (req, res) => res.json(realtimeHealth()));
