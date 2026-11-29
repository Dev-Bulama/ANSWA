/**
 * Fixed-window rate limiter. Tier 1 is in memory (cheap, per process). With
 * persist: true the counter is also kept in MySQL (`rate_limits`), so limits
 * survive the restarts that are common on shared hosting (D-008).
 */
import { db } from '../db/knex.js';
import { AppError } from '../lib/errors.js';

const memory = new Map();

export function resetRateLimits() {
  memory.clear();
  return db('rate_limits').delete();
}

async function hitPersistent(bucket, resetAt) {
  await db.raw(
    'INSERT INTO rate_limits (bucket, hits, reset_at) VALUES (?, 1, ?) ON DUPLICATE KEY UPDATE hits = hits + 1',
    [bucket, resetAt],
  );
  const row = await db('rate_limits').where({ bucket }).first('hits');
  return row?.hits ?? 1;
}

function hitMemory(bucket, resetAt) {
  const entry = memory.get(bucket);
  if (!entry || entry.resetAt <= Date.now()) {
    memory.set(bucket, { hits: 1, resetAt });
    if (memory.size > 50_000) {
      for (const [k, v] of memory) if (v.resetAt <= Date.now()) memory.delete(k);
    }
    return 1;
  }
  entry.hits += 1;
  return entry.hits;
}

/**
 * @param {{name: string, limit: number, windowSec: number, key?: (req) => string, persist?: boolean, message?: string}} opts
 */
export function rateLimit({
  name,
  limit,
  windowSec,
  key = (req) => req.ip,
  persist = false,
  message,
}) {
  return async (req, res, next) => {
    try {
      const windowMs = windowSec * 1000;
      const windowStart = Math.floor(Date.now() / windowMs) * windowMs;
      const resetAt = windowStart + windowMs;
      const bucket = `${name}:${key(req)}:${windowStart}`.slice(0, 191);
      const hits = persist ? await hitPersistent(bucket, resetAt) : hitMemory(bucket, resetAt);
      res.set('RateLimit-Limit', String(limit));
      res.set('RateLimit-Remaining', String(Math.max(0, limit - hits)));
      if (hits > limit) {
        const retry = Math.ceil((resetAt - Date.now()) / 1000);
        res.set('Retry-After', String(retry));
        return next(
          new AppError(
            'RATE_LIMITED',
            message ?? `Too many attempts. Try again in ${retry} seconds.`,
            429,
          ),
        );
      }
      next();
    } catch (err) {
      next(err);
    }
  };
}

/** Delete expired persistent buckets (scheduled job). */
export function pruneRateLimits() {
  return db('rate_limits').where('reset_at', '<', Date.now()).delete();
}
