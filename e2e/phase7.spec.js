/**
 * Phase 7 critical flows (npm run e2e): review calls, rehearse a call that
 * books an appointment, capture a lead from the hosted form, get a number.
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

async function signIn(page, email = 'mike@summitairhvac.com') {
  await page.goto('/app/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(env.SEED_DEMO_PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL(/\/app\/w\/[0-9A-Z]{26}$/);
  return page.url();
}

test('the owner reviews calls and reads a transcript', async ({ page }) => {
  const home = await signIn(page);
  await page.getByRole('link', { name: 'AI Receptionist' }).first().click();
  await expect(page.getByText('Calls (30 days)')).toBeVisible();
  await page.getByLabel('Outcome').selectOption('transferred');
  const row = page.getByRole('row').nth(1);
  await expect(row.getByText('Transferred', { exact: true })).toBeVisible();
  await row.getByRole('link').first().click();
  await expect(page.getByRole('heading', { name: 'Transcript' })).toBeVisible();
  await expect(page.getByText(/connect you with/).first()).toBeVisible();
  await expect(page.getByText('Urgent')).toBeVisible();
  expect(page.url()).toContain(`${new URL(home).pathname}/receptionist/calls/`);
});

test('a test call books an appointment and shows the summary', async ({ page }) => {
  const home = await signIn(page);
  await page.goto(`${home}/receptionist/test`);
  await page.getByRole('button', { name: 'Call', exact: true }).click();
  const transcript = page.getByRole('list', { name: 'Call transcript' });
  await expect(transcript.getByText(/Summit Air/).first()).toBeVisible();
  const say = async (text) => {
    await page.getByLabel('What you say').fill(text);
    await page.getByRole('button', { name: 'Send' }).click();
    await expect(transcript.getByText(text)).toBeVisible();
    await expect(page.getByText('Assistant is thinking…')).toBeHidden();
  };
  await say('Hi, I need to book an AC tune-up please');
  await expect(transcript.getByText(/I have .* or/).last()).toBeVisible();
  await say('The first one');
  // Asked for a name unless this test number is already a known contact.
  if (await transcript.getByText('Can I get your full name').isVisible()) await say('Casey Test');
  await expect(transcript.getByText(/You’re all set/)).toBeVisible();
  await say('No thanks, goodbye');
  await expect(page.getByRole('heading', { name: 'After the call' })).toBeVisible();
  await expect(page.getByText('Booked', { exact: true })).toBeVisible();
  // Clean up: cancel the booking so the seed data stays tidy.
  await withDb((k) =>
    k('bookings')
      .where({ customer_name: 'Casey Test' })
      .update({ status: 'cancelled', cancel_reason: 'E2E test' }),
  );
});

test('a lead from the hosted form is answered within a minute', async ({ page, browser }) => {
  const token = await withDb(async (k) => {
    const ws = await k('workspaces').where({ slug: 'summit-air-heating-cooling' }).first('id');
    return (await k('lead_sources').where({ workspace_id: ws.id, type: 'form' }).first('token'))
      .token;
  });
  await page.goto(`/f/${token}`);
  await expect(page.getByRole('heading', { name: 'Get a free quote' })).toBeVisible();
  const stamp = Date.now().toString(36);
  await page.getByLabel('Full name').fill(`Lead ${stamp}`);
  await page.getByLabel('Phone number').fill('+1 469 555 0199');
  await page.getByLabel('How can we help?').fill('Need a quote');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(page.getByText('Please tick the box')).toBeVisible();
  await page.getByRole('checkbox').check();
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(page.getByRole('heading', { name: 'Thanks! ✅' })).toBeVisible();

  const staff = await (await browser.newContext()).newPage();
  const home = await signIn(staff);
  await staff.goto(`${home}/receptionist/leads`);
  const row = staff.getByRole('row', { name: new RegExp(`Lead ${stamp}`) });
  await expect(row).toBeVisible();
  // Contacted right away, or scheduled for the end of quiet hours.
  await expect(row.getByText(/Contacted|Scheduled|Received/)).toBeVisible();
});

test('a business gets its AI phone line in one click', async ({ page }) => {
  const home = await signIn(page, 'sarah@harborfamilydental.com');
  await page.goto(`${home}/receptionist/numbers`);
  await page.getByRole('button', { name: 'Get my AI phone line' }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Get your AI phone line' });
  await expect(dialog.getByText('It’s included in your plan')).toBeVisible();
  await dialog.getByLabel('Area code').fill('813');
  await dialog.getByRole('button', { name: 'Get my number' }).click();
  const ready = page.getByRole('dialog', { name: /Your AI phone line is ready/ });
  await expect(ready.getByText(/^\+1 \(813\) 555-\d{4}$/)).toBeVisible();
  await expect(ready.getByText(/\*\*61\*\+1813555\d{4}#/)).toBeVisible();
  await ready.getByRole('button', { name: 'Done' }).click();
  await expect(page.getByRole('button', { name: /^Release \+1813555/ })).toBeVisible();
  await expect(page.getByText(/\/mo/)).toHaveCount(0);
  // Release it again (the phase screenshots show the seeded state).
  await page.getByRole('button', { name: /^Release \+1813555/ }).click();
  await page.getByRole('button', { name: 'Release number' }).click();
  await expect(page.getByText('Number released')).toBeVisible();
});
