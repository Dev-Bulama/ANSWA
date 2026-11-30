/**
 * Phase 8 critical flows (npm run e2e): send an SMS broadcast through the wizard
 * and see it delivered, tracked and clicked; a customer leaves private feedback
 * and still sees the public review link; create an on-brand image; publish a
 * link-in-bio page.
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

test('an SMS broadcast goes out only to opted-in customers and is tracked', async ({ page }) => {
  const home = await signIn(page, 'musa@greenbasket.ng');
  const name = `E2E flash sale ${Date.now()}`;
  await page.getByRole('link', { name: 'Campaigns' }).first().click();
  await page.getByRole('link', { name: 'New campaign' }).first().click();
  await page.getByLabel('Campaign name').fill(name);
  await page.getByLabel('Seen in the last (days)').fill('7');
  await page.getByRole('button', { name: 'Continue' }).click();
  await page
    .getByLabel('Message')
    .fill(
      'Hi {{first_name|there}}, 25% off fruit at {{business}} today: https://greenbasket.example/e2e',
    );
  await expect(page.getByText(/Hi Ada, 25% off fruit at GreenBasket/)).toBeVisible();
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByLabel('Messages per minute').fill('600');
  // The test may run at night in Lagos; quiet hours would (correctly) hold the messages.
  await page.getByRole('switch', { name: 'Respect quiet hours' }).click();
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('heading', { name: 'Estimated cost' })).toBeVisible();
  const send = page.getByRole('button', { name: /^Send to \d+ people$/ });
  await expect(send).toBeEnabled();
  await send.click();
  await page.waitForURL(/\/campaigns\/[0-9A-Z]{26}$/);
  await expect(page.getByRole('heading', { name: new RegExp(name) })).toBeVisible();
  // The queue sends the batch; delivery receipts arrive from the demo provider.
  await expect(async () => {
    await page.reload();
    await expect(page.getByRole('row').nth(1)).toBeVisible();
    await expect(page.getByText(/Delivered|Read/).first()).toBeVisible();
  }).toPass({ timeout: 45_000 });
  // Every recipient had SMS marketing consent; a click on the tracked link is recorded.
  const { token, url } = await withDb(async (k) => {
    const c = await k('campaigns').where({ name }).first('id');
    let recips = [];
    for (let i = 0; i < 60; i++) {
      recips = await k('campaign_recipients').where({ campaign_id: c.id });
      if (!recips.some((x) => ['queued', 'deferred'].includes(x.status))) break;
      await new Promise((res) => setTimeout(res, 1000));
    }
    // Ineligible people are skipped at send time with a reason; everyone messaged had consent.
    for (const r of recips.filter((x) => x.status === 'skipped'))
      expect(r.skip_reason).toBeTruthy();
    for (const r of recips.filter((x) => x.sent_at)) {
      const consent = await k('consents')
        .where({ contact_id: r.contact_id, channel: 'sms', purpose: 'marketing' })
        .orderBy('id', 'desc')
        .first('status');
      expect(consent?.status, `contact ${r.contact_id} status ${r.status}`).toBe('granted');
    }
    const link = await k('campaign_links').where({ campaign_id: c.id }).first('url');
    return { token: recips.find((x) => x.sent_at).token, url: link.url };
  });
  const res = await page.request.get(`/r/${token}/0`, { maxRedirects: 0 });
  expect(res.status()).toBe(302);
  expect(res.headers().location).toBe(url);
  await page.reload();
  await expect(page.getByText('Clicked').first()).toBeVisible();
  expect(page.url()).toContain(new URL(home).pathname);
});

test('a customer sends private feedback and still sees the public review link', async ({
  page,
}) => {
  const token = await withDb(async (k) => {
    const ws = await k('workspaces').where({ slug: 'harbor-family-dental' }).first('id');
    const r = await k('review_requests')
      .where({ workspace_id: ws.id })
      .whereNotNull('sent_at')
      .whereNotIn('id', k('reviews').whereNotNull('request_id').select('request_id'))
      .first('token');
    return r.token;
  });
  const note = `The waiting room was very cold (${Date.now()}).`;
  await page.goto(`/review/${token}`);
  await expect(page.getByRole('link', { name: 'Review us on Google' })).toBeVisible();
  await page.locator('label[for="r2"]').click();
  await page.getByLabel(/Anything to tell us/).fill(note);
  await page.getByRole('button', { name: 'Send feedback' }).click();
  await expect(page.getByText(/Thank you/).first()).toBeVisible();
  // No gating: the public links stay on the page after a low rating.
  await expect(page.getByRole('link', { name: 'Review us on Google' })).toBeVisible();

  await signIn(page, 'sarah@harborfamilydental.com');
  await page.getByRole('link', { name: 'Reviews' }).first().click();
  await page.getByLabel('Filter by site').selectOption('private');
  await expect(page.getByText(note)).toBeVisible();
});

test('the owner drafts an AI reply to a review', async ({ page }) => {
  await signIn(page, 'mike@summitairhvac.com');
  await page.getByRole('link', { name: 'Reviews' }).first().click();
  const draft = page.getByRole('button', { name: 'Draft with AI' }).first();
  await draft.click();
  await expect(page.getByRole('button', { name: 'Copy reply' }).first()).toBeVisible();
});

test('the owner creates an on-brand image with a headline', async ({ page }) => {
  await signIn(page, 'adaeze@adaezecouture.ng');
  await page.getByRole('link', { name: 'Content Studio' }).first().click();
  await page.getByLabel('What should it show?').fill('Indigo adire scarf on a wooden hanger');
  await page.getByRole('button', { name: 'Story 9:16' }).click();
  await page.getByText('Add text to the image').click();
  await page.getByLabel('Headline').fill('New scarves');
  await page.getByLabel('How many').selectOption('1');
  await page.getByRole('button', { name: 'Create images' }).click();
  const img = page.locator('figure img').first();
  await expect(img).toBeVisible();
  const box = await img.boundingBox();
  expect(box.height / box.width).toBeGreaterThan(1.6);
  // Prohibited prompts are refused and logged.
  await page.getByLabel('What should it show?').fill('a fake passport with my photo');
  await page.getByRole('button', { name: 'Create images' }).click();
  await expect(page.getByText('We can’t create that')).toBeVisible();
});

test('the owner publishes a link-in-bio page', async ({ page }) => {
  await signIn(page, 'bisi@iyabisiskitchen.ng');
  await page.getByRole('link', { name: 'Content Studio' }).first().click();
  await page.getByRole('link', { name: 'Link in bio' }).click();
  const label = `Jollof Friday ${Date.now() % 100000}`;
  await page.getByRole('button', { name: 'Add link' }).click();
  await page
    .getByLabel(/Link \d+ label/)
    .last()
    .fill(label);
  await page
    .getByLabel(/Link \d+ URL/)
    .last()
    .fill('https://iyabisi.example/jollof');
  await page.getByRole('button', { name: /Save changes|Publish page/ }).click();
  await expect(page.getByText('Page saved')).toBeVisible();
  await page.goto('/l/iya-bisis-kitchen');
  await expect(page.getByRole('link', { name: label })).toBeVisible();
});
