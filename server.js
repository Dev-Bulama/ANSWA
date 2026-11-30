/**
 * hPanel entry point: HTTP server, Socket.IO, job worker and scheduler, with
 * graceful shutdown.
 */
import http from 'node:http';
import { env } from './src/config/env.js';
import { logger } from './src/lib/logger.js';
import { createApp } from './src/app.js';
import { db, probeCapabilities } from './src/db/knex.js';
import { createWorker } from './src/jobs/worker.js';
import { startScheduler, stopScheduler, runDueTasks } from './src/jobs/scheduler.js';
import { attachRealtime, closeRealtime } from './src/realtime/io.js';
import { sessionMiddleware } from './src/middleware/session.js';

const caps = await probeCapabilities().catch((err) => {
  logger.fatal({ err: err.message }, 'cannot reach the database: check DB_* settings in .env');
  process.exit(1);
});
logger.info(caps, 'database ready');

const [, pending] = await db.migrate.list();
if (pending.length)
  logger.warn(
    { pending: pending.length },
    'database has pending migrations: run `npm run migrate`',
  );

const worker = createWorker();
const app = createApp({ worker });
const server = http.createServer(app);
attachRealtime(server, sessionMiddleware);
// Realtime voice (Twilio Media Streams ↔ realtime model) on /voice/stream (D-065).
if (env.VOICE_GATEWAY_MODE === 'embedded') {
  const { attachVoiceGateway } = await import('./services/voice-gateway/bridge.js');
  attachVoiceGateway(server, {
    path: '/voice/stream',
    appUrl: `http://127.0.0.1:${env.PORT}`,
    log: logger,
  });
}

server.listen(env.PORT, () => {
  logger.info({ port: env.PORT, env: env.NODE_ENV, demoMode: env.DEMO_MODE }, 'server listening');
  worker.start();
  startScheduler();
  runDueTasks('scheduler').catch(() => {});
});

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
