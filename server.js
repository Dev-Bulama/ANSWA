/**
 * hPanel entry point. Loads config, starts the HTTP server and shuts down
 * gracefully. Later phases also start the job worker, scheduler and Socket.IO here.
 */
import http from 'node:http';
import { env } from './src/config/env.js';
import { logger } from './src/lib/logger.js';
import { createApp } from './src/app.js';

const app = createApp();
const server = http.createServer(app);

server.listen(env.PORT, () => {
  logger.info({ port: env.PORT, env: env.NODE_ENV, demoMode: env.DEMO_MODE }, 'server listening');
});

let shuttingDown = false;
function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, 'shutting down');
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 10_000).unref();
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
