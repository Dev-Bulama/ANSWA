/** Phase 10 captures: billing, plans + checkout, cancel flow, limits prompt, referrals, agency, public invoice, admin billing. */
import { db } from '../../src/db/knex.js';

async function ownerOf(where) {
  const row = await db('subscriptions as s')
    .join('workspaces as w', 'w.id', 's.workspace_id')
    .join('workspace_members as m', function on() {
      this.on('m.workspace_id', 'w.id').andOnVal('m.role', 'owner');
    })
    .join('users as u', 'u.id', 'm.user_id')
    .where(where)
    .orderBy('w.id')
    .first('u.email', 'w.public_id', 'w.id');
  return row;
}

export default async function phase10({ BASE, env, newContext, track, shot, apiLogin }) {
  const DEMO = env.SEED_DEMO_PASSWORD;
  const gb = await db('workspaces').where({ slug: 'greenbasket-supermarket' }).first('public_id');
  const bisi = await db('workspaces').where({ slug: 'iya-bisis-kitchen' }).first('public_id');
  const sky = await db('workspaces').where({ slug: 'skyline-digital-agency' }).first('public_id');
  const pastDue = await ownerOf({ 's.status': 'past_due' });
  const trial = await ownerOf({ 's.status': 'trialing' });
  const free = await ownerOf({ 's.status': 'free' });
  const musa = await apiLogin(await newContext('desktop'), 'musa@greenbasket.ng', DEMO);
  const bisiAuth = await apiLogin(await newContext('desktop'), 'bisi@iyabisiskitchen.ng', DEMO);
  const tolu = await apiLogin(await newContext('desktop'), 'tolu@skylinedigital.ng', DEMO);

  for (const vp of ['desktop', 'mobile']) {
    for (const dark of vp === 'desktop' ? [false, true] : [false]) {
      const sfx = dark ? `${vp}-dark` : vp;
      const d = dark ? ' · dark mode' : '';
      let ctx = await newContext(vp, { dark, storageState: musa });
      let page = await ctx.newPage();
      track(page, `billing ${sfx}`);
      await page.goto(`${BASE}/app/w/${gb.public_id}/billing`);
      await page.getByRole('heading', { name: 'Invoices' }).waitFor();
      await shot(
        page,
        'billing',
        'overview',
        sfx,
        `Billing: plan, usage meters, add-ons and top-ups, saved card, invoices, billing details${d}`,
      );
      await page.goto(`${BASE}/app/w/${gb.public_id}/billing/plans`);
      await page.getByRole('button', { name: 'Your plan' }).first().waitFor();
      await shot(
        page,
        'billing',
        'plans',
        sfx,
        `Plans in the workspace’s currency, monthly or yearly${d}`,
      );
      if (!dark) {
        await page.getByRole('radio', { name: /Yearly/ }).click();
        await page.getByRole('button', { name: 'Choose Agency' }).click();
        await page.getByText('Due today').waitFor();
        await shot(
          page,
          'billing',
          'checkout-upgrade',
          sfx,
          'Upgrade: price, credit for unused time, discount code, pay with saved card or checkout',
          { fullPage: false },
        );
        await page.keyboard.press('Escape');
        await page.getByRole('radio', { name: /Monthly/ }).click();
        await page.getByRole('button', { name: 'Choose Growth' }).click();
        await page.getByText(/You keep your current plan until/).waitFor();
        await shot(
          page,
          'billing',
          'checkout-downgrade',
          sfx,
          'Downgrade: takes effect at the end of the paid period, with warnings',
          { fullPage: false },
        );
        await page.keyboard.press('Escape');
      }
      await ctx.close();

      ctx = await newContext(vp, { dark, storageState: bisiAuth });
      page = await ctx.newPage();
      track(page, `referrals ${sfx}`);
      await page.goto(`${BASE}/app/w/${bisi.public_id}/billing/referrals`);
      await page.getByText(/Earn \d+% for/).waitFor();
      await shot(
        page,
        'billing',
        'referrals',
        sfx,
        `Refer & earn: link, sign-ups, balances, payouts${d}`,
      );
      if (!dark) {
        await page.goto(`${BASE}/app/w/${bisi.public_id}/billing`);
        await page.getByRole('button', { name: 'Cancel plan' }).click();
        await page.getByLabel('Why are you leaving?').selectOption('too_expensive');
        await page.getByRole('button', { name: 'Apply discount' }).waitFor();
        await shot(
          page,
          'billing',
          'cancel-retention',
          sfx,
          'Cancel flow: reason, feedback and a retention offer',
          { fullPage: false },
        );
        await page.keyboard.press('Escape');
      }
      await ctx.close();

      ctx = await newContext(vp, { dark, storageState: tolu });
      page = await ctx.newPage();
      track(page, `agency ${sfx}`);
      await page.goto(`${BASE}/app/w/${sky.public_id}/billing/agency`);
      await page.getByRole('heading', { name: 'Clients' }).waitFor();
      await page.getByRole('row').nth(1).waitFor();
      await shot(
        page,
        'agency',
        'clients',
        sfx,
        `Agency: clients with usage, prices and margin, white-label, domain, SMTP${d}`,
      );
      if (!dark) {
        await page.getByRole('button', { name: 'Add client' }).first().click();
        await page.getByRole('dialog', { name: 'Add a client' }).waitFor();
        await shot(
          page,
          'agency',
          'add-client',
          sfx,
          'Add a client: plan at wholesale, your price, copy an existing setup',
          { fullPage: false },
        );
        await page.keyboard.press('Escape');
      }
      await ctx.close();
    }
  }

  // States: past due, trial, plan-limit prompt.
  for (const vp of ['desktop', 'mobile']) {
    let ctx = await newContext(vp);
    await apiLogin(ctx, pastDue.email, DEMO);
    let page = await ctx.newPage();
    track(page, `past due ${vp}`);
    await page.goto(`${BASE}/app/w/${pastDue.public_id}/billing`);
    await page.getByText(/We couldn’t collect/).waitFor();
    await shot(
      page,
      'billing',
      'past-due',
      vp,
      'Failed renewal: retry date, grace period and Pay now',
    );
    await ctx.close();

    ctx = await newContext(vp);
    await apiLogin(ctx, trial.email, DEMO);
    page = await ctx.newPage();
    track(page, `trial ${vp}`);
    await page.goto(`${BASE}/app/w/${trial.public_id}/billing`);
    await page.getByText(/Your free trial ends on/).waitFor();
    await shot(page, 'billing', 'trial', vp, 'Trial: days left and Choose a plan');
    await ctx.close();

    ctx = await newContext(vp);
    await apiLogin(ctx, free.email, DEMO);
    page = await ctx.newPage();
    track(page, `limit ${vp}`, { expect4xx: true });
    await page.goto(`${BASE}/app/w/${free.public_id}/settings/team`);
    await page
      .getByRole('button', { name: /Invite/ })
      .first()
      .click();
    await page.getByLabel('Email').fill('new.person@example.com');
    await page
      .getByRole('dialog')
      .getByRole('button', { name: /Invite|Send/ })
      .click();
    await page.getByRole('dialog', { name: 'You’ve reached a plan limit' }).waitFor();
    await shot(
      page,
      'billing',
      'limit-prompt',
      vp,
      'Plan limit reached: upgrade prompt at the point of need',
      { fullPage: false },
    );
    await ctx.close();
  }

  // Public invoice page and demo checkout.
  const inv = await db('invoices')
    .where({ status: 'open' })
    .orderBy('id', 'desc')
    .first('pay_token');
  for (const vp of ['desktop', 'mobile']) {
    const ctx = await newContext(vp);
    const page = await ctx.newPage();
    track(page, `invoice ${vp}`);
    await page.goto(`${BASE}/billing/invoice/${inv.pay_token}`);
    await page.getByRole('button', { name: /^Pay / }).waitFor();
    await shot(page, 'public', 'invoice', vp, 'Hosted invoice (link in payment emails)');
    await page.getByRole('button', { name: /^Pay / }).click();
    await page.getByText('Demo payment: no real money').waitFor();
    await shot(
      page,
      'public',
      'demo-checkout',
      vp,
      'Demo checkout (stands in for Paystack / Flutterwave / Stripe)',
    );
    await ctx.close();
  }
  await db('billing_payments').where({ status: 'pending', gateway: 'demo' }).delete();

  // Admin
  const admin = await apiLogin(
    await newContext('desktop'),
    env.SEED_ADMIN_EMAIL,
    env.SEED_ADMIN_PASSWORD,
    'admin',
  );
  for (const vp of ['desktop', 'mobile']) {
    for (const dark of vp === 'desktop' ? [false, true] : [false]) {
      const sfx = dark ? `${vp}-dark` : vp;
      const ctx = await newContext(vp, { dark, storageState: admin });
      const page = await ctx.newPage();
      track(page, `admin billing ${sfx}`);
      await page.goto(`${BASE}/app/admin/billing`);
      await page.getByText(/MRR/).first().waitFor();
      await shot(
        page,
        'admin',
        'billing',
        sfx,
        `Admin → Billing: MRR/ARR, paying, churn, revenue by month and gateway${dark ? ' · dark mode' : ''}`,
      );
      if (!dark) {
        await page.getByRole('tab', { name: 'Coupons' }).click();
        await page.getByText('LAUNCH20').waitFor();
        await shot(page, 'admin', 'coupons', sfx, 'Coupons, including the retention offer');
        await page.getByRole('tab', { name: 'Payouts' }).click();
        await page.waitForTimeout(400);
        await shot(page, 'admin', 'payouts', sfx, 'Referral payouts: approve, mark paid, reject');
        await page.getByRole('tab', { name: 'Gateways & settings' }).click();
        await page.getByText('Webhook URL').first().waitFor();
        await shot(
          page,
          'admin',
          'gateways',
          sfx,
          'Gateways (keys encrypted, webhook URLs, test) and billing settings',
        );
        await page.goto(`${BASE}/app/admin/plans`);
        await page.getByRole('button', { name: 'Edit' }).nth(2).click();
        await page.getByRole('dialog', { name: /Edit/ }).waitFor();
        await shot(
          page,
          'admin',
          'plan-editor',
          sfx,
          'Plan editor: NGN/USD prices, limits, trial, highlights',
          { fullPage: false },
        );
        await page.keyboard.press('Escape');
        await page.goto(`${BASE}/app/admin`);
        await page.getByText('MRR').first().waitFor();
        await shot(page, 'admin', 'dashboard', sfx, 'Admin dashboard with MRR');
      }
      await ctx.close();
    }
  }
}
