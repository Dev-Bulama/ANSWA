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
  await alarm.getByRole('button', { name: 'Dismiss' }).click();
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
  await alarm.getByRole('button', { name: 'I’ll attend to this customer' }).click();
  await expect(alarm).toBeHidden();
  await page.waitForURL(/\/orders\/[0-9A-Z]{26}$/);
  await expect(page.getByText(`Chioma ${stamp}`).first()).toBeVisible();
});

test('the owner joins the call order and turns on payment calls; a payment rings their phone', async ({
  page,
  request,
}) => {
  const home = await signIn(page);
  await page.goto(`${home}/settings/notifications`);
  const card = page.getByText('Ring my phone when a customer pays');
  await card.waitFor();
  if (!(await page.getByRole('switch', { name: 'Call me about payments' }).isEnabled())) {
    // The owner's number lives in the billing-alerts card on the same page.
    await page.getByLabel('Your mobile number').fill('0803 555 0177');
    await page.getByRole('button', { name: 'Send code' }).click();
    await expect(page.getByLabel(/Code sent to \+2348035550177/)).toHaveValue(/^\d{6}$/);
    await page.getByRole('button', { name: 'Verify', exact: true }).click();
  }
  const me = page.getByRole('switch', { name: 'Call me about payments' });
  await expect(page.getByText(/Uses your number \+2348035550177/)).toBeVisible();
  await expect(me).toBeEnabled();
  if ((await me.getAttribute('aria-checked')) !== 'true') await me.click();
  await expect(me).toHaveAttribute('aria-checked', 'true');

  await page.goto(`${home}/settings/payments`);
  const calls = page.getByRole('switch', { name: 'Phone calls when a customer pays' });
  if ((await calls.getAttribute('aria-checked')) !== 'true') await calls.click();
  await expect(calls).toHaveAttribute('aria-checked', 'true');
  const order = page.getByRole('list', { name: 'Call order' });
  await expect(order.getByText(/\(you\)/)).toBeVisible();
  await page.getByLabel('If nobody presses 1').selectOption('1');
  // The run may happen at night (Lagos time): allow night calls for this test.
  const night = page.getByRole('switch', { name: 'Not at night' });
  if ((await night.getAttribute('aria-checked')) === 'true') await night.click();
  await expect(night).toHaveAttribute('aria-checked', 'false');

  // A customer pays: the call goes out even though nobody looks at the dashboard.
  const k = knexFactory(dbConfig());
  try {
    const ws = await k('workspaces').where({ slug: 'adaeze-couture' }).first('id');
    const before = await k('billing_outreach')
      .where({ workspace_id: ws.id, reason: 'payment_received', kind: 'call' })
      .count({ n: '*' })
      .first();
    const productId = (
      await k('products')
        .where({ workspace_id: ws.id, status: 'active' })
        .whereNull('deleted_at')
        .where((q) => q.where('track_stock', false).orWhere('stock', '>', 2))
        .orderBy('id')
        .first()
    ).public_id;
    await page.goto('about:blank'); // logged-in tab closed: only the phone can reach the owner
    const S = (p) => `/s/adaeze-couture${p}`;
    const cart = (await (await request.post(S('/api/cart'))).json()).token;
    await request.post(S(`/api/cart/${cart}/items`), { data: { productId, qty: 1 } });
    const out = await request.post(S(`/api/cart/${cart}/checkout`), {
      data: { name: 'Ngozi Eze', phone: '08035550155', fulfilment: 'pickup' },
    });
    const ref = (await out.json()).redirect.split('/').pop();
    await request.post(`/pay/demo/${ref}`, { form: { action: 'pay' } });
    await expect
      .poll(
        async () =>
          Number(
            (
              await k('billing_outreach')
                .where({ workspace_id: ws.id, reason: 'payment_received', kind: 'call' })
                .count({ n: '*' })
                .first()
            ).n,
          ),
        { timeout: 15_000 },
      )
      .toBe(Number(before.n) + 1);
  } finally {
    await k.destroy();
  }

  // Back to the defaults for other specs.
  await page.goto(`${home}/settings/payments`);
  await page.getByLabel('If nobody presses 1').selectOption('2');
  await page.getByRole('switch', { name: 'Not at night' }).click();
  await expect(page.getByRole('switch', { name: 'Not at night' })).toHaveAttribute(
    'aria-checked',
    'true',
  );
  await page.getByRole('switch', { name: 'Phone calls when a customer pays' }).click();
  await expect(
    page.getByRole('switch', { name: 'Phone calls when a customer pays' }),
  ).toHaveAttribute('aria-checked', 'false');
});
