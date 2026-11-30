/**
 * Build the embeddable widget → public/widget.js and enforce the size budget
 * (35 KB gzipped). Run with `npm run build:widget` (part of `npm run build`).
 */
import { build } from 'esbuild';
import fs from 'node:fs';
import zlib from 'node:zlib';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, 'public/widget.js');
const BUDGET = 35 * 1024;

await build({
  entryPoints: [path.join(root, 'widget/src/index.ts')],
  outfile: out,
  bundle: true,
  minify: true,
  format: 'iife',
  target: ['es2020'],
  legalComments: 'none',
  charset: 'utf8',
});
const raw = fs.readFileSync(out);
const gz = zlib.gzipSync(raw, { level: 9 }).length;
console.warn(
  `widget.js ${(raw.length / 1024).toFixed(1)} KB, ${(gz / 1024).toFixed(1)} KB gzipped (budget ${BUDGET / 1024} KB)`,
);
if (gz > BUDGET) {
  console.error('Widget is over its size budget.');
  process.exit(1);
}
