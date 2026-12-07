/**
 * Phase 9 critical flows (npm run e2e): read an SEO audit and generate a fix; check a monitor's
 * history, pause and resume it; publish a status page and open it as a customer; add a new
 * website and see verification fail politely until the tag is in place.
 * Never contacts a real website: the seeded site is simulated and new sites use .example names.
 */
import { test, expect } from '@playwright/test';
import knexFactory from 'knex';
import { resetRateLimits } from './helpers.js';
import { dbConfig } from '../src/db/knex.js';
import { env } from '../src/config/env.js';

test.beforeAll(resetRateLimits);

async function withDb(fn) {
  const k = knexFactory(dbConfig());
  try {
    return await fn(k);
  } finally {
    await k.destroy();
  }
}

async function signIn(page, email) {
  await page.goto('/app/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(env.SEED_DEMO_PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL(/\/app\/w\/[0-9A-Z]{26}$/);
  return page.url();
}

test('an owner reads the SEO audit and gets copy-and-paste fixes', async ({ page }) => {
  await signIn(page, 'musa@greenbasket.ng');
  await page.getByRole('link', { name: 'Website Toolkit' }).first().click();
  await page.getByRole('link', { name: /^greenbasket\.ng/ }).click();
  await page.getByRole('tab', { name: 'SEO' }).click();
  await expect(page.getByText('What to fix')).toBeVisible();
  await page.getByRole('button', { name: /Broken links/ }).click();
  await expect(page.getByText('/old-promo')).toBeVisible();
  await page.getByRole('button', { name: /LocalBusiness schema/ }).click();
  const dialog = page.getByRole('dialog', { name: 'LocalBusiness schema' });
  await dialog.getByRole('button', { name: 'Write it for me' }).click();
  await expect(dialog.getByText('"@type": "LocalBusiness"')).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Copy code' })).toBeVisible();
  await page.keyboard.press('Escape');
  await page.getByRole('tab', { name: 'Security' }).click();
  await expect(page.getByText('Your action plan')).toBeVisible();
  await page.getByRole('button', { name: /security headers are missing/ }).click();
  await page.getByRole('tab', { name: 'Nginx' }).click();
  await expect(page.getByText(/add_header Content-Security-Policy/)).toBeVisible();
});

test('a monitor shows its history and can be paused and resumed', async ({ page }) => {
  const home = await signIn(page, 'musa@greenbasket.ng');
  await page.goto(`${home}/toolkit/monitors`);
  await page.getByRole('link', { name: /^Up Homepage/ }).click();
  await expect(page.getByRole('heading', { name: 'Homepage' })).toBeVisible();
  await expect(page.getByText('Response time')).toBeVisible();
  await expect(page.getByText(/Down for 42 min/)).toBeVisible();
  await page.getByRole('button', { name: 'Pause' }).click();
  await expect(page.getByRole('button', { name: 'Resume' })).toBeVisible();
  await expect(page.getByText('Paused', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Resume' }).click();
  await expect(page.getByRole('button', { name: 'Pause' })).toBeVisible();
  // Put it back the way the seed left it (resuming makes it 'pending' until the next check).
  await withDb((k) =>
    k('monitors').where({ name: 'Homepage' }).update({ state: 'up', fail_count: 0 }),
  );
});

test('a status page is published and customers can open it', async ({ page, browser }) => {
  const home = await signIn(page, 'musa@greenbasket.ng');
  const slug = `gb-e2e-${Date.now().toString(36)}`;
  const title = `Shop status ${slug}`;
  await page.goto(`${home}/toolkit/status-pages`);
  await page.getByRole('button', { name: 'New status page' }).first().click();
  const dialog = page.getByRole('dialog', { name: 'New status page' });
  await dialog.getByLabel('Title').fill(title);
  await dialog.getByLabel('Public link').fill(slug);
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText(title)).toBeVisible();

  const visitor = await (await browser.newContext()).newPage();
  await visitor.goto(`/status/${slug}`);
  await expect(visitor.getByRole('heading', { name: title })).toBeVisible();
  await expect(visitor.getByText('All systems are working normally.')).toBeVisible();
  await expect(visitor.locator('.sp-name', { hasText: 'Homepage' })).toBeVisible();
  await expect(visitor.getByText(/Resolved after \d+ min/).first()).toBeVisible();
  await visitor.close();

  await page.getByRole('button', { name: `Delete ${title}` }).click();
  await page.getByRole('button', { name: 'Delete page' }).click();
  await expect(page.getByText(title)).toHaveCount(0);
  expect((await page.request.get(`/status/${slug}`)).status()).toBe(404);
});

test('a new website must be verified before monitoring', async ({ page }) => {
  const home = await signIn(page, 'musa@greenbasket.ng');
  const domain = `e2e-${Date.now().toString(36)}.example`;
  await page.goto(`${home}/toolkit`);
  await page.getByRole('button', { name: 'Add website' }).first().click();
  await page.getByLabel('Website address').fill(domain);
  await page.getByRole('dialog').getByRole('button', { name: 'Add website' }).click();
  await expect(page.getByRole('heading', { name: domain, exact: true })).toBeVisible();
  await expect(page.getByText(`Prove you own ${domain}`)).toBeVisible();
  await expect(page.getByText(/<meta name="site-verification" content="sv-/)).toBeVisible();
  await page.getByRole('tab', { name: 'DNS record' }).click();
  await expect(page.getByText(/^site-verification=sv-/)).toBeVisible();
  await page.getByRole('button', { name: 'Verify now' }).click();
  await expect(page.getByText('Not verified yet')).toBeVisible();
  await page.getByRole('tab', { name: 'Monitors' }).click();
  await expect(page.getByText(`Prove you own ${domain}`)).toBeVisible();
  await page.getByRole('button', { name: 'Remove website' }).click();
  await page.getByRole('button', { name: 'Remove website' }).last().click();
  await page.waitForURL(/\/toolkit$/);
  await expect(page.getByText(domain)).toHaveCount(0);
});
