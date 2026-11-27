/**
 * Express application factory. Kept separate from server.js so tests can build
 * an app without opening a port or starting background workers.
 */
import express from 'express';
import helmet from 'helmet';
import { env } from './config/env.js';
import { requestId } from './middleware/requestId.js';
import { errorHandler, notFoundHandler } from './middleware/errors.js';
import { healthRouter } from './modules/system/health.routes.js';

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  if (env.TRUST_PROXY) app.set('trust proxy', 1);

  app.use(requestId());
  app.use(
    helmet({
      contentSecurityPolicy: {
        useDefaults: true,
        directives: {
          'default-src': ["'self'"],
          'script-src': ["'self'"],
          'style-src': ["'self'", 'https://fonts.googleapis.com'],
          'font-src': ["'self'", 'https://fonts.gstatic.com'],
          'img-src': ["'self'", 'data:', 'blob:'],
          'connect-src': ["'self'"],
          'frame-ancestors': ["'none'"],
        },
      },
      crossOriginEmbedderPolicy: false,
    }),
  );
  app.use(express.json({ limit: '1mb' }));

  app.use('/api', healthRouter);

  app.get('/', (req, res) => {
    res.type('text/plain').send('Answa platform: Phase 0 scaffold is running.');
  });

  app.use('/api', notFoundHandler);
  app.use(errorHandler);
  return app;
}
