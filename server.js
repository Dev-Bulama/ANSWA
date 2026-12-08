/**
 * App server: HTTP, Socket.IO, job worker and scheduler, with graceful shutdown.
 *
 * `node server.js` starts it directly. Hosts that `require()` their startup file
 * (hPanel/LiteSpeed) use `server.cjs`, which imports this module and calls start().
 * No top-level await anywhere in the module graph, so both ways work.
 */
import http from 'node:http';
import { createRequire } from 'node:module';
import { env } from './src/config/env.js';
import { logger } from './src/lib/logger.js';
import { createApp } from './src/app.js';
import { db, probeCapabilities } from './src/db/knex.js';
import { createWorker } from './src/jobs/worker.js';
import { startScheduler, stopScheduler, runDueTasks } from './src/jobs/scheduler.js';
import { attachRealtime, closeRealtime } from './src/realtime/io.js';
import { sessionMiddleware } from './src/middleware/session.js';

/** Run pending migrations and, on an empty database, the essential (non-demo) seeds. */
export async function prepareDatabase() {
  const [, pending] = await db.migrate.list();
  if (pending.length) {
    if (!env.AUTO_SETUP) {
      logger.warn({ pending: pending.length }, 'pending migrations: run `npm run migrate`');
      return;
    }
    logger.info({ pending: pending.length }, 'running database migrations');
    await db.migrate.latest();
  }
  const { runSeeds, seedStaff, backfillPlanLimits } = await import('./src/db/seeds/index.js');
  const plans = await db('plans').count({ n: '*' }).first();
  if (Number(plans?.n)) {
    // Plans made before a feature existed have no limit for it (read as 0): add the defaults.
    const changed = await backfillPlanLimits(db).catch((err) => {
      logger.warn({ err: err.message }, 'could not add new plan limits');
      return [];
    });
    if (changed.length) logger.info({ plans: changed }, 'added new plan limits');
  }
  if (!env.AUTO_SETUP) return;
  if (!Number(plans?.n)) {
    logger.info('empty database: creating plans, settings and the admin account');
    await runSeeds(db, { demo: false, log: (m) => logger.info(m.trim()) });
  } else if (
    env.SEED_ADMIN_PASSWORD &&
    !(await db('users').where({ email: env.SEED_ADMIN_EMAIL }).first())
  ) {
    await seedStaff(db, { log: (m) => logger.info(m.trim()) });
  }
}

/**
 * Connect to the database, prepare it and start listening.
 * @param {{ beforeListen?: () => Promise<void> }} [opts] e.g. close a fallback page on the same port
 */
export async function start({ beforeListen } = {}) {
  const caps = await probeCapabilities();
  logger.info(caps, 'database ready');
  await prepareDatabase();

  const worker = createWorker();
  const app = createApp({ worker });
  const server = http.createServer(app);
  attachRealtime(server, sessionMiddleware);
  // Realtime voice (Twilio Media Streams ↔ realtime model) on /voice/stream (D-065).
  if (env.VOICE_GATEWAY_MODE === 'embedded') {
    const { attachVoiceGateway } = await import('./services/voice-gateway/bridge.js');
    attachVoiceGateway(server, {
      path: '/voice/stream',
      appUrl: typeof env.PORT === 'number' ? `http://127.0.0.1:${env.PORT}` : env.APP_URL,
      log: logger,
    });
  }

  if (beforeListen) await beforeListen();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(env.PORT, () => {
      server.off('error', reject);
      resolve();
    });
  });
  logger.info({ port: env.PORT, env: env.NODE_ENV, demoMode: env.DEMO_MODE }, 'server listening');
  worker.start();
  startScheduler();
  runDueTasks('scheduler').catch(() => {});

  let shuttingDown = false;
  async function shutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, 'shutting down');
    setTimeout(() => process.exit(1), 10_000).unref();
    stopScheduler();
    await closeRealtime();
    await new Promise((r) => server.close(() => r()));
    await worker.stop();
    await db.destroy();
    process.exit(0);
  }
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('unhandledRejection', (reason) => {
    logger.error({ err: reason }, 'unhandled promise rejection');
  });
  process.on('uncaughtException', (err) => {
    logger.fatal({ err }, 'uncaught exception');
    shutdown('uncaughtException');
  });
  return server;
}

// Loaded as the entry file (`node server.js`, or a host that require()s it): hand over to
// server.cjs, which calls start() and shows a diagnostic page if start-up fails (D-080).
// server.cjs sets the flag before it imports this file, so it never starts twice.
if (!globalThis.__appBootManaged) createRequire(import.meta.url)('./server.cjs');
