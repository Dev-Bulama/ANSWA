/**
 * Phase 6 critical flows (npm run e2e): buy from the hosted shop and pay,
 * the team moves the order on; book from the booking page and cancel; sell in
 * the chat widget with product cards; add a product and a service in the dashboard.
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

test('a customer buys from the shop, pays, and the team prepares the order', async ({
  page,
  browser,
}) => {
  await page.goto('/s/iya-bisis-kitchen');
  const card = page.locator('article', { hasText: 'Smoky Party Jollof Rice' });
  await card.getByRole('button', { name: 'Add' }).click();
  await expect(page.getByText('1 item')).toBeVisible();
  await page.getByRole('link', { name: 'Checkout' }).click();
  await expect(page.getByRole('heading', { name: 'Checkout' })).toBeVisible();
  await expect(page.getByText('Smoky Party Jollof Rice')).toBeVisible();
  await page.getByLabel('Pickup').check();
  const stamp = Date.now().toString(36);
  await page.getByLabel('Full name').fill(`Shopper ${stamp}`);
  await page.getByLabel('Phone number').fill('08035550199');
  await page.getByRole('button', { name: /^Pay / }).click();
  await expect(page.getByText('Demo payment: no real money')).toBeVisible();
  await page.getByRole('button', { name: /^Pay / }).click();
  await expect(page.getByText('Payment received. Thank you!')).toBeVisible();
  const number = (await page.getByRole('heading', { level: 1 }).textContent()).match(/#(\d+)/)[1];

  const staff = await (await browser.newContext()).newPage();
  const home = await signIn(staff);
  await staff.goto(`${home}/orders`);
  await staff.getByRole('link', { name: `#${number}` }).click();
  await expect(staff.getByText(`Shopper ${stamp}`)).toBeVisible();
  await staff.getByRole('button', { name: 'Start preparing' }).click();
  await expect(staff.getByText('Being prepared').first()).toBeVisible();
});

test('a client books from the booking page, then cancels with their link', async ({ page }) => {
  await page.goto('/book/harbor-family-dental');
  await page.getByRole('button', { name: /Cleaning & check-up/ }).click();
  // Pick a day a few days out (cancellations close 24 hours before).
  await page.locator('#days button:not([disabled])').nth(3).click();
  await page.locator('#slots button').first().click();
  await page.getByLabel('Full name').fill('Taylor Brooks');
  await page.getByLabel('Phone number').fill('+1 555 010 0199');
  await page.getByLabel(/^Email/).fill('taylor@mail.example');
  await page.getByRole('button', { name: 'Confirm booking' }).click();
  await page.waitForURL(/\/b\/[\w-]+$/);
  await expect(page.getByText('Confirmed', { exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Add to calendar' })).toBeVisible();
  page.once('dialog', (d) => d.accept());
  await page.getByRole('button', { name: 'Cancel booking' }).click();
  await expect(page.getByText('Cancelled', { exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Book again' })).toBeVisible();
});

test('the chat widget shows product cards and builds a cart', async ({ page }) => {
  const key = await withDb(async (k) => {
    const ws = await k('workspaces').where({ slug: 'iya-bisis-kitchen' }).first('id');
    return (await k('bots').where({ workspace_id: ws.id }).orderBy('id').first('public_id'))
      .public_id;
  });
  await page.goto(`/demo-site?bot=${key}`);
  await page.getByRole('button', { name: 'Open chat' }).click();
  const chat = page.getByRole('dialog', { name: 'Iya Bisi Assistant' });
  const box = chat.getByRole('textbox', { name: 'Type your message…' });
  await box.fill('How much is the jollof rice?');
  await box.press('Enter');
  const item = chat.getByRole('listitem').filter({ hasText: 'Smoky Party Jollof Rice' });
  await expect(item).toBeVisible({ timeout: 20_000 });
  await expect(item).toContainText('₦2,500');
  await item.getByRole('button', { name: 'Add to cart' }).click();
  await expect(chat.getByText(/Added Smoky Party Jollof Rice to your cart/)).toBeVisible({
    timeout: 15_000,
  });
  await chat.getByRole('button', { name: 'Checkout', exact: true }).click();
  await expect(chat.getByRole('link', { name: 'Checkout & pay' })).toBeVisible({ timeout: 15_000 });
});

test('the owner adds a product and a service in the dashboard', async ({ page }) => {
  const home = await signIn(page, 'adaeze@adaezecouture.ng');
  await page.goto(`${home}/orders/products/new`);
  const name = `Kimono ${Date.now().toString(36)}`;
  await page.getByLabel('Name', { exact: true }).fill(name);
  await page.getByLabel(/^Price \(/).fill('55000');
  await page.getByRole('button', { name: 'Add product' }).first().click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(name);
  await page.goto(`${home}/orders/products`);
  await expect(page.getByText(name)).toBeVisible();
  await expect(page.getByText('₦55,000').first()).toBeVisible();

  await page.goto(`${home}/bookings/services`);
  await page.getByRole('button', { name: 'Add service' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add a service' });
  await dialog.getByLabel('Name').fill('Alterations');
  await dialog.getByLabel('Duration (minutes)').fill('30');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Alterations', { exact: true })).toBeVisible();
});
