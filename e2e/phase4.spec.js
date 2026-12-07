/**
 * Phase 4 critical flows (npm run e2e): human handoff end to end, CRM, pipeline,
 * CSV import and webhooks.
 */
import { test, expect } from '@playwright/test';
import knexFactory from 'knex';
import { resetRateLimits } from './helpers.js';
import { dbConfig } from '../src/db/knex.js';
import { env } from '../src/config/env.js';

test.beforeAll(resetRateLimits);

async function bisiBotKey() {
  const k = knexFactory(dbConfig());
  try {
    const ws = await k('workspaces').where({ slug: 'iya-bisis-kitchen' }).first('id');
    return (await k('bots').where({ workspace_id: ws.id }).orderBy('id').first('public_id'))
      .public_id;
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

test('visitor asks for a person; the owner replies from the inbox with a saved reply', async ({
  browser,
}) => {
  const visitorCtx = await browser.newContext();
  const visitor = await visitorCtx.newPage();
  await visitor.goto(`/demo-site?bot=${await bisiBotKey()}`);
  await visitor.getByRole('button', { name: 'Open chat' }).click();
  const chat = visitor.getByRole('dialog', { name: 'Iya Bisi Assistant' });
  const stamp = Date.now().toString(36);
  await chat
    .getByRole('textbox', { name: 'Type your message…' })
    .fill(`Hi, I need 30 plates for a party (ref ${stamp})`);
  await chat.getByRole('textbox', { name: 'Type your message…' }).press('Enter');
  await expect(chat.locator('.m.bot').nth(1)).toBeVisible({ timeout: 15_000 });
  await chat.getByRole('button', { name: 'More options' }).click();
  await chat.getByRole('menuitem', { name: 'Talk to a person' }).click();
  await expect(chat.getByText('A team member will reply here')).toBeVisible();

  const ownerCtx = await browser.newContext();
  const owner = await ownerCtx.newPage();
  const base = await signIn(owner);
  await owner.goto(`${base}/inbox?folder=handoff`);
  await owner.getByRole('textbox', { name: 'Search conversations' }).fill(stamp);
  // The search is debounced: wait until only the matching conversation is listed.
  await expect(owner.locator('[data-conversation]')).toHaveCount(1);
  await owner.locator('[data-conversation]').first().click();
  await expect(owner.getByText(`ref ${stamp}`)).toBeVisible();
  const box = owner.getByRole('textbox', { name: 'Reply' });
  await box.fill('/party');
  await owner.getByRole('option', { name: /\/party/ }).click();
  await expect(box).toHaveValue(/Small chops for 50 guests/);
  await owner.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(owner.locator('[role="log"]').getByText(/Small chops for 50 guests/)).toBeVisible();

  // Internal note with a mention never reaches the visitor.
  await owner.getByRole('tab', { name: 'Internal note' }).click();
  await owner
    .getByRole('textbox', { name: 'Internal note' })
    .fill('Check Saturday availability @Tun');
  await owner.getByRole('option', { name: /Tunde Bakare/ }).click();
  await owner.getByRole('button', { name: 'Add note' }).click();
  await expect(owner.getByText('Internal note ·', { exact: false })).toBeVisible();

  // The visitor gets the agent reply through the widget's poll.
  await expect(chat.getByText(/Small chops for 50 guests/)).toBeVisible({ timeout: 15_000 });
  await expect(chat.getByText('Check Saturday availability')).toHaveCount(0);

  // Close it with the keyboard shortcut.
  await owner.locator('body').click({ position: { x: 5, y: 300 } });
  await owner.keyboard.press('e');
  await expect(owner.getByRole('button', { name: 'Reopen' })).toBeVisible();
  await visitorCtx.close();
  await ownerCtx.close();
});

test('add a contact, tag it, open a deal and win it on the pipeline', async ({ page }) => {
  const base = await signIn(page);
  await page.goto(`${base}/contacts`);
  await page.getByRole('button', { name: 'Add contact' }).click();
  const name = `Kelechi Test ${Date.now().toString(36)}`;
  await page.getByLabel('Name').fill(name);
  await page.getByLabel(/Phone/).fill(`0809 ${String(Date.now()).slice(-7)}`);
  await page.getByRole('button', { name: 'Add contact', exact: true }).last().click();
  await expect(page.getByRole('heading', { name })).toBeVisible();
  await page.getByRole('button', { name: 'Tag', exact: false }).first().click();
  await page.getByRole('menuitem', { name: 'Party order' }).click();
  await expect(page.getByText('Party order')).toBeVisible();
  await page.getByRole('button', { name: 'Deal', exact: true }).click();
  await page.getByLabel('What’s the deal?').fill(`Graduation party for ${name}`);
  await page.getByLabel(/Value/).fill('250000');
  await page.getByRole('button', { name: 'Create deal' }).click();
  await expect(page.getByText(`Graduation party for ${name}`).first()).toBeVisible();

  await page.getByRole('link', { name: 'Contacts', exact: true }).first().click();
  await page.getByRole('link', { name: 'Pipeline' }).click();
  await page.getByRole('button', { name: `Move Graduation party for ${name}` }).click();
  await page.getByRole('menuitem', { name: 'Won' }).click();
  await expect(page.getByText('Moved to Won')).toBeVisible();
  await expect(
    page.getByRole('listitem', { name: 'Won' }).getByText(`Graduation party for ${name}`),
  ).toBeVisible();
});

test('import contacts from a CSV and add a webhook', async ({ page }) => {
  const base = await signIn(page);
  await page.goto(`${base}/contacts`);
  await page.getByRole('button', { name: 'Import' }).click();
  const csv = `Name,Phone,Email,Tags\nAda Imported,0803 777 ${String(Date.now()).slice(-4)},ada.${Date.now()}@mail.example,"Regular"\n`;
  await page
    .getByLabel('CSV file')
    .setInputFiles({ name: 'customers.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
  await expect(page.getByText('customers.csv: 1 rows')).toBeVisible();
  await page.getByRole('button', { name: 'Import 1 rows' }).click();
  await expect(page.getByText('1 added · 0 updated · 0 skipped')).toBeVisible();
  await page.getByRole('button', { name: 'Done' }).click();

  await page.goto(`${base}/integrations`);
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  const hookUrl = `https://hooks.example.com/e2e/${Date.now().toString(36)}`;
  await page.getByLabel('Endpoint URL').fill(hookUrl);
  await page.getByRole('button', { name: 'Add webhook' }).click();
  await expect(page.getByText(/^whsec_/)).toBeVisible();
  await page.getByRole('button', { name: 'Done' }).click();
  await expect(page.getByText(hookUrl)).toBeVisible();
});
