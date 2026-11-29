/**
 * Capture every page/state built so far: npm run screenshots [-- --phase 1]
 * Needs the app running (BASE_URL, default http://localhost:3000) with seeded
 * demo data. Writes docs/screenshots/phase-<n>/*.png and an index.html gallery.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';
import { env } from '../src/config/env.js';
import { demoTotpSecret } from '../src/db/seeds/demo.js';
import { totp, currentStep } from '../src/lib/totp.js';

const BASE = process.env.BASE_URL ?? 'http://localhost:3000';
const phase = process.argv.includes('--phase')
  ? process.argv[process.argv.indexOf('--phase') + 1]
  : '1';
const OUT = path.resolve(`docs/screenshots/phase-${phase}`);
const VIEWPORTS = { desktop: { width: 1440, height: 900 }, mobile: { width: 390, height: 844 } };
const shots = [];
const consoleErrors = [];

// Earlier runs may have used up the (persistent) auth rate limits on this machine.
{
  const { db } = await import('../src/db/knex.js');
  await db('rate_limits').delete();
  await db.destroy();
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
    // Screens that deliberately show validation/auth errors produce 4xx responses.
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

async function shot(page, area, name, viewport, caption, { fullPage = true } = {}) {
  await settle(page);
  const file = `${area}-${name}-${viewport}.png`;
  await page.screenshot({ path: path.join(OUT, file), fullPage });
  shots.push({ file, area, caption: `${caption} (${viewport})` });
  process.stdout.write('.');
}

async function apiLogin(ctx, email, password, secretLabel) {
  const page = await ctx.newPage();
  await page.goto(`${BASE}/app/login`);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  if (secretLabel) {
    await page.getByLabel('Authentication code').waitFor();
    // Avoid reusing a TOTP step that an earlier login already consumed.
    const secret = demoTotpSecret(secretLabel, env.SEED_ADMIN_PASSWORD);
    const remaining = 30 - (Math.floor(Date.now() / 1000) % 30);
    if (apiLogin.lastStep === currentStep() || remaining < 3)
      await page.waitForTimeout((remaining + 1) * 1000);
    apiLogin.lastStep = currentStep();
    await page.getByLabel('Authentication code').fill(totp(secret));
    await page.getByRole('button', { name: /Verify/ }).click();
  }
  await page.waitForURL(/\/app\/(w|admin)/);
  await page.close();
  return ctx.storageState();
}

const DEMO = env.SEED_DEMO_PASSWORD;
const ADMIN = env.SEED_ADMIN_PASSWORD;

// ---------------------------------------------------------------- marketing
for (const vp of Object.keys(VIEWPORTS)) {
  const ctx = await newContext(vp);
  const page = await ctx.newPage();
  track(page, `marketing ${vp}`, { expect4xx: true });
  for (const [p, name, caption] of [
    ['/', 'home', 'Marketing home page'],
    ['/features', 'features', 'Features index'],
    ['/features/whatsapp', 'feature-whatsapp', 'Feature page: WhatsApp'],
    ['/solutions', 'solutions', 'Solutions by industry'],
    ['/solutions/restaurants', 'solution-restaurants', 'Industry page: Restaurants'],
    ['/pricing', 'pricing-ngn', 'Pricing in Naira (auto-detected for Nigeria)'],
    ['/pricing?currency=USD&interval=yearly', 'pricing-usd-yearly', 'Pricing in USD, yearly'],
    ['/integrations', 'integrations', 'Integrations'],
    ['/contact', 'contact', 'Contact form'],
    ['/legal/privacy', 'legal-privacy', 'Legal: Privacy Policy'],
    ['/this-page-does-not-exist', '404', 'Branded 404 page'],
  ]) {
    await page.goto(`${BASE}${p}`);
    await shot(page, 'marketing', name, vp, caption);
  }
  if (vp === 'mobile') {
    await page.goto(`${BASE}/`);
    await page.locator('summary[aria-label="Open menu"]').click();
    await shot(page, 'marketing', 'menu-open', vp, 'Mobile navigation menu', { fullPage: false });
  }
  await page.goto(`${BASE}/contact`);
  await page.getByRole('button', { name: 'Send message' }).click();
  await shot(page, 'marketing', 'contact-errors', vp, 'Contact form validation errors');
  await ctx.close();
}

// ---------------------------------------------------------------- auth screens
for (const vp of Object.keys(VIEWPORTS)) {
  const ctx = await newContext(vp);
  const page = await ctx.newPage();
  track(page, `auth ${vp}`, { expect4xx: true });
  await page.goto(`${BASE}/app/login`);
  await shot(page, 'auth', 'login', vp, 'Sign in');
  await page.getByLabel('Email').fill('bisi@iyabisiskitchen.ng');
  await page.getByLabel('Password').fill('wrong-password');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('alert').first().waitFor();
  await shot(page, 'auth', 'login-error', vp, 'Sign in with a wrong password');
  await page.goto(`${BASE}/app/register`);
  await shot(page, 'auth', 'register', vp, 'Create account');
  await page.getByRole('button', { name: 'Create my account' }).click();
  await page.getByRole('alert').first().waitFor();
  await shot(page, 'auth', 'register-errors', vp, 'Create account with field errors');
  await page.goto(`${BASE}/app/forgot-password`);
  await shot(page, 'auth', 'forgot-password', vp, 'Forgot password');
  await page.getByLabel('Email').fill('bisi@iyabisiskitchen.ng');
  await page.getByRole('button', { name: 'Send reset link' }).click();
  await page.getByText('Check your email').waitFor();
  await shot(page, 'auth', 'forgot-password-sent', vp, 'Forgot password: link sent');
  await page.goto(`${BASE}/app/reset-password?token=expired-demo-token`);
  await page.getByLabel('New password').fill('a-brand-new-password');
  await page.getByRole('button', { name: 'Save new password' }).click();
  await page.getByRole('alert').first().waitFor();
  await shot(page, 'auth', 'reset-password-expired', vp, 'Reset password with an expired link');
  await page.goto(`${BASE}/app/verify-email?token=invalid-demo-token`);
  await page.getByText(/invalid or has expired/).waitFor();
  await shot(page, 'auth', 'verify-email-invalid', vp, 'Email confirmation link expired');
  await page.goto(`${BASE}/app/login`);
  await page.getByLabel('Email').fill(env.SEED_ADMIN_EMAIL);
  await page.getByLabel('Password').fill(ADMIN);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByLabel('Authentication code').waitFor();
  await shot(page, 'auth', 'login-2fa', vp, 'Two-factor code step');
  await ctx.close();
}

// ---------------------------------------------------------------- workspace dashboard
const bisiState = await apiLogin(await newContext('desktop'), 'bisi@iyabisiskitchen.ng', DEMO);
const meRes = await (
  await browser.newContext({ storageState: bisiState })
).request.get(`${BASE}/api/auth/me`);
const ws = (await meRes.json()).workspaces[0].id;
const W = `${BASE}/app/w/${ws}`;

for (const vp of Object.keys(VIEWPORTS)) {
  for (const dark of vp === 'desktop' ? [false, true] : [false]) {
    const ctx = await newContext(vp, { dark, storageState: bisiState });
    const page = await ctx.newPage();
    track(page, `dashboard ${vp}${dark ? ' dark' : ''}`);
    const suffix = dark ? `${vp}-dark` : vp;
    const pages = [
      ['', 'home', 'Dashboard home with setup checklist'],
      ['/settings/workspace', 'settings-workspace', 'Settings: business profile'],
      ['/settings/team', 'settings-team', 'Settings: team & invitations'],
      ['/settings/profile', 'settings-profile', 'Settings: my profile & appearance'],
      ['/settings/security', 'settings-security', 'Settings: security (2FA, password, devices)'],
      ['/inbox', 'module-inbox-planned', 'Module not built yet: Inbox (arrives Phase 4)'],
      ['/domains', 'module-domains-coming-soon', 'Domains & Hosting: Coming Soon'],
    ];
    for (const [p, name, caption] of dark ? pages.slice(0, 3) : pages) {
      await page.goto(`${W}${p}`);
      await shot(page, 'dashboard', name, suffix, `${caption}${dark ? ' · dark mode' : ''}`);
    }
    if (!dark) {
      await page.goto(W);
      if (vp === 'mobile') {
        await page.getByRole('button', { name: 'Open menu' }).click();
        await shot(page, 'dashboard', 'mobile-menu', vp, 'Sidebar as a mobile drawer', {
          fullPage: false,
        });
        await page.getByRole('button', { name: 'Close menu' }).click();
      }
      await page.getByRole('button', { name: /^Notifications/ }).click();
      await shot(page, 'dashboard', 'notifications', vp, 'Notifications dropdown', {
        fullPage: false,
      });
      await page.keyboard.press('Escape');
      await page.goto(`${W}/settings/team`);
      await page
        .getByRole('button', { name: /Invite/ })
        .first()
        .click();
      await page.getByLabel('Email address').fill('ada@iyabisiskitchen.ng');
      await shot(page, 'dashboard', 'team-invite-dialog', vp, 'Invite a teammate dialog', {
        fullPage: false,
      });
      await page.keyboard.press('Escape');
      await page.goto(`${W}/settings/security`);
      await page.getByRole('button', { name: 'Set up two-factor' }).click();
      await page.getByAltText(/QR code/).waitFor();
      await shot(page, 'dashboard', '2fa-setup-dialog', vp, 'Two-factor setup with QR code', {
        fullPage: false,
      });
    }
    await ctx.close();
  }
}

// Agency user with two client workspaces → workspace switcher; US workspace in USD.
{
  const state = await apiLogin(await newContext('desktop'), 'tolu@skylinedigital.ng', DEMO);
  const ctx = await newContext('desktop', { storageState: state });
  const page = await ctx.newPage();
  track(page, 'agency');
  await page.goto(`${BASE}/app`);
  await page.waitForURL(/\/app\/w\//);
  await page.getByRole('button', { name: /plan/ }).first().click();
  await shot(
    page,
    'dashboard',
    'workspace-switcher',
    'desktop',
    'Workspace switcher (agency user, two client workspaces)',
    { fullPage: false },
  );
  await ctx.close();

  const mike = await apiLogin(await newContext('desktop'), 'mike@summitairhvac.com', DEMO);
  const c2 = await newContext('desktop', { storageState: mike });
  const p2 = await c2.newPage();
  await p2.goto(`${BASE}/app`);
  await p2.waitForURL(/\/app\/w\//);
  await shot(
    p2,
    'dashboard',
    'home-us-workspace',
    'desktop',
    'US workspace (Dallas HVAC): USD currency and Central time',
  );
  await c2.close();

  const emeka = await apiLogin(await newContext('mobile'), 'emeka@greenbasket.ng', DEMO);
  const c3 = await newContext('mobile', { storageState: emeka });
  const p3 = await c3.newPage();
  await p3.goto(`${BASE}/app`);
  await p3.waitForURL(/\/app\/w\//);
  await p3.goto(`${p3.url()}/settings/workspace`);
  await shot(
    p3,
    'dashboard',
    'viewer-readonly-settings',
    'mobile',
    'Viewer role sees settings read-only',
  );
  await c3.close();

  const reg = await newContext('desktop');
  const p4 = await reg.newPage();
  track(p4, 'register');
  await p4.goto(`${BASE}/app/register`);
  await p4.getByLabel('Your name').fill('Kola Adewale');
  await p4.getByLabel('Work email').fill(`kola.${Date.now()}@kolasgrill.example`);
  await p4.getByLabel('Password', { exact: true }).fill('kolas-grill-2026');
  await p4.getByLabel(/Business name/).fill("Kola's Grill");
  await p4.getByRole('button', { name: 'Create my account' }).click();
  await p4.waitForURL(/\/app\/w\//);
  await shot(
    p4,
    'dashboard',
    'new-signup-home',
    'desktop',
    'Fresh sign-up: unverified email banner and empty checklist',
  );
  await p4.goto(`${BASE}/app/new-workspace`);
  await shot(p4, 'dashboard', 'new-workspace', 'desktop', 'Add another business');
  await reg.close();
}

// ---------------------------------------------------------------- admin panel
const adminState = await apiLogin(
  await newContext('desktop'),
  env.SEED_ADMIN_EMAIL,
  ADMIN,
  'admin',
);
for (const vp of Object.keys(VIEWPORTS)) {
  for (const dark of vp === 'desktop' ? [false, true] : [false]) {
    const ctx = await newContext(vp, { dark, storageState: adminState });
    const page = await ctx.newPage();
    track(page, `admin ${vp}${dark ? ' dark' : ''}`);
    const suffix = dark ? `${vp}-dark` : vp;
    const pages = [
      ['', 'dashboard', 'Admin dashboard'],
      ['/users', 'users', 'Users list'],
      ['/workspaces', 'workspaces', 'Workspaces list'],
      ['/plans', 'plans', 'Plans'],
      ['/settings', 'settings-branding', 'Settings: branding with live preview'],
      ['/flags', 'flags', 'Feature flags & Coming Soon toggles'],
      ['/email-templates', 'email-templates', 'Email templates'],
      ['/jobs', 'jobs', 'Job queue monitor'],
      ['/logs', 'logs-audit', 'Logs: audit trail'],
      ['/messages', 'messages', 'Contact messages'],
      ['/system', 'system', 'System health'],
    ];
    const list = dark ? pages.slice(0, 3) : vp === 'mobile' ? pages.slice(0, 5) : pages;
    for (const [p, name, caption] of list) {
      await page.goto(`${BASE}/app/admin${p}`);
      if (name === 'dashboard')
        await page
          .locator('.recharts-surface')
          .first()
          .waitFor()
          .catch(() => {});
      await shot(page, 'admin', name, suffix, `${caption}${dark ? ' · dark mode' : ''}`);
    }
    if (vp === 'desktop' && !dark) {
      await page.goto(`${BASE}/app/admin/users`);
      await page.getByRole('row').nth(1).click();
      await page.getByRole('heading', { name: 'Recent sign-ins' }).waitFor();
      await shot(
        page,
        'admin',
        'user-detail',
        vp,
        'User detail: workspaces, sign-ins, impersonate/suspend',
        { fullPage: false },
      );
      await page.keyboard.press('Escape');
      await page.goto(`${BASE}/app/admin/workspaces`);
      await page.getByPlaceholder('Search workspaces').fill('Summit');
      await page.getByRole('row', { name: /Summit Air/ }).click();
      await page.getByRole('heading', { name: 'Members' }).waitFor();
      await shot(
        page,
        'admin',
        'workspace-detail',
        vp,
        'Workspace detail: plan change, trial, suspend',
        { fullPage: false },
      );
      await page.keyboard.press('Escape');
      await page.goto(`${BASE}/app/admin/settings`);
      for (const [tab, name, caption] of [
        ['Email', 'settings-email', 'Settings: email provider + Test Connection'],
        ['Storage', 'settings-storage', 'Settings: storage driver'],
        ['Security', 'settings-security', 'Settings: security'],
        ['Maintenance & site', 'settings-site', 'Settings: maintenance & marketing'],
      ]) {
        await page.getByRole('tab', { name: tab }).click();
        if (tab === 'Email') {
          await page.getByLabel('Provider').selectOption('resend');
          await page.getByLabel('Send test to').fill('owner@answa.test');
          await page.getByRole('button', { name: 'Send test email' }).click();
          await page
            .getByText(/Demo Mode outbox|Sent via|Test failed/)
            .first()
            .waitFor();
        }
        await shot(page, 'admin', name, vp, caption);
      }
      await page.goto(`${BASE}/app/admin/email-templates`);
      await page.getByRole('button', { name: 'Edit' }).nth(1).click();
      await page.frameLocator('iframe[title="Email preview"]').locator('body').waitFor();
      await shot(
        page,
        'admin',
        'email-template-editor',
        vp,
        'Email template editor with live preview',
        { fullPage: false },
      );
      await page.keyboard.press('Escape');
      await page.goto(`${BASE}/app/admin/jobs`);
      await page.getByRole('tab', { name: /Dead/ }).click();
      await shot(page, 'admin', 'jobs-dead', vp, 'Dead-letter jobs with Retry');
      await page.goto(`${BASE}/app/admin/logs`);
      await page.getByRole('tab', { name: 'Emails' }).click();
      await page.getByRole('row').nth(1).click();
      await page.frameLocator('dialog iframe').locator('body').waitFor();
      await shot(page, 'admin', 'logs-email-preview', vp, 'Demo Mode email outbox preview', {
        fullPage: false,
      });
      await page.keyboard.press('Escape');
      await page.getByRole('tab', { name: 'Sign-ins' }).click();
      await shot(page, 'admin', 'logs-logins', vp, 'Logs: sign-in history');
    }
    await ctx.close();
  }
}

// Impersonation (banner) — done last because it switches the admin session.
{
  const ctx = await newContext('desktop', { storageState: adminState });
  const page = await ctx.newPage();
  track(page, 'impersonation');
  await page.goto(`${BASE}/app/admin/users`);
  await page.getByPlaceholder('Search name or email').fill('femi@primerealty');
  await page.getByRole('row', { name: /Femi Johnson/ }).click();
  await page.getByRole('button', { name: 'Impersonate' }).click();
  await page.waitForURL(/\/app\/w\//);
  await shot(
    page,
    'admin',
    'impersonation-banner',
    'desktop',
    'Impersonating a customer (audit-logged, banner shown)',
    { fullPage: false },
  );
  await page.getByRole('button', { name: 'Stop impersonating' }).click();
  await page.waitForURL(/\/app\/admin/);
  await ctx.close();
}

await browser.close();

// ---------------------------------------------------------------- gallery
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
