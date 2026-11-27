import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.js', 'src/**/*.test.js'],
    environment: 'node',
    env: { NODE_ENV: 'test', LOG_LEVEL: 'silent', LOG_DIR: '' },
  },
});
