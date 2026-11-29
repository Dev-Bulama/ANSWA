import { describe, expect, it } from 'vitest';
import { loadEnv } from '../../src/config/env.js';

const key = Buffer.alloc(32, 7).toString('base64');
const prod = {
  NODE_ENV: 'production',
  APP_ENCRYPTION_KEY: key,
  SESSION_SECRET: 's',
  CRON_TOKEN: 'c',
  DB_PASSWORD: 'p',
};

describe('loadEnv', () => {
  it('applies defaults', () => {
    const env = loadEnv({});
    expect(env.PORT).toBe(3000);
    expect(env.DEMO_MODE).toBe('auto');
    expect(env.TRUST_PROXY).toBe(true);
  });
  it('rejects an encryption key that is not 32 bytes', () => {
    expect(() => loadEnv({ APP_ENCRYPTION_KEY: 'c2hvcnQ=' })).toThrow(/32 bytes/);
  });
  it('requires secrets in production', () => {
    expect(() => loadEnv({ NODE_ENV: 'production' })).toThrow(/APP_ENCRYPTION_KEY/);
  });
  it('forbids DEMO_MODE=on in production', () => {
    expect(() => loadEnv({ ...prod, DEMO_MODE: 'on' })).toThrow(/DEMO_MODE/);
  });
  it('accepts a complete production config', () => {
    const env = loadEnv({ ...prod, DEMO_MODE: 'off' });
    expect(env.NODE_ENV).toBe('production');
    expect(Object.isFrozen(env)).toBe(true);
  });
});
