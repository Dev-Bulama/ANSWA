/**
 * zod validation. Parsed values land on req.valid.{body,query,params}
 * (Express 5 makes req.query read-only, so we never mutate it).
 */
import { AppError } from '../lib/errors.js';

export function validate(schemas) {
  return (req, res, next) => {
    req.valid ??= {};
    for (const part of ['params', 'query', 'body']) {
      if (!schemas[part]) continue;
      const result = schemas[part].safeParse(req[part] ?? {});
      if (!result.success) {
        const fields = {};
        for (const issue of result.error.issues) {
          const k = issue.path.join('.') || part;
          fields[k] ??= issue.message;
        }
        return next(
          new AppError('VALIDATION_FAILED', 'Please check the highlighted fields', 422, {
            details: { fields },
          }),
        );
      }
      req.valid[part] = result.data;
    }
    next();
  };
}
