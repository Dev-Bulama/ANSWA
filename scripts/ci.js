/**
 * CI pipeline: run every quality gate in order and stop at the first failure.
 *   lint → format → unit/API/tenant-isolation tests (needs a test DB) → build → audit
 * E2E (npm run e2e) runs separately against a seeded, running app.
 */
import { spawnSync } from 'node:child_process';

const steps = [
  ['lint', 'npm', ['run', 'lint']],
  ['format', 'npm', ['run', 'format:check']],
  ['test', 'npm', ['test']],
  ['build', 'npm', ['run', 'build']],
  ['audit', 'npm', ['run', 'audit']],
];

for (const [name, cmd, args] of steps) {
  console.log(`\n▶ ${name}`);
  const r = spawnSync(cmd, args, { stdio: 'inherit', shell: process.platform === 'win32' });
  if (r.status !== 0) {
    console.error(`\n✖ CI failed at step: ${name}`);
    process.exit(r.status ?? 1);
  }
}
console.log('\n✔ CI passed');
