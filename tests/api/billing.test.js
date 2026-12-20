import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { makeUser, loginAs, getApp, db, drainJobs, lastEmailTo } from '../helpers/index.js';
import { setProviderFetch } from '../../src/adapters/http.js';
import { setSecret } from '../../src/modules/platform/settings.service.js';
import { runRenewals } from '../../src/modules/billing/service.js';
import { effectiveLimits } from '../../src/modules/billing/limits.js';

const DAY = 86400_000;
const json = (v) => (typeof v === 'string' ? JSON.parse(v) : v);

describe('billing', () => {
  let pub;
  beforeAll(async () => {
    pub = request(await getApp());
  });
  afterEach(() => setProviderFetch(null));
  afterAll(async () => {
    await db('platform_settings').where('key', 'like', 'billing.%').delete();
  });

  async function setup(plan = 'growth', name = 'Bill Shop') {
    const owner = await makeUser({ name, plan });
    const a = await loginAs(owner);
    const W = (p) => `/api/w/${owner.ws.public_id}${p}`;
    const ws = () => db('workspaces').where({ id: owner.ws.id }).first();
    const sub = () => db('subscriptions').where({ workspace_id: owner.ws.id }).first();
    return { owner, a, W, ws, sub };
  }
  /** Walk through the demo checkout: the hosted page, then the return redirect (server-side verify). */
  async function payDemo(url, action = 'pay') {
    const path = new URL(url).pathname;
    expect((await pub.get(path)).status).toBe(200);
    const post = await pub.post(path).type('form').send({ action });
    expect(post.status).toBe(303);
    return pub.get(post.headers.location);
  }

  it('starts paid sign-ups on a trial and enforces effective limits (plan + add-ons + credits)', async () => {
    const { owner, a, W, ws } = await setup('starter', 'Limits Co');
    const o = (await a.get(W('/billing'))).body;
    expect(o.subscription.status).toBe('trialing');
    expect(o.subscription.trialEnd).toBeTruthy();
    expect(o.limits.channels).toBe(3);
    // Starter allows 3 messaging channels: the 4th asks for an upgrade.
    for (let i = 0; i < 3; i++)
      expect(
        (await a.post(W('/channels/connect')).send({ provider: 'demo', type: 'telegram' })).status,
      ).toBe(201);
    const over = await a.post(W('/channels/connect')).send({ provider: 'demo', type: 'telegram' });
    expect(over.status).toBe(402);
    expect(over.body.error).toMatchObject({ code: 'PLAN_LIMIT', cta: ['upgrade'] });
    expect(over.body.error.details).toMatchObject({ limit: 'channels', max: 3 });
    // Credits and recurring add-ons raise the limits.
    await db('credit_grants').insert({
      workspace_id: owner.ws.id,
      metric: 'ai_messages',
      amount: 1000,
      period: new Date().toISOString().slice(0, 7),
      source: 'admin',
    });
    await db('workspace_addons').insert({
      workspace_id: owner.ws.id,
      addon_key: 'extra_seat',
      quantity: 2,
    });
    const eff = await effectiveLimits(await ws());
    expect(eff.limits.ai_messages).toBe(1500 + 1000);
    expect(eff.limits.seats).toBe(2 + 2);
  });

  it('subscribes from a trial through the demo checkout, keeps the trial days and saves the card', async () => {
    const { owner, a, W, ws, sub } = await setup('growth', 'Trial Shop');
    const q = (await a.post(W('/billing/quote')).send({ planCode: 'growth', interval: 'monthly' }))
      .body.quote;
    expect(q.effective).toBe('now');
    expect(q.total).toBe(3900000); // ₦39,000
    expect(q.extendDays).toBeGreaterThanOrEqual(13);
    const r = await a.post(W('/billing/change')).send({ planCode: 'growth', interval: 'monthly' });
    expect(r.status).toBe(200);
    expect(r.body.url).toContain('/billing/demo-pay/');
    // Nothing changes until the payment is confirmed.
    expect((await sub()).status).toBe('trialing');
    const back = await payDemo(r.body.url);
    expect(back.status).toBe(303);
    expect(back.headers.location).toContain(`/app/w/${owner.ws.public_id}/billing?payment=paid`);
    const s = await sub();
    expect(s.status).toBe('active');
    const days = (new Date(s.current_period_end) - Date.now()) / DAY;
    expect(days).toBeGreaterThan(40); // a month + the rest of the trial
    expect((await ws()).trial_ends_at).toBeNull();
    const o = (await a.get(W('/billing'))).body;
    expect(o.paymentMethods).toHaveLength(1);
    expect(o.paymentMethods[0]).toMatchObject({ last4: '4242', isDefault: true });
    expect(o.invoices[0]).toMatchObject({ status: 'paid', total: 3900000 });
    const mail = await lastEmailTo(owner.email, 'billing_receipt');
    expect(mail).toBeTruthy();
    // Invoice PDF and hosted page.
    const inv = await db('invoices').where({ workspace_id: owner.ws.id }).first();
    const pdf = await pub.get(`/billing/invoice/${inv.pay_token}.pdf`);
    expect(pdf.status).toBe(200);
    expect(pdf.headers['content-type']).toContain('application/pdf');
    expect((await pub.get(`/billing/invoice/${inv.pay_token}`)).text).toContain('Paid');
    // Branded: the platform logo (our own stored file) and an embedded font (₦ needs one).
    expect(pdf.body.includes('/Subtype /Image')).toBe(false);
    const { storeUpload, IMAGE_TYPES } = await import('../../src/modules/system/files.service.js');
    const { getSetting, setSetting } =
      await import('../../src/modules/platform/settings.service.js');
    const sharp = (await import('sharp')).default;
    const png = await sharp({
      create: { width: 120, height: 40, channels: 3, background: '#4f46e5' },
    })
      .png()
      .toBuffer();
    const logo = await storeUpload({
      buffer: png,
      filename: 'logo.png',
      allowed: IMAGE_TYPES,
      maxBytes: 1e6,
      purpose: 'branding',
      visibility: 'public',
    });
    const before = await getSetting('branding');
    await setSetting('branding', { logoUrl: logo.url });
    try {
      const branded = await pub.get(`/billing/invoice/${inv.pay_token}.pdf`).buffer(true);
      const raw = branded.body.toString('latin1');
      expect(raw).toContain('/Subtype /Image');
      expect(raw).toMatch(/FontFile3|FontFile2/);
    } finally {
      await setSetting('branding', { logoUrl: before.logoUrl ?? '' });
    }
  });

  it('upgrades with a credit for unused time, schedules downgrades and renews on the saved card', async () => {
    const { a, W, sub, owner } = await setup('starter', 'Upgrade Shop');
    await payDemo((await a.post(W('/billing/change')).send({ planCode: 'starter' })).body.url);
    // Halfway through the month, upgrade to Pro.
    const s0 = await sub();
    const start = new Date(Date.now() - 15 * DAY);
    await db('subscriptions')
      .where({ id: s0.id })
      .update({
        current_period_start: start,
        current_period_end: new Date(start.getTime() + 30 * DAY),
      });
    const q = (await a.post(W('/billing/quote')).send({ planCode: 'pro' })).body.quote;
    const credit = q.lines.find((l) => l.kind === 'credit');
    expect(credit.amount).toBeLessThan(0);
    expect(Math.abs(credit.amount)).toBeGreaterThan(600000); // ≈ half of ₦15,000
    expect(Math.abs(credit.amount)).toBeLessThan(900000);
    expect(q.total).toBe(8500000 + credit.amount);
    // Pay with the saved card: no redirect.
    const up = await a.post(W('/billing/change')).send({ planCode: 'pro', useSavedCard: true });
    expect(up.body.paid).toBe(true);
    expect((await db('workspaces').where({ id: owner.ws.id }).first()).plan_id).toBe(
      (await db('plans').where({ code: 'pro' }).first()).id,
    );
    // Downgrading waits for the end of the period.
    const down = await a.post(W('/billing/change')).send({ planCode: 'growth' });
    expect(down.body).toMatchObject({ scheduled: true });
    expect((await a.get(W('/billing'))).body.pendingPlan.code).toBe('growth');
    // Period ends: renew on Growth with the saved card.
    await db('subscriptions')
      .where({ workspace_id: owner.ws.id })
      .update({ current_period_end: new Date(Date.now() - 1000) });
    const stats = await runRenewals();
    expect(stats.renewed).toBeGreaterThanOrEqual(1);
    const s = await sub();
    expect(s.status).toBe('active');
    expect(new Date(s.current_period_end) > new Date()).toBe(true);
    const renewal = await db('invoices')
      .where({ workspace_id: owner.ws.id, kind: 'renewal' })
      .first();
    expect(renewal).toMatchObject({ status: 'paid', total: 3900000 });
    expect((await db('plans').where({ id: s.plan_id }).first()).code).toBe('growth');
  });

  it('retries failed renewals, emails a pay link, then moves to Free after the grace period', async () => {
    const { a, W, sub, owner } = await setup('growth', 'Declined Shop');
    // The demo card ending 0002 pays today but declines renewals.
    await payDemo(
      (await a.post(W('/billing/change')).send({ planCode: 'growth' })).body.url,
      'pay_decline_later',
    );
    await db('subscriptions')
      .where({ workspace_id: owner.ws.id })
      .update({ current_period_end: new Date(Date.now() - 1000) });
    await runRenewals();
    let s = await sub();
    expect(s.status).toBe('past_due');
    expect(s.dunning_attempts).toBe(1);
    expect(s.next_attempt_at).toBeTruthy();
    const mail = await lastEmailTo(owner.email, 'billing_payment_failed');
    expect(json(mail.vars ?? mail.variables ?? '{}')).toBeTruthy();
    const open = await db('invoices')
      .where({ workspace_id: owner.ws.id, kind: 'renewal', status: 'open' })
      .first();
    expect(open).toBeTruthy();
    // Retry day comes: still declined.
    await db('subscriptions')
      .where({ id: s.id })
      .update({ next_attempt_at: new Date(Date.now() - 1000) });
    await runRenewals();
    s = await sub();
    expect(s.dunning_attempts).toBe(2);
    // Grace period over: Free plan, invoice uncollectible.
    await db('subscriptions')
      .where({ id: s.id })
      .update({ grace_until: new Date(Date.now() - 1000) });
    await runRenewals();
    s = await sub();
    expect(s.status).toBe('free');
    expect((await db('plans').where({ id: s.plan_id }).first()).code).toBe('free');
    expect((await db('invoices').where({ id: open.id }).first()).status).toBe('uncollectible');
    expect(await lastEmailTo(owner.email, 'billing_downgraded')).toBeTruthy();
  });

  it('applies coupons once per workspace and offers a retention discount before cancelling', async () => {
    const { a, W, sub, owner } = await setup('free', 'Coupon Shop');
    await db('billing_coupons')
      .insert([
        {
          public_id: '01JBILLCPN0000000000000001',
          code: 'LAUNCH20',
          name: 'Launch',
          percent_off: 20,
          duration: 'repeating',
          duration_months: 2,
        },
        {
          public_id: '01JBILLCPN0000000000000002',
          code: 'STAY30',
          name: 'Stay',
          percent_off: 30,
          duration: 'repeating',
          duration_months: 3,
          is_retention: true,
        },
      ])
      .onConflict('code')
      .ignore();
    const bad = await a.post(W('/billing/quote')).send({ planCode: 'growth', coupon: 'NOPE' });
    expect(bad.status).toBe(422);
    expect(bad.body.error.details.fields.coupon).toBeTruthy();
    const q = (await a.post(W('/billing/quote')).send({ planCode: 'growth', coupon: 'launch20' }))
      .body.quote;
    expect(q.discount).toBe(780000);
    expect(q.total).toBe(3120000);
    await payDemo(
      (await a.post(W('/billing/change')).send({ planCode: 'growth', coupon: 'LAUNCH20' })).body
        .url,
    );
    let s = await sub();
    expect(s.coupon_id).toBeTruthy();
    expect(s.coupon_periods_left).toBe(1);
    // Used once per workspace.
    expect(
      (await a.post(W('/billing/quote')).send({ planCode: 'pro', coupon: 'LAUNCH20' })).status,
    ).toBe(422);
    // Cancel flow: the retention offer is hidden while another coupon runs.
    expect((await a.get(W('/billing/cancel'))).body.offer).toBeNull();
    await db('subscriptions')
      .where({ id: s.id })
      .update({ coupon_id: null, coupon_periods_left: null });
    const info = (await a.get(W('/billing/cancel'))).body;
    expect(info.offer.code).toBe('STAY30');
    const kept = await a
      .post(W('/billing/cancel'))
      .send({ reason: 'too_expensive', acceptOffer: true });
    expect(kept.body.kept).toBe(true);
    s = await sub();
    expect(s.cancel_at_period_end).toBeFalsy();
    expect(s.cancel_reason).toBe('too_expensive');
    // Cancelling for real ends at the period end, then renewals move them to Free.
    const c = await a
      .post(W('/billing/cancel'))
      .send({ reason: 'not_using', feedback: 'Seasonal business' });
    expect(c.body.canceled).toBe(true);
    expect((await sub()).cancel_at_period_end).toBeTruthy();
    expect((await a.post(W('/billing/resume'))).status).toBe(200);
    expect((await sub()).cancel_at_period_end).toBeFalsy();
    await a.post(W('/billing/cancel')).send({ reason: 'not_using' });
    await db('subscriptions')
      .where({ workspace_id: owner.ws.id })
      .update({ current_period_end: new Date(Date.now() - 1000) });
    await runRenewals();
    expect((await sub()).status).toBe('free');
  });

  it('sells recurring add-ons (prorated) and one-off top-ups, and bills voice overage on renewal', async () => {
    const { a, W, sub, owner } = await setup('growth', 'Addon Shop');
    // Add-ons need a paid plan.
    expect(
      (await a.post(W('/billing/addons')).send({ key: 'extra_seat', quantity: 1 })).status,
    ).toBe(409);
    await payDemo((await a.post(W('/billing/change')).send({ planCode: 'growth' })).body.url);
    const seat = await a.post(W('/billing/addons')).send({ key: 'extra_seat', quantity: 2 });
    expect(seat.body.invoice.lines[0].quantity).toBe(2);
    await payDemo(seat.body.url);
    const o = (await a.get(W('/billing'))).body;
    expect(o.limits.seats).toBe(5 + 2);
    expect(o.addons.find((x) => x.key === 'extra_seat').quantity).toBe(2);
    // Top-up: 1,000 AI messages for this month.
    const top = await a.post(W('/billing/addons')).send({ key: 'ai_1000', quantity: 1 });
    await payDemo(top.body.url);
    expect((await a.get(W('/billing'))).body.limits.ai_messages).toBe(5000 + 1000);
    // Pay-as-you-go minutes: 310 minutes used of 300 → 10 billed on renewal.
    await a.put(W('/billing/overage')).send({ allow: true });
    const s = await sub();
    const ended = new Date(Date.now() - 1000);
    const lastMonth = new Date(ended.getTime() - DAY);
    await db('calls').insert({
      public_id: '01JBILLCALL000000000000001',
      workspace_id: owner.ws.id,
      direction: 'inbound',
      from_number: '+15550002222',
      to_number: '+15550001111',
      engine: 'ivr',
      status: 'completed',
      started_at: lastMonth,
      duration_s: 310 * 60,
    });
    await db('subscriptions').where({ id: s.id }).update({ current_period_end: ended });
    await runRenewals();
    const renewal = await db('invoices')
      .where({ workspace_id: owner.ws.id, kind: 'renewal' })
      .first();
    const lines = json(renewal.lines);
    expect(lines.find((l) => l.kind === 'addon')).toMatchObject({ quantity: 2 });
    const usageLine = lines.find((l) => l.kind === 'usage');
    expect(usageLine).toMatchObject({ quantity: 10, unitAmount: 25000 });
  });

  it('talks to Paystack: checkout, server-side verify with the saved authorization, renewals and signed webhooks', async () => {
    await setSecret('billing.paystack.secretKey', 'sk_test_billingfake000000001');
    const calls = [];
    let verifyStatus = 'success';
    setProviderFetch(async (url, init) => {
      calls.push({ url: String(url), body: init.body ? JSON.parse(init.body) : null });
      const ok = (data) => new Response(JSON.stringify({ status: true, data }), { status: 200 });
      if (url.includes('/transaction/initialize'))
        return ok({ authorization_url: 'https://checkout.paystack.test/abc', access_code: 'ac_1' });
      if (url.includes('/transaction/verify/'))
        return ok({
          status: verifyStatus,
          amount: 3900000,
          currency: 'NGN',
          customer: { email: 'owner@example.com' },
          authorization: {
            authorization_code: 'AUTH_fake1',
            reusable: true,
            last4: '4081',
            exp_month: '12',
            exp_year: '2030',
            brand: 'visa',
            channel: 'card',
          },
        });
      if (url.includes('/transaction/charge_authorization'))
        return ok({ status: 'success', id: 99 });
      return new Response('{}', { status: 404 });
    });
    const { a, W, sub, owner } = await setup('growth', 'Paystack Shop');
    const r = await a.post(W('/billing/change')).send({ planCode: 'growth' });
    expect(r.body.url).toBe('https://checkout.paystack.test/abc');
    const init = calls.find((c) => c.url.includes('/initialize')).body;
    expect(init).toMatchObject({ amount: 3900000, currency: 'NGN' });
    const payment = await db('billing_payments').where({ workspace_id: owner.ws.id }).first();
    // A forged webhook (bad signature) is rejected.
    const body = JSON.stringify({
      event: 'charge.success',
      data: { id: 1, reference: payment.reference },
    });
    expect(
      (
        await pub
          .post('/webhooks/billing/paystack')
          .set('content-type', 'application/json')
          .set('x-paystack-signature', 'bad')
          .send(body)
      ).status,
    ).toBe(401);
    // A signed webhook, re-verified with the API, activates the plan and saves the card.
    const crypto = await import('node:crypto');
    const sig = crypto
      .createHmac('sha512', 'sk_test_billingfake000000001')
      .update(body)
      .digest('hex');
    expect(
      (
        await pub
          .post('/webhooks/billing/paystack')
          .set('content-type', 'application/json')
          .set('x-paystack-signature', sig)
          .send(body)
      ).status,
    ).toBe(200);
    expect((await sub()).status).toBe('active');
    expect(calls.some((c) => c.url.includes(`/transaction/verify/${payment.reference}`))).toBe(
      true,
    );
    const m = await db('payment_methods').where({ workspace_id: owner.ws.id }).first();
    expect(m).toMatchObject({ gateway: 'paystack', last4: '4081', brand: 'visa' });
    // The same event again is ignored.
    expect(
      (
        await pub
          .post('/webhooks/billing/paystack')
          .set('content-type', 'application/json')
          .set('x-paystack-signature', sig)
          .send(body)
      ).status,
    ).toBe(200);
    expect(
      await db('invoices')
        .where({ workspace_id: owner.ws.id, status: 'paid' })
        .count({ n: '*' })
        .first(),
    ).toMatchObject({ n: 1 });
    // Renewal charges the saved authorization.
    await db('subscriptions')
      .where({ workspace_id: owner.ws.id })
      .update({ current_period_end: new Date(Date.now() - 1000) });
    await runRenewals();
    const charge = calls.find((c) => c.url.includes('/charge_authorization')).body;
    expect(charge).toMatchObject({
      authorization_code: 'AUTH_fake1',
      amount: 3900000,
      currency: 'NGN',
      email: 'owner@example.com',
    });
    expect((await sub()).status).toBe('active');
    verifyStatus = 'success';
    await db('platform_settings').where({ key: 'billing.paystack.secretKey' }).delete();
  });

  it('handles Stripe off-session renewals that need the customer to authenticate', async () => {
    await setSecret('billing.stripe.secretKey', 'sk_test_stripefake00000001');
    setProviderFetch(async (url) => {
      if (url.includes('/checkout/sessions/'))
        return new Response(
          JSON.stringify({
            payment_status: 'paid',
            amount_total: 7900,
            currency: 'usd',
            customer: 'cus_1',
            customer_details: { email: 'x@example.com' },
            payment_intent: {
              payment_method: {
                id: 'pm_1',
                type: 'card',
                card: { brand: 'visa', last4: '3155', exp_month: 1, exp_year: 2031 },
              },
            },
          }),
          { status: 200 },
        );
      if (url.includes('/checkout/sessions'))
        return new Response(
          JSON.stringify({ id: 'cs_1', url: 'https://checkout.stripe.test/cs_1' }),
          { status: 200 },
        );
      if (url.includes('/payment_intents'))
        return new Response(
          JSON.stringify({
            error: {
              code: 'authentication_required',
              decline_code: 'authentication_required',
              message: 'Authentication required',
              payment_intent: { id: 'pi_1' },
            },
          }),
          { status: 402 },
        );
      return new Response('{}', { status: 404 });
    });
    const { a, W, sub, owner } = await setup('growth', 'Stripe Shop');
    await db('workspaces').where({ id: owner.ws.id }).update({ currency: 'USD', country: 'US' });
    const r = await a.post(W('/billing/change')).send({ planCode: 'growth' });
    expect(r.body.url).toBe('https://checkout.stripe.test/cs_1');
    const payment = await db('billing_payments').where({ workspace_id: owner.ws.id }).first();
    expect(payment.provider_ref).toBe('cs_1');
    // Back from Stripe: verified with the API (never from the redirect itself).
    const back = await pub.get(`/billing/return/${payment.reference}`);
    expect(back.headers.location).toContain('payment=paid');
    expect((await sub()).status).toBe('active');
    expect(
      (await db('payment_methods').where({ workspace_id: owner.ws.id }).first()).customer_ref,
    ).toBe('cus_1');
    await db('subscriptions')
      .where({ workspace_id: owner.ws.id })
      .update({ current_period_end: new Date(Date.now() - 1000) });
    await runRenewals();
    expect((await sub()).status).toBe('past_due');
    expect(await lastEmailTo(owner.email, 'billing_action_required')).toBeTruthy();
    await db('platform_settings').where({ key: 'billing.stripe.secretKey' }).delete();
  });

  it('charges USD workspaces through Flutterwave in dollars when it has a key (D-174)', async () => {
    await setSecret('billing.stripe.secretKey', 'sk_test_stripefake00000002');
    await setSecret('billing.flutterwave.secretKey', 'FLWSECK_TEST-fake0000000001-X');
    const sent = [];
    setProviderFetch(async (url, init) => {
      sent.push({ url, body: init?.body ? JSON.parse(init.body) : null });
      if (url.endsWith('/payments'))
        return new Response(
          JSON.stringify({ status: 'success', data: { link: 'https://checkout.flw.test/usd' } }),
          { status: 200 },
        );
      return new Response('{}', { status: 404 });
    });
    const { a, W, owner } = await setup('growth', 'Dollar Studio');
    await db('workspaces').where({ id: owner.ws.id }).update({ currency: 'USD', country: 'US' });
    const r = await a.post(W('/billing/change')).send({ planCode: 'growth' });
    expect(r.body.url).toBe('https://checkout.flw.test/usd');
    const call = sent.find((x) => x.url.includes('flutterwave') && x.url.endsWith('/payments'));
    expect(call.body.currency).toBe('USD');
    await db('platform_settings')
      .whereIn('key', ['billing.stripe.secretKey', 'billing.flutterwave.secretKey'])
      .delete();
  });

  it('keeps billing to owners and isolates invoices between workspaces', async () => {
    const one = await setup('growth', 'Owner One');
    const two = await setup('growth', 'Owner Two');
    await payDemo(
      (await one.a.post(one.W('/billing/change')).send({ planCode: 'growth' })).body.url,
    );
    const inv = await db('invoices').where({ workspace_id: one.owner.ws.id }).first();
    expect(
      (await two.a.post(two.W(`/billing/invoices/${inv.public_id}/pay`)).send({})).status,
    ).toBe(404);
    expect((await two.a.get(two.W(`/billing/invoices/${inv.public_id}/pdf`))).status).toBe(404);
    await drainJobs();
  });
});

