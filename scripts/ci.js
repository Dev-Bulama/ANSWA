/**
 * CI pipeline: run every quality gate in order and stop at the first failure.
 * Later phases append: client build, widget build + size check, e2e.
 */
import { spawnSync } from 'node:child_process';

const steps = [
  ['lint', 'npm', ['run', 'lint']],
  ['format', 'npm', ['run', 'format:check']],
  ['test', 'npm', ['test']],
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
