import { AppError } from '../lib/errors.js';
import { logger } from '../lib/logger.js';
import { db } from '../db/knex.js';

/** 404 for unmatched /api routes. */
export function notFoundHandler(req, res) {
  res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Route not found' } });
}

function persistError(err, req) {
  db('error_logs')
    .insert({
      level: 'error',
      message: String(err?.message ?? err).slice(0, 1000),
      stack: err?.stack ? String(err.stack).slice(0, 60_000) : null,
      request_id: req.id ?? null,
      method: req.method,
      path: String(req.originalUrl ?? req.path)
        .split('?')[0]
        .slice(0, 500),
      user_id: req.ctx?.user?.id ?? null,
      workspace_id: req.ctx?.workspace?.id ?? null,
    })
    .catch(() => {});
}

/** Final error handler. Never leaks stack traces or internal messages to clients. */
export function errorHandler(err, req, res, _next) {
  if (err instanceof AppError) {
    return res.status(err.status).json({
      error: { code: err.code, message: err.message, details: err.details, cta: err.cta },
    });
  }
  if (err?.type === 'entity.parse.failed') {
    return res.status(400).json({ error: { code: 'BAD_JSON', message: 'Malformed JSON body' } });
  }
  if (err?.type === 'entity.too.large') {
    return res
      .status(413)
      .json({ error: { code: 'TOO_LARGE', message: 'Request body too large' } });
  }
  logger.error({ err, reqId: req.id, path: req.path }, 'unhandled request error');
  persistError(err, req);
  res.status(500).json({
    error: {
      code: 'INTERNAL',
      message: 'Something went wrong. Please try again.',
      requestId: req.id,
    },
  });
}
