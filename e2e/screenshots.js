/**
 * Capture every page/state built in a phase: npm run screenshots -- --phase 2
 * Needs the app running (BASE_URL, default http://localhost:3000) with seeded
 * demo data. Writes docs/screenshots/phase-<n>/*.png and an index.html gallery.
 */
import { createHarness } from './lib.js';

const phase = process.argv.includes('--phase')
  ? process.argv[process.argv.indexOf('--phase') + 1]
  : '2';
const h = await createHarness({ phase, base: process.env.BASE_URL ?? 'http://localhost:3000' });
const { default: run } = await import(`./phases/phase${phase}.js`);
try {
  await run(h);
} catch (err) {
  // Save what every open page looked like when the capture failed.
  let i = 0;
  for (const ctx of h.browser.contexts())
    for (const page of ctx.pages())
      await page.screenshot({ path: `/tmp/screenshot-failure-${i++}.png` }).catch(() => {});
  console.error(`\nCapture failed (${i} page snapshots in /tmp/screenshot-failure-*.png)`);
  throw err;
}
await h.finish();
