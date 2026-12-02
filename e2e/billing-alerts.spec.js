/** Addendum (D-079): the owner verifies their phone for billing alerts and turns off AI calls. */
import { test, expect } from '@playwright/test';
import { resetRateLimits } from './helpers.js';
import { env } from '../src/config/env.js';

test.beforeAll(resetRateLimits);

test('the owner verifies a phone for billing alerts and turns off AI calls', async ({ page }) => {
  await page.goto('/app/login');
  await page.getByLabel('Email').fill('musa@greenbasket.ng');
  await page.getByLabel('Password').fill(env.SEED_DEMO_PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL(/\/app\/w\/[0-9A-Z]{26}/);
  const ws = page.url().match(/\/app\/w\/([0-9A-Z]{26})/)[1];
  await page.goto(`/app/w/${ws}/settings/notifications`);
  await page.getByRole('heading', { name: 'Billing alerts on your phone' }).waitFor();
  if (await page.getByRole('button', { name: 'Remove' }).isVisible())
    await page.getByRole('button', { name: 'Remove' }).click();
  await page.getByLabel('Your mobile number').fill('0803 555 0109');
  await page.getByRole('button', { name: 'Send code' }).click();
  // Demo Mode fills in the code.
  await expect(page.getByLabel(/Code sent to \+2348035550109/)).toHaveValue(/^\d{6}$/);
  await page.getByRole('button', { name: 'Verify' }).click();
  await expect(page.getByText('Verified', { exact: true })).toBeVisible();
  const calls = page.getByRole('switch', { name: 'AI phone calls for urgent problems' });
  await expect(calls).toHaveAttribute('aria-checked', 'true');
  await calls.click();
  await expect(calls).toHaveAttribute('aria-checked', 'false');
  await page.reload();
  await expect(
    page.getByRole('switch', { name: 'AI phone calls for urgent problems' }),
  ).toHaveAttribute('aria-checked', 'false');
});
