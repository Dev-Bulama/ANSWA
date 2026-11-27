import { randomUUID } from 'node:crypto';

const VALID = /^[A-Za-z0-9._-]{8,64}$/;

/** Attach a request ID (reuse a sane upstream X-Request-Id) and echo it back. */
export function requestId() {
  return (req, res, next) => {
    const incoming = req.get('x-request-id');
    req.id = incoming && VALID.test(incoming) ? incoming : randomUUID();
    res.set('X-Request-Id', req.id);
    next();
  };
}