describe('admin billing', () => {
  it('shows MRR, edits plans, creates coupons, grants credits and processes payouts', async () => {
    const staff = await makeUser({ platformRole: 'admin', workspace: false, twoFactor: true });
    const admin = await loginAs(staff);
    const ov = (await admin.get('/api/admin/billing/overview')).body;
    expect(ov.mrr.find((m) => m.currency === 'NGN')?.amount ?? 0).toBeGreaterThan(0);
    expect(ov.subscriptions.paying).toBeGreaterThan(0);
    expect(ov.series).toHaveLength(6);
    // Plans editor
    const plans = (await admin.get('/api/admin/plans')).body.plans;
    const starter = plans.find((p) => p.code === 'starter');
    const edit = await admin.put('/api/admin/plans/starter').send({
      name: 'Starter',
      tagline: starter.tagline,
      prices: { NGN: { monthly: 1600000, yearly: 16000000 }, USD: starter.prices.USD },
      limits: { seats: 3 },
      highlights: starter.highlights ?? [],
      trialDays: 14,
      isPublic: true,
    });
    expect(edit.status).toBe(200);
    const after = await db('plans').where({ code: 'starter' }).first();
    expect(json(after.prices).NGN.monthly).toBe(1600000);
    expect(json(after.limits).seats).toBe(3);
    expect(json(after.limits).channels).toBe(3); // untouched limits kept
    await admin.put('/api/admin/plans/starter').send({
      name: 'Starter',
      tagline: starter.tagline,
      prices: starter.prices,
      limits: { seats: 2 },
      highlights: starter.highlights ?? [],
      trialDays: 14,
      isPublic: true,
    });
    // Coupons
    expect(
      (
        await admin
          .post('/api/admin/billing/coupons')
          .send({ code: 'x', name: 'Bad', duration: 'once' })
      ).status,
    ).toBe(422);
    const cp = await admin
      .post('/api/admin/billing/coupons')
      .send({ code: 'easter10', name: 'Easter', percentOff: 10, duration: 'once' });
    expect(cp.status).toBe(201);
    expect(cp.body.coupon.code).toBe('EASTER10');
    // Credits
    const ws = await makeUser({ name: 'Credit Shop', plan: 'growth' });
    await admin
      .post(`/api/admin/workspaces/${ws.ws.public_id}/credits`)
      .send({ metric: 'voice_minutes', amount: 60, note: 'Sorry for the outage' });
    expect(
      (await effectiveLimits(await db('workspaces').where({ id: ws.ws.id }).first())).limits
        .voice_minutes,
    ).toBe(360);
    // Payouts: approve, then mark paid (commissions become paid).
    const partner = await makeUser({ name: 'Payout Partner', plan: 'free' });
    const ref = await db('referrals').insert({
      referrer_user_id: partner.user.id,
      workspace_id: ws.ws.id,
    });
    void ref;
    const refRow = await db('referrals').where({ workspace_id: ws.ws.id }).first();
    const inv = await db('invoices').insert({
      public_id: '01JBILLINV0000000000000099',
      workspace_id: ws.ws.id,
      number: `T-${Date.now()}`,
      currency: 'NGN',
      total: 0,
      lines: '[]',
      pay_token: 'payout-test-token-0001',
    });
    void inv;
    const invRow = await db('invoices').where({ public_id: '01JBILLINV0000000000000099' }).first();
    await db('referral_commissions').insert({
      referral_id: refRow.id,
      user_id: partner.user.id,
      invoice_id: invRow.id,
      amount: 2000000,
      currency: 'NGN',
      status: 'available',
      available_at: new Date(),
    });
    const p = await loginAs(partner);
    const req = await p.post('/api/referrals/payouts').send({
      currency: 'NGN',
      bankName: 'Access',
      accountNumber: '0001112223',
      accountName: 'Payout Partner',
    });
    expect(req.status).toBe(201);
    const list = (await admin.get('/api/admin/billing/payouts')).body.payouts;
    const mine = list.find((x) => x.id === req.body.payout.id);
    expect(mine.details).toMatchObject({ accountNumber: '0001112223' });
    expect(
      (await admin.post(`/api/admin/billing/payouts/${mine.id}/approve`).send({})).body.payout
        .status,
    ).toBe('approved');
    expect(
      (
        await admin
          .post(`/api/admin/billing/payouts/${mine.id}/paid`)
          .send({ note: 'Sent via bank transfer' })
      ).body.payout.status,
    ).toBe('paid');
    expect(
      (await db('referral_commissions').where({ user_id: partner.user.id }).first()).status,
    ).toBe('paid');
    // A support agent can't touch billing.
    const support = await makeUser({ platformRole: 'support', workspace: false, twoFactor: true });
    const s = await loginAs(support);
    expect((await s.get('/api/admin/billing/overview')).status).toBe(403);
  });
});
