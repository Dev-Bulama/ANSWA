/**
 * Phase 3 critical flows (npm run e2e): onboarding wizard, the widget on a
 * website, live customisation and the homepage demo.
 */
import { test, expect } from '@playwright/test';
import knexFactory from 'knex';
import { resetRateLimits } from './helpers.js';
import { dbConfig } from '../src/db/knex.js';
import { env } from '../src/config/env.js';

test.beforeAll(resetRateLimits);

async function bisiBot() {
  const k = knexFactory(dbConfig());
  try {
    const ws = await k('workspaces').where({ slug: 'iya-bisis-kitchen' }).first('id');
    return await k('bots').where({ workspace_id: ws.id }).orderBy('id').first('public_id', 'slug');
  } finally {
    await k.destroy();
  }
}

test('new business: sign up → 5-step setup wizard → assistant ready to install', async ({
  page,
}) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/app/register');
  await page.getByLabel('Your name').fill('Yemi Grills');
  await page.getByLabel('Work email').fill(`yemi.${Date.now()}@yemigrills.example`);
  await page.getByLabel('Password', { exact: true }).fill('yemi-grills-2026!');
  await page.getByLabel(/Business name/).fill('Yemi Grills');
  await page.getByRole('button', { name: 'Create my account' }).click();
  await expect(page).toHaveURL(/\/onboarding$/);

  await expect(page.getByRole('heading', { name: 'Tell us about your business' })).toBeVisible();
  await page.getByLabel('What kind of business is it?').selectOption('restaurant');
  await page.getByLabel(/What do you do/).fill('Suya, asun and grilled fish in Ikeja.');
  await page.getByRole('button', { name: 'Continue' }).click();

  await expect(page.getByRole('heading', { name: /read your website/ })).toBeVisible();
  await page.getByRole('button', { name: 'I don’t have a website' }).click();

  await expect(page.getByRole('heading', { name: 'Make it yours' })).toBeVisible();
  await page.getByRole('button', { name: 'Use #ea580c' }).click();
  await page.getByLabel('Greeting').fill('Welcome to Yemi Grills! 🔥 What can I get you?');
  await page.getByRole('button', { name: 'See it on your site' }).click();

  await expect(page.getByRole('heading', { name: /assistant on your website/ })).toBeVisible();
  const frame = page.frameLocator('iframe[title="Your website with the assistant"]');
  await expect(frame.getByText('Welcome to Yemi Grills! 🔥 What can I get you?')).toBeVisible({
    timeout: 15_000,
  });
  await page.getByRole('button', { name: 'Looks good, put it live' }).click();

  await expect(page.getByRole('heading', { name: 'Put it live' })).toBeVisible();
  await expect(page.getByText(/data-bot="[0-9A-Z]{26}"/)).toBeVisible();
  await page.getByRole('button', { name: 'Finish setup' }).click();
  await expect(page.getByRole('heading', { name: /Yemi/ })).toBeVisible();
  await expect(page.getByText('Finish setting up your AI assistant')).toHaveCount(0);

  await page.getByRole('link', { name: 'Channels' }).first().click();
  await expect(page.getByText('Not on your website yet')).toBeVisible();
  expect(errors).toEqual([]);
});

test('visitor chats with the widget on a website, then asks for a person', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const bot = await bisiBot();
  await page.goto(`/demo-site?bot=${bot.public_id}`);
  await page.getByRole('button', { name: 'Open chat' }).click();
  const panel = page.getByRole('dialog', { name: 'Iya Bisi Assistant' });
  await expect(panel.getByText(/Wetin you go like chop today/)).toBeVisible();
  await panel.getByRole('button', { name: 'Do you deliver to my area?' }).click();
  await expect(panel.locator('.m.bot').nth(1)).toBeVisible({ timeout: 15_000 });

  await panel
    .getByRole('textbox', { name: 'Type your message…' })
    .fill('How much is jollof rice and chicken?');
  await panel.getByRole('textbox', { name: 'Type your message…' }).press('Enter');
  await expect(panel.locator('.m.bot').nth(2)).toContainText('₦', { timeout: 15_000 });
  // Citation markers are stripped for visitors.
  await expect(panel.locator('.m.bot').nth(2)).not.toContainText(/\[\d\]/);

  // The conversation survives a reload (and the chat reopens where it was).
  await page.reload();
  await expect(
    page.getByRole('dialog').getByText('How much is jollof rice and chicken?'),
  ).toBeVisible();

  await page.getByRole('button', { name: 'More options' }).click();
  await page.getByRole('menuitem', { name: 'Talk to a person' }).click();
  await expect(page.getByRole('dialog').getByText('A team member will reply here')).toBeVisible();
  expect(errors).toEqual([]);
});

test('owner customises the widget with a live preview and saves it', async ({ page, request }) => {
  const bot = await bisiBot();
  await page.goto('/app/login');
  await page.getByLabel('Email').fill('bisi@iyabisiskitchen.ng');
  await page.getByLabel('Password').fill(env.SEED_DEMO_PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL(/\/app\/w\/[0-9A-Z]{26}$/);
  await page.goto(`${page.url()}/channels/web/${bot.public_id}`);

  const frame = page.frameLocator('iframe[title="Widget preview"]');
  await expect(frame.getByRole('dialog')).toBeVisible({ timeout: 15_000 });
  await page.getByRole('textbox', { name: 'Subtitle' }).fill('Fresh food, fast answers');
  await expect(frame.getByText('Fresh food, fast answers')).toBeVisible();
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Saved. Your website chat is updated.')).toBeVisible();
  const cfg = await (await request.get(`/api/widget/${bot.public_id}/config`)).json();
  expect(cfg.config.subtitle).toBe('Fresh food, fast answers');

  await page.getByRole('tab', { name: 'Install' }).click();
  await expect(
    page.getByRole('heading', { name: '1. Add this code to your website' }),
  ).toBeVisible();
  await page.getByRole('tab', { name: 'WordPress' }).click();
  await expect(page.getByRole('link', { name: 'Download WordPress plugin' })).toBeVisible();
  // Restore the seeded subtitle.
  await page.getByRole('tab', { name: 'Appearance' }).click();
  await page.getByRole('textbox', { name: 'Subtitle' }).fill('Replies instantly, 7am–10pm');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Saved. Your website chat is updated.').first()).toBeVisible();
});

test('homepage live demo opens a real assistant; hosted chat page works', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Start the demo chat' }).click();
  const panel = page.getByRole('dialog', { name: 'Iya Bisi Assistant' });
  await expect(panel).toBeVisible();
  await panel.getByRole('textbox', { name: 'Type your message…' }).fill('Are you open on Sunday?');
  await panel.getByRole('button', { name: 'Send' }).click();
  await expect(panel.locator('.m.bot').nth(1)).toBeVisible({ timeout: 15_000 });

  const bot = await bisiBot();
  await page.goto(`/c/${bot.slug}`);
  await expect(page.getByRole('dialog', { name: 'Iya Bisi Assistant' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Close chat' })).toHaveCount(0);
});
