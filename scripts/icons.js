/**
 * Render PWA icons (192/512 PNG + maskable) from public/favicon.svg with the
 * pre-installed Chromium. Run after changing the favicon: node scripts/icons.js
 */
import { chromium } from 'playwright';
import fs from 'node:fs/promises';

const svg = await fs.readFile('public/favicon.svg', 'utf8');
const browser = await chromium.launch();
const page = await browser.newPage();
for (const [size, maskable] of [
  [192, false],
  [512, false],
  [512, true],
]) {
  // Maskable icons need a safe zone: the glyph sits in the middle 80%.
  const inner = maskable ? Math.round(size * 0.8) : size;
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(
    `<html><body style="margin:0;display:grid;place-items:center;width:${size}px;height:${size}px;background:${maskable ? '#4f46e5' : 'transparent'}">${svg.replace('<svg ', `<svg width="${inner}" height="${inner}" `)}</body></html>`,
  );
  await page.screenshot({
    path: `public/icons/icon-${size}${maskable ? '-maskable' : ''}.png`,
    omitBackground: !maskable,
  });
}
await browser.close();
console.warn('icons written to public/icons/');
