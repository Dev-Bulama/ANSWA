/**
 * Typed application errors. The error middleware turns these into the
 * standard JSON shape: { error: { code, message, details?, cta? } }.
 */
export class AppError extends Error {
  /**
   * @param {string} code      machine-readable code, e.g. "NOT_FOUND"
   * @param {string} message   human-readable message, safe to show users
   * @param {number} status    HTTP status
   * @param {{details?: unknown, cta?: string[]}} [extra]
   */
  constructor(code, message, status = 400, extra = {}) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.status = status;
    this.details = extra.details;
    this.cta = extra.cta;
  }
}

export const notFound = (what = 'Resource') => new AppError('NOT_FOUND', `${what} not found`, 404);
export const forbidden = (message = 'You do not have permission to do that') =>
  new AppError('FORBIDDEN', message, 403);
export const unauthorized = (message = 'Please sign in') =>
  new AppError('UNAUTHORIZED', message, 401);
