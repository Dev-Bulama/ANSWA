/**
 * Draws the illustrations used by sample products (D-201) into public/img/samples/<icon>.jpg.
 * Icons come from lucide (ISC licence, already a dependency). Run: npm run samples:images
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { SAMPLE_ICONS } from '../src/modules/commerce/samples.js';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const out = path.join(root, 'public/img/samples');
// Soft background + strong ink per picture; picked by name so each icon keeps its colours.
const PALETTE = [
  ['#fde7d9', '#f8c9a8', '#9a3412'],
  ['#e0f2fe', '#bae6fd', '#075985'],
  ['#ede9fe', '#d8cffd', '#5b21b6'],
  ['#dcfce7', '#b4f0c8', '#166534'],
  ['#fef3c7', '#fde08a', '#92400e'],
  ['#fce7f3', '#f9c6df', '#9d174d'],
  ['#e0e7ff', '#c3cdfd', '#3730a3'],
  ['#ccfbf1', '#a2efdf', '#115e59'],
];

const pick = (name) => PALETTE[[...name].reduce((a, c) => a + c.charCodeAt(0), 0) % PALETTE.length];

async function iconNode(name) {
  const mod = await import(`lucide-react/dist/esm/icons/${name}.mjs`);
  return mod.__iconData.node;
}

function svgFor(node, [bg1, bg2, ink]) {
  const shapes = node
    .map(([tag, attrs]) => {
      const a = Object.entries(attrs)
        .filter(([k]) => k !== 'key')
        .map(([k, v]) => `${k}="${String(v).replace(/"/g, '&quot;')}"`)
        .join(' ');
      return `<${tag} ${a}/>`;
    })
    .join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="800" viewBox="0 0 800 800">
  <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${bg1}"/><stop offset="1" stop-color="${bg2}"/></linearGradient></defs>
  <rect width="800" height="800" fill="url(#g)"/>
  <circle cx="660" cy="130" r="90" fill="#ffffff" opacity=".35"/>
  <circle cx="120" cy="700" r="140" fill="#ffffff" opacity=".25"/>
  <circle cx="400" cy="400" r="250" fill="#ffffff" opacity=".55"/>
  <ellipse cx="400" cy="640" rx="170" ry="18" fill="${ink}" opacity=".08"/>
  <g transform="translate(220 220) scale(15)" fill="none" stroke="${ink}" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round">${shapes}</g>
</svg>`;
}

await fs.mkdir(out, { recursive: true });
for (const name of SAMPLE_ICONS) {
  const svg = svgFor(await iconNode(name), pick(name));
  await sharp(Buffer.from(svg))
    .jpeg({ quality: 82, mozjpeg: true })
    .toFile(path.join(out, `${name}.jpg`));
}
console.log(`${SAMPLE_ICONS.length} images in public/img/samples`);
