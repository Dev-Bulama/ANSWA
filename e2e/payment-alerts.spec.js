/**
 * D-087: payment alerts in the browser. The owner tries the alarm from Settings → Payments, then a
 * customer pays in the shop while the dashboard is open: the alarm rings (tab title flashes) until
 * "Got it", and "Attend to customer" opens the order.
 */
import { test, expect } from '@playwright/test';
import knexFactory from 'knex';
import { dbConfig } from '../src/db/knex.js';
import { resetRateLimits } from './helpers.js';
import { env } from '../src/config/env.js';

test.describe.configure({ mode: 'serial' });
test.beforeAll(resetRateLimits);

async function signIn(page) {
  await page.goto('/app/login');
  await page.getByLabel('Email').fill('adaeze@adaezecouture.ng');
  await page.getByLabel('Password').fill(env.SEED_DEMO_PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL(/\/app\/w\/[0-9A-Z]{26}$/);
  return page.url();
}

test('the owner sends a test payment alert from Settings → Payments', async ({ page }) => {
  const home = await signIn(page);
  await page.goto(`${home}/settings/payments`);
  await page.getByText('Payment alerts', { exact: true }).waitFor();
  const email = page.getByRole('switch', { name: 'Email me every payment' });
  await expect(email).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByRole('switch', { name: 'Loud alarm in the dashboard' })).toHaveAttribute(
    'aria-checked',
    'true',
  );
  // Attempts off and back on: the switch saves.
  const attempts = page.getByRole('switch', { name: 'Email me payment attempts and failures' });
  await attempts.click();
  await expect(attempts).toHaveAttribute('aria-checked', 'false');
  await page.reload();
  await expect(attempts).toHaveAttribute('aria-checked', 'false');
  await attempts.click();
  await expect(attempts).toHaveAttribute('aria-checked', 'true');

  await page.getByRole('button', { name: 'Send a test alert' }).click();
  const alarm = page.getByRole('dialog', { name: 'Payment received (test)' });
  await expect(alarm).toBeVisible();
  await expect(alarm.getByText('Test Customer')).toBeVisible();
  await expect(page.getByText(/^Test alert sent: email sent to \d+ (person|people)/)).toBeVisible();
  // The alarm is ringing: the tab title flashes.
  await expect.poll(() => page.title(), { timeout: 5000 }).toMatch(/^\(!\) /);
  await alarm.getByRole('button', { name: 'Got it' }).click();
  await expect(alarm).toBeHidden();
  await expect.poll(() => page.title()).not.toMatch(/^\(!\) /);
});

test('a customer pays in the shop and the open dashboard rings', async ({ page, request }) => {
  const home = await signIn(page);
  await page.goto(`${home}/orders`);
  // Let the dashboard join its realtime room.
  await page.waitForTimeout(1500);

  const k = knexFactory(dbConfig());
  let productId;
  try {
    const ws = await k('workspaces').where({ slug: 'adaeze-couture' }).first('id');
    productId = (
      await k('products')
        .where({ workspace_id: ws.id, status: 'active' })
        .whereNull('deleted_at')
        .where((q) => q.where('track_stock', false).orWhere('stock', '>', 2))
        .orderBy('id')
        .first()
    ).public_id;
  } finally {
    await k.destroy();
  }
  const S = (p) => `/s/adaeze-couture${p}`;
  const cart = (await (await request.post(S('/api/cart'))).json()).token;
  await request.post(S(`/api/cart/${cart}/items`), { data: { productId, qty: 1 } });
  const stamp = Date.now().toString(36);
  const out = await request.post(S(`/api/cart/${cart}/checkout`), {
    data: { name: `Chioma ${stamp}`, phone: '08035550166', fulfilment: 'pickup' },
  });
  expect(out.ok(), await out.text()).toBe(true);
  const ref = (await out.json()).redirect.split('/').pop();
  // Payment started: a toast in the dashboard (no alarm yet).
  await expect(page.getByText(`Chioma ${stamp} is paying`)).toBeVisible();

  await request.post(`/pay/demo/${ref}`, { form: { action: 'pay' } });
  const alarm = page.getByRole('dialog', { name: 'Payment received' });
  await expect(alarm).toBeVisible();
  await expect(alarm.getByText(`Chioma ${stamp}`)).toBeVisible();
  await expect(alarm.getByRole('link', { name: /08035550166/ })).toHaveAttribute(
    'href',
    'tel:08035550166',
  );
  await alarm.getByRole('button', { name: 'Attend to customer' }).click();
  await expect(alarm).toBeHidden();
  await page.waitForURL(/\/orders\/[0-9A-Z]{26}$/);
  await expect(page.getByText(`Chioma ${stamp}`).first()).toBeVisible();
});
