/**
 * Phase 1 critical flows, run against a seeded app (npm run e2e).
 */
import { test, expect } from '@playwright/test';
import { resetRateLimits, waitForFreshTotpStep } from './helpers.js';
import { env } from '../src/config/env.js';
import { demoTotpSecret } from '../src/db/seeds/demo.js';
import { totp } from '../src/lib/totp.js';

test.beforeAll(resetRateLimits);

test('marketing → sign up → dashboard → sign out → sign in', async ({ page }) => {
  const email = `e2e.${Date.now()}@lagosbakes.example`;
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));

  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await page.getByRole('link', { name: 'Start free' }).first().click();
  await page.getByLabel('Your name').fill('Tola Bakes');
  await page.getByLabel('Work email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill('lagos-bakes-2026!');
  await page.getByLabel(/Business name/).fill('Lagos Bakes');
  await page.getByRole('button', { name: 'Create my account' }).click();

  // New businesses land in the setup wizard; skipping it leads to the dashboard.
  await expect(page).toHaveURL(/\/app\/w\/[0-9A-Z]{26}\/onboarding$/);
  await page.getByRole('link', { name: 'Skip for now' }).click();
  await expect(page.getByRole('heading', { name: /Tola/ })).toBeVisible();
  await expect(page.getByText(/Please confirm your email address/)).toBeVisible();
  await expect(page.getByText('₦0')).toBeVisible();

  await page.getByRole('button', { name: 'Account menu' }).click();
  await page.getByRole('menuitem', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/app\/login/);

  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill('lagos-bakes-2026!');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: /Tola/ })).toBeVisible();
  expect(errors).toEqual([]);
});

test('protected pages redirect to sign in and come back after', async ({ page }) => {
  await page.goto('/app/admin/users');
  await expect(page).toHaveURL(/\/app\/login\?next=/);
  await page.getByLabel('Email').fill('bisi@iyabisiskitchen.ng');
  await page.getByLabel('Password').fill(env.SEED_DEMO_PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  // Bisi is not staff: the admin route sends her to her own workspace.
  await expect(page).toHaveURL(/\/app\/w\//);
});

test('staff sign in with two-factor and reach the admin panel', async ({ page }) => {
  await page.goto('/app/login');
  await page.getByLabel('Email').fill(env.SEED_ADMIN_EMAIL);
  await page.getByLabel('Password').fill(env.SEED_ADMIN_PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByLabel('Authentication code').fill('000000');
  await page.getByRole('button', { name: /Verify/ }).click();
  await expect(page.getByRole('alert').first()).toBeVisible();
  // Replay protection rejects a code from an already-used 30 s step.
  await waitForFreshTotpStep(env.SEED_ADMIN_EMAIL);
  await page
    .getByLabel('Authentication code')
    .fill(totp(demoTotpSecret('admin', env.SEED_ADMIN_PASSWORD)));
  await page.getByRole('button', { name: /Verify/ }).click();
  await expect(page).toHaveURL(/\/app\/admin/);
  await expect(page.getByRole('heading', { name: 'Platform overview' })).toBeVisible();
  await page.getByRole('link', { name: 'Users' }).click();
  await expect(page.getByRole('table')).toBeVisible();
});

test('owner invites a teammate; viewer cannot manage the team', async ({ page }) => {
  await page.goto('/app/login');
  await page.getByLabel('Email').fill('musa@greenbasket.ng');
  await page.getByLabel('Password').fill(env.SEED_DEMO_PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL(/\/app\/w\//);
  await page.goto(`${page.url()}/settings/team`);
  await page.getByRole('button', { name: 'Invite teammate' }).click();
  const invitee = `cashier.${Date.now()}@greenbasket.example`;
  await page.getByLabel('Email address').fill(invitee);
  await page.getByRole('button', { name: 'Send invitation' }).click();
  await expect(page.getByText(invitee)).toBeVisible();

  await page.context().clearCookies();
  await page.goto('/app/login');
  await page.getByLabel('Email').fill('emeka@greenbasket.ng');
  await page.getByLabel('Password').fill(env.SEED_DEMO_PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL(/\/app\/w\//);
  await page.goto(`${page.url()}/settings/team`);
  await expect(page.getByRole('heading', { name: 'Team members' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Invite teammate' })).toHaveCount(0);
});
