/**
 * `npm audit --omit=dev` that fails on high/critical advisories, except the few listed in ACCEPTED (D-189):
 * each names the advisory, the only package that may pull it in, why it is accepted, and a date to look again.
 * Anything else (or an accepted advisory reached through another package) fails as before.
 */
import { spawnSync } from 'node:child_process';

const ACCEPTED = [
  {
    // domutils@3 deep-nesting CPU/stack issues: only reachable through mailparser → html-to-text →
    // htmlparser2@10, which pins domutils@3 (the fix is domutils@4, ESM-only). Inbound email size is capped.
    ids: [
      'GHSA-42h4-gpjh-8xhf',
      'GHSA-qx47-vpjg-465w',
      'GHSA-f3vc-4w2g-4762',
      'GHSA-5pwf-qwq7-cwxj',
      'GHSA-pvqx-4ghw-x6gp',
      'GHSA-67qx-9g9r-35qr',
    ],
    via: 'mailparser',
    until: '2027-03-31',
  },
];

const out = spawnSync('npm', ['audit', '--omit=dev', '--json'], { encoding: 'utf8' });
const report = JSON.parse(out.stdout || '{}');
const vulns = report.vulnerabilities ?? {};
const ghsa = (url) => String(url).split('/').pop();

/** Packages that depend (directly or not) on `name`, up to the top level. */
function roots(name, seen = new Set()) {
  const v = vulns[name];
  if (!v || seen.has(name)) return [];
  seen.add(name);
  if (v.isDirect) return [name];
  return v.effects?.length ? v.effects.flatMap((e) => roots(e, seen)) : [name];
}

const problems = [];
const today = new Date().toISOString().slice(0, 10);
for (const [name, v] of Object.entries(vulns)) {
  if (!['high', 'critical'].includes(v.severity)) continue;
  for (const via of v.via) {
    if (typeof via === 'string') continue; // reported on the package it comes from
    const id = ghsa(via.url);
    const rule = ACCEPTED.find((r) => r.ids.includes(id) && today <= r.until);
    const from = [...new Set(roots(name))];
    if (rule && from.every((r) => r === rule.via)) continue;
    problems.push(`${name}: ${via.title} (${id}) via ${from.join(', ')}`);
  }
}
if (problems.length) {
  console.error(`High or critical advisories:\n- ${problems.join('\n- ')}`);
  process.exit(1);
}
console.log(
  'npm audit: no high or critical advisories (accepted ones listed in scripts/audit.js).',
);
