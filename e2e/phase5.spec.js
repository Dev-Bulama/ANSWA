/**
 * Phase 5 critical flows (npm run e2e): connect a demo WhatsApp number, a
 * simulated customer gets an AI reply with receipts in the inbox, a closed
 * 24-hour window is reopened with a template, and templates go through review.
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

async function signIn(page, email = 'bisi@iyabisiskitchen.ng') {
  await page.goto('/app/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(env.SEED_DEMO_PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL(/\/app\/w\/[0-9A-Z]{26}$/);
  return page.url();
}

test('connect a demo WhatsApp number and watch the assistant answer a customer', async ({
  page,
}) => {
  const home = await signIn(page, 'adaeze@adaezecouture.ng');
  await page.goto(`${home}/channels`);
  await page.getByRole('button', { name: 'Add a channel' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add a channel' });
  await dialog.getByRole('button', { name: /^WhatsApp/ }).click();
  await page.getByRole('button', { name: /Use a demo number/ }).click();
  await page.waitForURL(/\/channels\/m\/[0-9A-Z]{26}$/);
  await expect(page.getByRole('heading', { level: 1 })).toContainText('WhatsApp');
  await expect(page.getByText('Connected', { exact: true })).toBeVisible();

  await page.getByRole('tab', { name: 'Simulator' }).click();
  const stamp = Date.now().toString(36);
  await page.getByLabel('Customer number').fill('+2348035550123');
  await page.getByLabel('Customer name').fill(`Nkechi ${stamp}`);
  await page.getByLabel('Message').fill('Do you make custom aso-ebi for weddings?');
  await page.getByRole('button', { name: 'Send as customer' }).click();
  await expect(page.getByText('Message sent as the customer')).toBeVisible();

  await page.getByRole('link', { name: 'Open inbox' }).click();
  // Toasts mention the same name: click the conversation in the list, not a toast.
  await page
    .locator('[data-conversation]', { hasText: `Nkechi ${stamp}` })
    .first()
    .click();
  const log = page.getByRole('log', { name: 'Messages' });
  await expect(log.getByText('Do you make custom aso-ebi for weddings?')).toBeVisible();
  await expect(log.getByText('AI assistant').first()).toBeVisible({ timeout: 20_000 });
  await expect(log.getByLabel(/^(Delivered|Read)$/).first()).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText(/Free-form replies allowed for \d+ h/)).toBeVisible();
});

test('a closed WhatsApp window is reopened with an approved template', async ({ page }) => {
  const conv = await withDb(async (k) => {
    const ws = await k('workspaces').where({ slug: 'iya-bisis-kitchen' }).first('id');
    const ch = await k('channels').where({ workspace_id: ws.id, type: 'whatsapp' }).first('id');
    const c = await k('conversations')
      .where({ channel_id: ch.id })
      .whereNot({ status: 'closed' })
      .whereExists(
        k('contact_channels')
          .whereRaw('contact_channels.contact_id = conversations.contact_id')
          .whereNull('opted_out_at'),
      )
      .orderBy('id')
      .first('id', 'public_id');
    await k('conversations')
      .where({ id: c.id })
      .update({ window_expires_at: new Date(Date.now() - 3600_000) });
    return c;
  });
  const home = await signIn(page);
  await page.goto(`${home}/inbox/${conv.public_id}`);
  await expect(page.getByText('The 24-hour window has closed.')).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Reply' })).toBeDisabled();
  await page.getByRole('button', { name: 'Template' }).click();
  const dialog = page.getByRole('dialog', { name: 'Send a WhatsApp template' });
  await dialog.getByRole('button', { name: /order_ready/ }).click();
  await dialog.getByLabel('Variable {{1}}').fill('Ada');
  await dialog.getByLabel('Variable {{2}}').fill('#2077');
  await expect(dialog.getByText('Hi Ada, your order #2077 is ready.')).toBeVisible();
  await dialog.getByRole('button', { name: 'Send template' }).click();
  const log = page.getByRole('log', { name: 'Messages' });
  await expect(log.getByText('Template · order_ready')).toBeVisible();
  await expect(log.getByText(/your order #2077 is ready/)).toBeVisible();
});

test('a new template is submitted and approved by the demo review', async ({ page }) => {
  const home = await signIn(page);
  await page.goto(`${home}/channels`);
  await page.getByRole('link', { name: /^WhatsApp/ }).click();
  await page.getByRole('tab', { name: /Templates/ }).click();
  await page.getByRole('button', { name: 'New template' }).click();
  const dialog = page.getByRole('dialog', { name: 'New WhatsApp template' });
  const name = `pickup_${Date.now().toString(36)}`;
  await dialog.getByLabel('Name').fill(name);
  await expect(dialog.getByText('Hi Ada, your order #1042 is ready for pickup.')).toBeVisible();
  await dialog.getByRole('button', { name: 'Submit for review' }).click();
  const card = page
    .locator('div', { has: page.getByText(name, { exact: true }) })
    .filter({ hasText: /In review|Approved/ })
    .last();
  await expect(card.getByText('Approved')).toBeVisible({ timeout: 30_000 });
});

test('a bad Telegram token is caught before anything is saved', async ({ page }) => {
  const home = await signIn(page);
  await page.goto(`${home}/channels`);
  await page.getByRole('button', { name: 'Add a channel' }).click();
  await page
    .getByRole('dialog', { name: 'Add a channel' })
    .getByRole('button', { name: /^Telegram/ })
    .click();
  await page.getByRole('button', { name: /^Telegram bot/ }).click();
  await page.getByLabel('Bot token').fill('not-a-token');
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(page.getByText('That doesn’t look like a BotFather token')).toBeVisible();
});
