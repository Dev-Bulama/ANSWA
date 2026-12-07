/**
 * Phase 9B critical flows (npm run e2e): approve an AI email reply; write and send a new email; deliver a
 * pretend email from the wizard's test step and find it in the inbox; personal mailboxes stay private.
 * Seeded domains are simulated and use the mock provider: nothing is really sent.
 */
import { test, expect } from '@playwright/test';
import { resetRateLimits } from './helpers.js';
import { env } from '../src/config/env.js';

test.beforeAll(resetRateLimits);

async function signIn(page, email) {
  await page.goto('/app/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(env.SEED_DEMO_PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL(/\/app\/w\/[0-9A-Z]{26}$/);
  return page.url();
}

const list = (page) => page.getByRole('region', { name: 'Email list' });
const reader = (page) => page.getByRole('region', { name: 'Email' });

test('an owner approves an AI reply waiting for approval', async ({ page }) => {
  const home = await signIn(page, 'bisi@iyabisiskitchen.ng');
  await page.goto(`${home}/email`);
  await page
    .getByRole('navigation', { name: 'Mail folders' })
    .getByRole('button', { name: /Needs approval/ })
    .click();
  await list(page).getByText('Price of a party tray of jollof').click();
  await expect(reader(page).getByText('Waiting for approval')).toBeVisible();
  await reader(page).getByRole('button', { name: 'Approve and send' }).click();
  await expect(reader(page).getByText('Waiting for approval')).toHaveCount(0);
  await expect(list(page).getByText('Price of a party tray of jollof')).toHaveCount(0);
});

test('an owner writes and sends a new email', async ({ page }) => {
  const home = await signIn(page, 'bisi@iyabisiskitchen.ng');
  await page.goto(`${home}/email`);
  await page.getByRole('button', { name: 'Compose' }).click();
  const dlg = page.getByRole('dialog', { name: 'New email' });
  await dlg.getByLabel('To').fill('chef.friend@example.com');
  await dlg.getByLabel('Subject').fill('Jollof cook-off on Saturday');
  await dlg
    .getByPlaceholder('Write your message…')
    .fill('Are you joining the cook-off this Saturday?');
  await dlg.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(dlg).toHaveCount(0);
  await expect(
    reader(page).getByRole('heading', { name: 'Jollof cook-off on Saturday' }),
  ).toBeVisible();
  await page
    .getByRole('navigation', { name: 'Mail folders' })
    .getByRole('button', { name: /^Sent/ })
    .click();
  await expect(list(page).getByText('Jollof cook-off on Saturday')).toBeVisible();
});

test('a pretend email from the test step lands in the inbox', async ({ page }) => {
  const home = await signIn(page, 'mike@summitairhvac.com');
  await page.goto(`${home}/email/domains`);
  await page.getByRole('link', { name: /summitairhvac\.com/ }).click();
  await page
    .getByRole('list', { name: 'Setup steps' })
    .getByRole('button', { name: /Test/ })
    .click();
  await page.getByLabel('Subject').fill('Furnace tune-up before winter');
  await page.getByRole('button', { name: 'Deliver it' }).click();
  await expect(page.getByText('Email delivered to your inbox')).toBeVisible();
  await page.goto(`${home}/email`);
  await expect(list(page).getByText('Furnace tune-up before winter')).toBeVisible();
});

test('personal mailboxes stay private to their owner', async ({ page }) => {
  const home = await signIn(page, 'tunde@iyabisiskitchen.ng');
  await page.goto(`${home}/email`);
  await expect(list(page).getByText('Order #1042 arrived cold').first()).toBeVisible();
  await page
    .getByRole('searchbox', { name: 'Search email' })
    .or(page.getByLabel('Search email'))
    .first()
    .fill('Food Festival');
  await page.keyboard.press('Enter');
  await expect(list(page).getByText('Vendor application: Lagos Food Festival')).toHaveCount(0);
});
