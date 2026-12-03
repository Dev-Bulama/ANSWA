/**
 * Application logger (pino). Secrets are redacted by path. Logs go to stdout and,
 * when LOG_DIR is set, to a file too.
 */
import fs from 'node:fs';
import path from 'node:path';
import pino from 'pino';
import { env } from '../config/env.js';

export const REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'res.headers["set-cookie"]',
  '*.password',
  '*.password_hash',
  '*.apiKey',
  '*.api_key',
  '*.secret',
  '*.token',
  '*.accessToken',
  '*.card',
];

function destinations() {
  const streams = [{ stream: process.stdout }];
  if (env.LOG_DIR) {
    try {
      const dir = path.resolve(env.LOG_DIR);
      fs.mkdirSync(dir, { recursive: true });
      streams.push({ stream: pino.destination({ dest: path.join(dir, 'app.log'), sync: true }) });
    } catch (err) {
      process.stderr.write(`log folder not writable (${err.message}); logging to stdout only\n`);
    }
  }
  return pino.multistream(streams);
}

const EMAIL = /([A-Za-z0-9._%+-])[A-Za-z0-9._%+-]*@([A-Za-z0-9.-]+\.[A-Za-z]{2,})/g;
// International (+…) or local (0XXXXXXXXXX) numbers; dates and amounts don't match.
const PHONE = /\+\d[\d\s-]{8,}(\d{2})\b|\b0\d{8,9}(\d{2})\b/g;
/** Mask emails (a…@domain) and phone numbers (…12) in every string value of a log line. */
export function maskPii(value, depth = 0) {
  if (typeof value === 'string')
    return value.replace(EMAIL, '$1…@$2').replace(PHONE, (_m, a, b) => `…${a ?? b}`);
  if (depth > 4 || !value || typeof value !== 'object' || value instanceof Error) return value;
  if (Array.isArray(value)) return value.map((v) => maskPii(v, depth + 1));
  const out = {};
  for (const [k, v] of Object.entries(value)) out[k] = maskPii(v, depth + 1);
  return out;
}
const MASK =
  env.LOG_MASK_PII === 'true' || (env.LOG_MASK_PII === 'auto' && env.NODE_ENV === 'production');

export const logger = pino(
  {
    level: env.LOG_LEVEL,
    redact: { paths: REDACT_PATHS, censor: '[redacted]' },
    ...(MASK
      ? {
          formatters: { log: (obj) => maskPii(obj) },
          hooks: {
            logMethod(args, method) {
              method.apply(
                this,
                args.map((a) => (typeof a === 'string' ? maskPii(a) : a)),
              );
            },
          },
        }
      : {}),
    base: { app: 'zatai' },
    timestamp: pino.stdTimeFunctions.isoTime,
  },
  env.LOG_LEVEL === 'silent' ? undefined : destinations(),
);
