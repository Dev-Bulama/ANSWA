import { Router } from 'express';
import { env } from '../../config/env.js';

const startedAt = new Date();

export const healthRouter = Router();

/**
 * Liveness/readiness probe. Later phases add db, jobs, cron and realtime checks
 * (see ARCHITECTURE.md §7–8).
 */
healthRouter.get('/health', (req, res) => {
  res.json({
    status: 'ok',
    env: env.NODE_ENV,
    demoMode: env.DEMO_MODE,
    uptimeSeconds: Math.round(process.uptime()),
    startedAt: startedAt.toISOString(),
    node: process.version,
    checks: {},
  });
});
