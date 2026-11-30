/**
 * Phase 2 critical flows (npm run e2e): train an assistant, test it, correct it.
 */
import { test, expect } from '@playwright/test';
import { resetRateLimits } from './helpers.js';
import { env } from '../src/config/env.js';

test.beforeAll(resetRateLimits);

async function signUp(page) {
  await page.goto('/app/register');
  await page.getByLabel('Your name').fill('Ngozi Bakes');
  await page.getByLabel('Work email').fill(`ngozi.${Date.now()}@ngozibakes.example`);
  await page.getByLabel('Password', { exact: true }).fill('ngozi-bakes-2026!');
  await page.getByLabel(/Business name/).fill('Ngozi Bakes');
  await page.getByRole('button', { name: 'Create my account' }).click();
  await expect(page).toHaveURL(/\/app\/w\/[0-9A-Z]{26}\/onboarding$/);
  await page.getByRole('link', { name: 'Skip for now' }).click();
}

test('create an assistant, teach it with text, test it with citations, correct an answer', async ({
  page,
}) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await signUp(page);
  await page.getByRole('link', { name: 'Bots & Training' }).first().click();
  await page.getByRole('button', { name: 'Create assistant' }).click();
  await page.getByRole('button', { name: 'Create assistant' }).last().click();
  await expect(page.getByText('Nothing learned yet')).toBeVisible();

  await page.getByRole('button', { name: 'Add knowledge' }).click();
  await page.getByRole('button', { name: /^Text/ }).click();
  await page.getByRole('textbox', { name: 'Title' }).fill('Cakes and delivery');
  await page
    .getByRole('textbox', { name: 'Text' })
    .fill(
      'A 2-tier wedding cake costs ₦180,000 and needs 2 weeks’ notice. We deliver cakes anywhere in Abuja for ₦5,000. Cupcakes cost ₦12,000 per dozen.',
    );
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(page.getByText('Ready').first()).toBeVisible({ timeout: 20_000 });

  await page.getByRole('link', { name: 'Test your bot' }).click();
  await page.getByLabel('Message').fill('How much is a wedding cake?');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  const answer = page.getByText(/₦180,000/).first();
  await expect(answer).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText('Cakes and delivery').first()).toBeVisible(); // source panel

  await page.getByLabel('Message').fill('Do you sell bread?');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByText('Logged as unanswered')).toBeVisible({ timeout: 15_000 });
  await page.getByRole('button', { name: 'Correct this answer' }).last().click();
  await page
    .getByLabel('The right answer')
    .fill('Yes, we bake fresh agege bread every morning: ₦1,500 a loaf.');
  await page.getByRole('button', { name: 'Save correction' }).click();
  await expect(page.getByText(/Saved as a high-priority answer/)).toBeVisible();

  await page.getByRole('button', { name: 'New chat' }).click();
  await page.getByLabel('Message').fill('Do you sell bread?');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByText(/agege bread/).first()).toBeVisible({ timeout: 15_000 });

  await page.getByRole('link', { name: 'Q&A' }).click();
  await expect(page.getByText('Correction')).toBeVisible();
  expect(errors).toEqual([]);
});

test('owner answers an unanswered question from the seeded kitchen', async ({ page }) => {
  await page.goto('/app/login');
  await page.getByLabel('Email').fill('bisi@iyabisiskitchen.ng');
  await page.getByLabel('Password').fill(env.SEED_DEMO_PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL(/\/app\/w\//);
  await page.getByRole('link', { name: 'Bots & Training' }).first().click();
  await page.getByRole('link', { name: /Iya Bisi Assistant/ }).click();
  await page.getByRole('link', { name: /Unanswered/ }).click();
  await expect(page.getByRole('button', { name: 'Add answer' }).first()).toBeVisible();
  const before = await page.getByRole('button', { name: 'Add answer' }).count();
  await page.getByRole('button', { name: 'Add answer' }).first().click();
  await page
    .getByRole('textbox', { name: 'Answer' })
    .fill('Yes, we deliver to Ajah for ₦3,000; it takes about 2 hours.');
  await page.getByRole('button', { name: 'Add to knowledge' }).click();
  await expect(page.getByRole('button', { name: 'Add answer' })).toHaveCount(before - 1);
});
