/**
 * Phase 10 critical flows (npm run e2e): upgrade through checkout, the plan-limit prompt, the
 * cancel flow with a retention offer, an agency adding a client, an admin creating a coupon.
 */
import { test, expect } from '@playwright/test';
import knexFactory from 'knex';
import { resetRateLimits, waitForFreshTotpStep } from './helpers.js';
import { totp } from '../src/lib/totp.js';
import { demoTotpSecret } from '../src/db/seeds/demo.js';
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
  await page.waitForURL(/\/app\/w\/[0-9A-Z]{26}/);
  return page.url().match(/\/app\/w\/([0-9A-Z]{26})/)[1];
}

const freeOwner = () =>
  withDb((k) =>
    k('subscriptions as s')
      .join('workspaces as w', 'w.id', 's.workspace_id')
      .join('workspace_members as m', 'm.workspace_id', 'w.id')
      .join('users as u', 'u.id', 'm.user_id')
      .where({ 's.status': 'free', 'm.role': 'owner' })
      .orderBy('w.id', 'desc')
      .first('u.email', 'w.public_id', 'w.id'),
  );

test('a free workspace upgrades to Starter through checkout', async ({ page }) => {
  const owner = await freeOwner();
  const ws = await signIn(page, owner.email);
  await page.goto(`/app/w/${ws}/billing/plans`);
  await page.getByRole('button', { name: 'Choose Starter' }).click();
  const dialog = page.getByRole('dialog', { name: /Starter/ });
  await expect(dialog.getByText('Due today')).toBeVisible();
  await dialog.getByRole('button', { name: /^Pay / }).click();
  // Demo gateway page stands in for Paystack.
  await expect(page.getByText('Demo payment: no real money')).toBeVisible();
  await page.getByRole('button', { name: /Pay with test card/ }).click();
  await page.waitForURL(/\/billing(\?|$)/);
  await expect(page.getByText('Payment received. Thank you!')).toBeVisible();
  await expect(page.getByRole('heading', { name: /^Starter\s*Active$/ })).toBeVisible();
  await expect(page.getByText(/Visa ending 4242/).first()).toBeVisible();
  await expect(page.getByRole('cell', { name: 'Paid' }).first()).toBeVisible();
  const sub = await withDb((k) => k('subscriptions').where({ workspace_id: owner.id }).first());
  expect(sub.status).toBe('active');
});

test('hitting a plan limit opens the upgrade prompt', async ({ page }) => {
  const owner = await freeOwner();
  const ws = await signIn(page, owner.email);
  await page.goto(`/app/w/${ws}/settings/team`);
  await page
    .getByRole('button', { name: /Invite/ })
    .first()
    .click();
  await page.getByLabel('Email').fill(`extra.${Date.now()}@example.com`);
  await page
    .getByRole('dialog')
    .getByRole('button', { name: /Invite|Send/ })
    .click();
  const prompt = page.getByRole('dialog', { name: 'You’ve reached a plan limit' });
  await expect(prompt).toBeVisible();
  await expect(prompt.getByText(/includes 1 team seat/)).toBeVisible();
  await prompt.getByRole('button', { name: 'See plans' }).click();
  await expect(page).toHaveURL(/billing\/plans\?need=seats/);
  await expect(page.getByText('You need more team seats')).toBeVisible();
});

test('cancelling offers a retention discount, and the owner can keep their plan', async ({
  page,
}) => {
  const ws = await signIn(page, 'bisi@iyabisiskitchen.ng');
  await page.goto(`/app/w/${ws}/billing`);
  await page.getByRole('button', { name: 'Cancel plan' }).click();
  await page.getByLabel('Why are you leaving?').selectOption('too_expensive');
  await page.getByRole('button', { name: 'Apply discount' }).click();
  await expect(page.getByText(/Discount applied/)).toBeVisible();
  await expect(page.getByText('STAY30')).toBeVisible();
  // Reset for other runs.
  await withDb(async (k) => {
    const w = await k('workspaces').where({ public_id: ws }).first('id');
    await k('subscriptions')
      .where({ workspace_id: w.id })
      .update({ coupon_id: null, coupon_periods_left: null });
    await k('coupon_redemptions').where({ workspace_id: w.id }).delete();
  });
});

test('an agency adds a client workspace', async ({ page }) => {
  const ws = await signIn(page, 'tolu@skylinedigital.ng');
  const sky = await withDb((k) =>
    k('workspaces').where({ slug: 'skyline-digital-agency' }).first('public_id'),
  );
  expect(sky).toBeTruthy();
  await page.goto(`/app/w/${sky.public_id}/billing/agency`);
  const name = `Lekki Smiles ${Date.now() % 10000}`;
  await page.getByRole('button', { name: 'Add client' }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Add a client' });
  await dialog.getByLabel('Business name').fill(name);
  await dialog.getByLabel(/Your price/).fill('30000');
  await dialog.getByRole('button', { name: 'Create workspace' }).click();
  await expect(page.getByRole('link', { name })).toBeVisible();
  await page.getByRole('link', { name }).click();
  await expect(page).toHaveURL(/\/app\/w\/[0-9A-Z]{26}/);
  expect(ws).toBeTruthy();
});

test('an admin creates a coupon', async ({ page }) => {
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
  await page.goto('/app/admin/billing');
  await page.getByRole('tab', { name: 'Coupons' }).click();
  await page.getByRole('button', { name: 'New coupon' }).click();
  const code = `E2E${Date.now() % 100000}`;
  const dialog = page.getByRole('dialog', { name: 'New coupon' });
  await dialog.getByLabel('Code').fill(code);
  await dialog.getByLabel('Name').fill('E2E coupon');
  await dialog.getByRole('button', { name: 'Create' }).click();
  await expect(page.getByText(code)).toBeVisible();
});
