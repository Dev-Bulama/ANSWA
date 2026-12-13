/** Shared helpers for the Playwright screenshot harness. */
import fs from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';
import { env } from '../src/config/env.js';
import { demoTotpSecret } from '../src/db/seeds/demo.js';
import { totp, currentStep } from '../src/lib/totp.js';

export const VIEWPORTS = {
  desktop: { width: 1440, height: 900 },
  mobile: { width: 390, height: 844 },
};

export async function createHarness({ phase, base }) {
  const OUT = path.resolve(process.env.SCREENSHOTS_DIR ?? `docs/screenshots/phase-${phase}`);
  const shots = [];
  const consoleErrors = [];
  // Earlier runs may have used up the (persistent) auth rate limits on this machine.
  {
    const { db } = await import('../src/db/knex.js');
    await db('rate_limits').delete();
  }
  await fs.rm(OUT, { recursive: true, force: true });
  await fs.mkdir(OUT, { recursive: true });
  const browser = await chromium.launch();

  async function newContext(viewport, { dark = false, storageState } = {}) {
    const ctx = await browser.newContext({
      viewport: VIEWPORTS[viewport],
      deviceScaleFactor: 1,
      isMobile: viewport === 'mobile',
      hasTouch: viewport === 'mobile',
      storageState,
      // en-NG makes the marketing site pick Naira, like a visitor in Lagos.
      locale: 'en-NG',
    });
    await ctx.addInitScript((d) => {
      try {
        localStorage.setItem('theme', d ? 'dark' : 'light');
        localStorage.setItem('cookie-consent', 'accept:screenshot');
      } catch {
        /* ignore */
      }
    }, dark);
    return ctx;
  }

  function track(page, label, { expect4xx = false } = {}) {
    page.on('console', (m) => {
      if (m.type() !== 'error') return;
      if (expect4xx && /status of 4\d\d/.test(m.text())) return;
      consoleErrors.push(`${label}: ${m.text()}`);
    });
    page.on('pageerror', (e) => consoleErrors.push(`${label}: ${e.message}`));
  }

  async function settle(page) {
    await page.waitForLoadState('networkidle').catch(() => {});
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.evaluate(() => document.fonts?.ready);
    await page.waitForTimeout(250);
  }

  /** `element` (a locator) captures just that part of the page. */
  async function shot(page, area, name, viewport, caption, { fullPage = true, element } = {}) {
    await settle(page);
    const file = `${area}-${name}-${viewport}.png`;
    if (element) await element.screenshot({ path: path.join(OUT, file) });
    else await page.screenshot({ path: path.join(OUT, file), fullPage });
    shots.push({ file, area, caption: `${caption} (${viewport})` });
    process.stdout.write('.');
  }

  let lastStep = null;
  async function apiLogin(ctx, email, password, secretLabel) {
    const page = await ctx.newPage();
    await page.goto(`${base}/app/login`);
    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Password').fill(password);
    await page.getByRole('button', { name: 'Sign in' }).click();
    if (secretLabel) {
      await page.getByLabel('Authentication code').waitFor();
      const secret = demoTotpSecret(secretLabel, env.SEED_ADMIN_PASSWORD);
      const remaining = 30 - (Math.floor(Date.now() / 1000) % 30);
      if (lastStep === currentStep() || remaining < 3)
        await page.waitForTimeout((remaining + 1) * 1000);
      lastStep = currentStep();
      await page.getByLabel('Authentication code').fill(totp(secret));
      await page.getByRole('button', { name: /Verify/ }).click();
    }
    await page.waitForURL(/\/app\/(w|admin)/);
    await page.close();
    return ctx.storageState();
  }

  async function finish() {
    await browser.close();
    const { db } = await import('../src/db/knex.js');
    await db.destroy();
    const areas = [...new Set(shots.map((s) => s.area))];
    const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
    const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Phase ${phase} screenshots</title>
<style>body{font-family:system-ui,sans-serif;margin:0;padding:24px;background:#f4f5f7;color:#111}h1{margin:0 0 4px}h2{margin:32px 0 12px;text-transform:capitalize}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(280px,1fr));gap:16px}figure{margin:0;background:#fff;border-radius:10px;overflow:hidden;box-shadow:0 1px 3px #0002}
figure a{display:block;height:220px;overflow:hidden;background:#e5e7eb}figure img{width:100%;object-fit:cover;object-position:top}figcaption{padding:10px 12px;font-size:13px}code{font-size:11px;color:#666}</style></head>
<body><h1>Phase ${phase} screenshots</h1><p>${shots.length} captures · desktop 1440×900, mobile 390×844 · generated ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC</p>
${areas
  .map(
    (a) =>
      `<h2>${esc(a)}</h2><div class="grid">${shots
        .filter((s) => s.area === a)
        .map(
          (s) =>
            `<figure><a href="${s.file}"><img loading="lazy" src="${s.file}" alt="${esc(s.caption)}"></a><figcaption>${esc(s.caption)}<br><code>${s.file}</code></figcaption></figure>`,
        )
        .join('')}</div>`,
  )
  .join('\n')}
</body></html>`;
    await fs.writeFile(path.join(OUT, 'index.html'), html);
    await fs.writeFile(path.join(OUT, 'manifest.json'), JSON.stringify(shots, null, 2));
    console.log(`\n${shots.length} screenshots → ${path.relative(process.cwd(), OUT)}`);
    if (consoleErrors.length) {
      console.log(`\nBrowser console errors (${consoleErrors.length}):`);
      for (const e of [...new Set(consoleErrors)]) console.log(`  ${e}`);
      process.exitCode = 1;
    }
  }

  return { BASE: base, env, browser, newContext, track, shot, settle, apiLogin, finish, VIEWPORTS };
}
