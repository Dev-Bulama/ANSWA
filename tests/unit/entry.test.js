import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

// Hosts such as hPanel/LiteSpeed load the entry file with require(). That fails with
// ERR_REQUIRE_ASYNC_MODULE if anything server.js imports uses top-level await (D-080).
describe('entry file', () => {
  it('server.js can be require()d (no top-level await in its module graph)', () => {
    const r = spawnSync(
      process.execPath,
      [
        '--experimental-print-required-tla',
        '-e',
        "globalThis.__appBootManaged = true; const m = require('./server.js'); console.log(typeof m.start); process.exit(0);",
      ],
      {
        cwd: root,
        encoding: 'utf8',
        env: { ...process.env, LOG_LEVEL: 'silent' },
        timeout: 60_000,
      },
    );
    expect(r.stderr).not.toMatch(/top-level await|ERR_REQUIRE_ASYNC_MODULE/);
    expect(r.stdout.trim().split('\n').at(-1)).toBe('function');
  });
});
