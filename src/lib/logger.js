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
    const dir = path.resolve(env.LOG_DIR);
    fs.mkdirSync(dir, { recursive: true });
    streams.push({ stream: pino.destination({ dest: path.join(dir, 'app.log'), sync: false }) });
  }
  return pino.multistream(streams);
}

export const logger = pino(
  {
    level: env.LOG_LEVEL,
    redact: { paths: REDACT_PATHS, censor: '[redacted]' },
    base: { app: 'answa' },
    timestamp: pino.stdTimeFunctions.isoTime,
  },
  env.LOG_LEVEL === 'silent' ? undefined : destinations(),
);
