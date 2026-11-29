import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.js', 'src/**/*.test.js'],
    environment: 'node',
    env: {
      NODE_ENV: 'test',
      LOG_LEVEL: 'silent',
      LOG_DIR: '',
      DEMO_MODE: 'auto',
      APP_URL: 'http://localhost:3000',
    },
    globalSetup: ['tests/helpers/globalSetup.js'],
    // One shared test database: run files one at a time.
    fileParallelism: false,
    testTimeout: 20_000,
    hookTimeout: 60_000,
  },
});
