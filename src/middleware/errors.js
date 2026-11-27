import { AppError } from '../lib/errors.js';
import { logger } from '../lib/logger.js';

/** 404 for unmatched /api routes; anything else falls through to the SPA/marketing later. */
export function notFoundHandler(req, res) {
  res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Route not found' } });
}

/** Final error handler. Never leaks stack traces or internal messages to clients. */
// eslint-disable-next-line no-unused-vars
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
  res.status(500).json({
    error: {
      code: 'INTERNAL',
      message: 'Something went wrong. Please try again.',
      requestId: req.id,
    },
  });
}
