/**
 * D-085: WhatsApp through the platform's Gupshup partner account, end to end in the browser.
 * The admin turns on "platform setup" with test mode; a business enters its number, finishes the
 * signup window, lands on its live channel, and a simulated customer gets an AI reply. Test mode
 * stands in for Gupshup's signup window, so no real WhatsApp account is created.
 */
import { test, expect } from '@playwright/test';
import knexFactory from 'knex';
import { dbConfig } from '../src/db/knex.js';
import { resetRateLimits, waitForFreshTotpStep } from './helpers.js';
import { env } from '../src/config/env.js';
import { totp } from '../src/lib/totp.js';
import { demoTotpSecret } from '../src/db/seeds/demo.js';

test.describe.configure({ mode: 'serial' });
test.beforeAll(async () => {
  await resetRateLimits();
  // Numbers left over from an interrupted run would count against the business's channel limit.
  const k = knexFactory(dbConfig());
  try {
    const ws = await k('workspaces').where({ slug: 'adaeze-couture' }).first('id');
    if (ws)
      await k('channels')
        .where({ workspace_id: ws.id, provider: 'gupshup_partner' })
        .whereNot('status', 'disconnected')
        .update({ status: 'disconnected', credentials_enc: null, webhook_secret: null });
  } finally {
    await k.destroy();
  }
});

async function adminSignIn(page) {
  await page.goto('/app/login');
  await page.getByLabel('Email').fill(env.SEED_ADMIN_EMAIL);
  await page.getByLabel('Password').fill(env.SEED_ADMIN_PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByLabel('Authentication code').waitFor();
  await waitForFreshTotpStep(env.SEED_ADMIN_EMAIL);
  await page
    .getByLabel('Authentication code')
    .fill(totp(demoTotpSecret('admin', env.SEED_ADMIN_PASSWORD)));
  await page.getByRole('button', { name: /Verify/ }).click();
  await expect(page).toHaveURL(/\/app\/admin/);
}

async function setPartnerMode(page, mode, testMode) {
  await page.goto('/app/admin/messaging');
  await page.getByRole('tab', { name: 'Gupshup partner' }).click();
  await page.getByLabel('Mode', { exact: true }).selectOption(mode);
  const sw = page.getByRole('switch', { name: 'Test mode' });
  if ((await sw.getAttribute('aria-checked')) !== String(testMode)) await sw.click();
  await page.getByRole('button', { name: 'Save', exact: true }).first().click();
  await expect(page.getByText('Settings saved').first()).toBeVisible();
}

test('admin turns on "enter your number" WhatsApp (test mode)', async ({ page }) => {
  await adminSignIn(page);
  await setPartnerMode(page, 'both', true);
  // The setting sticks.
  await page.reload();
  await page.getByRole('tab', { name: 'Gupshup partner' }).click();
  await expect(page.getByLabel('Mode', { exact: true })).toHaveValue('both');
  await expect(page.getByRole('switch', { name: 'Test mode' })).toHaveAttribute(
    'aria-checked',
    'true',
  );
});

test('a business enters its number, finishes signup and its assistant answers', async ({
  page,
  context,
}) => {
  await page.goto('/app/login');
  await page.getByLabel('Email').fill('adaeze@adaezecouture.ng');
  await page.getByLabel('Password').fill(env.SEED_DEMO_PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL(/\/app\/w\/[0-9A-Z]{26}$/);
  const home = page.url();

  await page.goto(`${home}/channels`);
  await page.getByRole('button', { name: 'Add a channel' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add a channel' });
  await dialog.getByRole('button', { name: /^WhatsApp/ }).click();
  const option = page.getByRole('button', { name: /Enter your number/ });
  await expect(option).toContainText('Recommended');
  await option.click();

  // A fresh number each run (the same number can't be connected twice).
  const local = `0809${String(Date.now()).slice(-7)}`;
  const intl = `+234${local.slice(1)}`;
  await page.getByLabel('WhatsApp number').fill(local);
  await expect(page.getByLabel('Business name')).not.toHaveValue('');
  const popupPromise = context.waitForEvent('page');
  await page.getByRole('button', { name: 'Continue' }).click();

  // The signup window (test mode: our stand-in for WhatsApp's signup).
  const popup = await popupPromise;
  await popup.waitForURL(/\/channels\/whatsapp-signup\/[0-9A-Z]{26}$/);
  await expect(popup.getByText(intl)).toBeVisible();
  await expect(page.getByText('Finish the WhatsApp signup in the new window')).toBeVisible();
  await popup.getByLabel('Verification code').fill('123456');
  await popup.getByRole('button', { name: 'Verify and finish' }).click();
  await expect(popup.getByText('Signup finished')).toBeVisible();

  // The dialog notices within a few seconds and opens the live channel.
  await page.waitForURL(/\/channels\/m\/[0-9A-Z]{26}$/, { timeout: 20_000 });
  await expect(page.getByRole('heading', { level: 1 })).toContainText('WhatsApp ·');
  await expect(page.getByText('Connected', { exact: true })).toBeVisible();
  await expect(page.getByText(intl).first()).toBeVisible();
  await expect(page.getByText('WhatsApp messages this month')).toBeVisible();

  // A customer messages the new number and the assistant answers.
  await page.getByRole('tab', { name: 'Simulator' }).click();
  const stamp = Date.now().toString(36);
  // A new customer each run: a known number keeps the contact's first name.
  await page.getByLabel('Customer number').fill(`+234803${String(Date.now()).slice(-7)}`);
  await page.getByLabel('Customer name').fill(`Ifeoma ${stamp}`);
  await page.getByLabel('Message').fill('Do you make custom aso-ebi for weddings?');
  await page.getByRole('button', { name: 'Send as customer' }).click();
  await expect(page.getByText('Message sent as the customer')).toBeVisible();
  await page.getByRole('link', { name: 'Open inbox' }).click();
  await page
    .getByRole('region', { name: 'Conversations' })
    .getByRole('link', { name: new RegExp(`Ifeoma ${stamp}`) })
    .click();
  const log = page.getByRole('log', { name: 'Messages' });
  await expect(log.getByText('AI assistant').first()).toBeVisible({ timeout: 20_000 });

  // Clean up: disconnect the test number.
  await page.goto(page.url().replace(/\/inbox.*$/, '/channels'));
  await page.getByText(intl).first().click();
  await page.getByRole('button', { name: /Disconnect/ }).click();
  await page
    .getByRole('dialog')
    .getByRole('button', { name: /Disconnect/ })
    .click();
  await page.waitForURL(/\/channels$/);
});

test('admin turns the platform setup back off', async ({ page }) => {
  await adminSignIn(page);
  await setPartnerMode(page, 'own', false);
});
