/**
 * Environment configuration, validated with zod at boot.
 *
 * Only bootstrap values and secrets that are needed before the database is
 * reachable live in the environment. Everything else is in platform_settings.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { z } from 'zod';

// Read .env from the app folder: hosts may start the app from another working directory.
export const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
dotenv.config({ path: path.join(APP_ROOT, '.env'), quiet: true });

const bool = z
  .enum(['true', 'false', '1', '0', 'yes', 'no', ''])
  .transform((v) => ['true', '1', 'yes'].includes(v));

const base64Key = z.string().refine((v) => v === '' || Buffer.from(v, 'base64').length === 32, {
  message: 'must be 32 bytes encoded as base64',
});

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  // A port number, or a socket/pipe path some hosts (LiteSpeed, Passenger) pass instead.
  PORT: z
    .string()
    .trim()
    .default('3000')
    .transform((v) => (/^\d+$/.test(v) ? Number(v) : v)),
  APP_URL: z.url().default('http://localhost:3000'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  // Mask emails and phone numbers in logs ('auto' = on in production).
  LOG_MASK_PII: z.enum(['auto', 'true', 'false']).default('auto'),
  LOG_DIR: z.string().default('storage/logs'),
  TRUST_PROXY: bool.default(true),

  APP_ENCRYPTION_KEY: base64Key.default(''),
  APP_ENCRYPTION_KEY_PREVIOUS: base64Key.default(''),
  SESSION_SECRET: z.string().default(''),
  CRON_TOKEN: z.string().default(''),

  DB_HOST: z.string().default('127.0.0.1'),
  DB_PORT: z.coerce.number().int().positive().default(3306),
  DB_USER: z.string().default('answa'),
  DB_PASSWORD: z.string().default(''),
  DB_NAME: z.string().default('answa'),
  DB_NAME_TEST: z.string().default('answa_test'),
  DB_POOL_MAX: z.coerce.number().int().positive().default(10),

  DEMO_MODE: z.enum(['auto', 'on', 'off']).default('auto'),
  // On start: run pending migrations and, on an empty database, create plans, settings and the admin.
  AUTO_SETUP: bool.default(true),

  SEED_ADMIN_EMAIL: z.string().default('admin@answa.test'),
  SEED_ADMIN_PASSWORD: z.string().default(''),
  SEED_DEMO_PASSWORD: z.string().default(''),

  STORAGE_DRIVER: z.enum(['local', 's3']).default('local'),
  STORAGE_LOCAL_PATH: z.string().default('storage/files'),

  VOICE_GATEWAY_MODE: z.enum(['embedded', 'external', 'off']).default('off'),
  VOICE_GATEWAY_URL: z.string().default(''),
  VOICE_GATEWAY_SECRET: z.string().default(''),

  OPENAI_API_KEY: z.string().default(''),
  ANTHROPIC_API_KEY: z.string().default(''),
});

/** Secrets that must be present in production. */
const REQUIRED_IN_PRODUCTION = [
  'APP_ENCRYPTION_KEY',
  'SESSION_SECRET',
  'CRON_TOKEN',
  'DB_PASSWORD',
];

/**
 * Parse and validate an environment object.
 * @param {Record<string, string | undefined>} source
 * @returns {z.infer<typeof schema>}
 */
export function loadEnv(source = process.env) {
  const result = schema.safeParse(source);
  if (!result.success) {
    const lines = result.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`);
    throw new Error(`Invalid environment configuration:\n${lines.join('\n')}`);
  }
  const env = result.data;
  if (env.NODE_ENV === 'production') {
    const missing = REQUIRED_IN_PRODUCTION.filter((k) => !env[k]);
    if (missing.length) {
      throw new Error(`Missing required production settings: ${missing.join(', ')}`);
    }
    if (env.DEMO_MODE === 'on') {
      throw new Error('DEMO_MODE=on is not allowed in production');
    }
  }
  return Object.freeze(env);
}

export const env = loadEnv();
