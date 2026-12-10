/**
 * D-114: bank transfer payments. Customers pay orders/deposits by transfer to the business's own
 * account (claim + receipt checks + owner confirms) or to a one-time account from Paystack or
 * Flutterwave (webhook confirms). Businesses pay platform invoices by transfer (staff confirm), and
 * staff can record cash, cheque, POS and other manual payments against any open invoice.
 */
import crypto from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { makeUser, loginAs, resetState, drainJobs, getApp, db } from '../helpers/index.js';
import { setSetting } from '../../src/modules/platform/settings.service.js';
import { SETTING_DEFAULTS } from '../../src/config/defaults.js';
import { setProviderFetch } from '../../src/adapters/http.js';
import {
  setReceiptReader,
  compareReceipt,
  expireTransfers,
} from '../../src/modules/payments/transfer.js';
import { runRenewals, createInvoice } from '../../src/modules/billing/service.js';

const json = (v) => (typeof v === 'string' ? JSON.parse(v) : v);
// Smallest valid PNG (1×1), so magic-byte detection accepts it.
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);
const ok = (body) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
const ACCOUNTS = [
  { bankName: 'GTBank', accountNumber: '0123456789', accountName: 'Ada Foods Ltd' },
];

describe('bank transfers (business)', () => {
  let owner;
  let a;
  let pub;
  const W = (p) => `/api/w/${owner.ws.public_id}${p}`;
  const S = (p) => `/s/${owner.ws.slug}${p}`;

  async function checkout(payWith = 'transfer', price = 250000) {
    const p = (await a.post(W('/products')).send({ name: `Rice ${Math.random()}`, price })).body
      .product;
    const cart = (await pub.post(S('/api/cart'))).body.token;
    await pub.post(S(`/api/cart/${cart}/items`)).send({ productId: p.id, qty: 2 });
    const out = await pub.post(S(`/api/cart/${cart}/checkout`)).send({
      name: 'Kemi Bello',
      phone: '08035550123',
      email: 'kemi@mail.example',
      fulfilment: 'pickup',
      payWith,
    });
    expect(out.status, JSON.stringify(out.body)).toBe(200);
    return out.body.redirect;
  }
  const tokenOf = (url) => new URL(url).pathname.split('/').pop();

  beforeAll(async () => {
    owner = await makeUser({ name: 'Ada Foods', plan: 'growth' });
    a = await loginAs(owner);
    pub = request(await getApp());
  });
  beforeEach(async () => {
    await resetState();
    setReceiptReader(null);
  });
  afterAll(() => {
    setReceiptReader(null);
    setProviderFetch(null);
  });

  it('needs an account before it can be switched on, then saves the settings', async () => {
    const off = await a.get(W('/payments/transfer'));
    expect(off.body.settings.enabled).toBe(false);
    const bad = await a.put(W('/payments/transfer')).send({ enabled: true });
    expect(bad.status).toBe(422);
    expect(bad.body.error.code).toBe('NO_ACCOUNTS');
    const on = await a
      .put(W('/payments/transfer'))
      .send({ enabled: true, accounts: ACCOUNTS, instructions: 'Use the code as narration.' });
    expect(on.status, JSON.stringify(on.body)).toBe(200);
    expect(on.body.available).toBe(true);
    expect(on.body.settings.accounts[0].accountNumber).toBe('0123456789');
  });

  it('customer claims a manual transfer with a receipt; checks run; owner confirms; order is paid', async () => {
    setReceiptReader(async (t) => ({
      isReceipt: true,
      amount: Number(t.amount) / 100,
      currency: 'NGN',
      recipientAccount: '0123456789',
      senderName: 'KEMI BELLO',
      date: new Date().toISOString().slice(0, 10),
      narration: t.code,
      status: 'successful',
    }));
    const url = await checkout('transfer');
    expect(url).toMatch(/\/t\/[\w-]+$/);
    const token = tokenOf(url);
    const page = await pub.get(`/t/${token}`);
    expect(page.status).toBe(200);
    expect(page.text).toContain('0123456789');
    expect(page.text).toContain('Ada Foods Ltd');
    expect(page.text).toMatch(/PAY-[A-Z2-9]{6}/);
    expect(page.text).not.toMatch(/style="/);

    const t0 = await db('bank_transfers').where({ token }).first();
    const payment = await db('payments').where({ id: t0.payment_id }).first();
    expect(payment).toMatchObject({ method: 'transfer', provider: 'transfer', status: 'pending' });
    // Manual transfers are never "reconciled" against a gateway.
    const { getHandler } = await import('../../src/jobs/registry.js');
    await db('payments')
      .where({ id: payment.id })
      .update({ created_at: new Date(Date.now() - 10 * 60_000) });
    await getHandler('payments.reconcile')({});
    expect((await db('payments').where({ id: payment.id }).first()).status).toBe('pending');

    const missing = await pub.post(`/t/${token}/claim`).send({ senderName: '' });
    expect(missing.status).toBe(422);
    const claim = await pub.post(`/t/${token}/claim`).send({
      senderName: 'Kemi Bello',
      senderBank: 'Opay',
      receipt: { filename: 'receipt.png', data: `data:image/png;base64,${PNG.toString('base64')}` },
    });
    expect(claim.status, JSON.stringify(claim.body)).toBe(200);
    expect(claim.body.status).toBe('claimed');
    expect((await pub.post(`/t/${token}/claim`).send({ senderName: 'Kemi Bello' })).status).toBe(
      409,
    );
    await drainJobs();

    // The team hears about it.
    const n = await db('notifications')
      .where({ workspace_id: owner.ws.id, type: 'transfer_claimed' })
      .first();
    expect(n.title).toMatch(/Check your bank/);

    const list = await a.get(W('/transfers'));
    expect(list.body.counts.claimed).toBe(1);
    const tr = list.body.transfers[0];
    expect(tr).toMatchObject({
      status: 'claimed',
      senderName: 'Kemi Bello',
      verdict: 'looks_good',
    });
    expect(tr.receipt.url).toMatch(/^\/files\//);
    expect(tr.checks.map((c) => c.key)).toEqual(
      expect.arrayContaining([
        'duplicate',
        'amount',
        'account',
        'date',
        'status',
        'code',
        'sender',
      ]),
    );
    expect(tr.for).toMatchObject({ type: 'order', customer: 'Kemi Bello' });

    const done = await a.post(W(`/transfers/${tr.id}/confirm`));
    expect(done.status).toBe(200);
    expect(done.body.transfer.status).toBe('confirmed');
    const order = await db('orders').where({ id: payment.order_id }).first();
    expect(order.payment_status).toBe('paid');
    expect((await db('payments').where({ id: payment.id }).first()).status).toBe('succeeded');
    const st = await pub.get(`/t/${token}/status`);
    expect(st.body).toMatchObject({ status: 'confirmed' });
    expect(st.body.returnUrl).toContain(`/o/${order.token}`);
    // Order detail shows the transfer.
    const od = await a.get(W(`/orders/${order.public_id}`));
    expect(od.body.order.transfer).toMatchObject({ status: 'confirmed' });
  });

  it('flags a reused receipt and a wrong amount; rejecting tells the customer and keeps the order unpaid', async () => {
    setReceiptReader(async () => ({
      isReceipt: true,
      amount: 100,
      recipientAccount: '9999999999',
      date: '2020-01-01',
      status: 'successful',
    }));
    const data = `data:image/png;base64,${PNG.toString('base64')}`;
    // The first claim with this receipt was in the previous test (same file hash).
    const token = tokenOf(await checkout('transfer'));
    await pub
      .post(`/t/${token}/claim`)
      .send({ senderName: 'Someone Else', receipt: { filename: 'r.png', data } });
    await drainJobs();
    const tr = (await a.get(W('/transfers'))).body.transfers[0];
    expect(tr.verdict).toBe('warning');
    const by = Object.fromEntries(tr.checks.map((c) => [c.key, c]));
    expect(by.duplicate.ok).toBe(false);
    expect(by.amount.ok).toBe(false);
    expect(by.account.ok).toBe(false);
    expect(by.date.ok).toBe(false);

    expect((await a.post(W(`/transfers/${tr.id}/reject`)).send({ reason: '' })).status).toBe(422);
    const rej = await a
      .post(W(`/transfers/${tr.id}/reject`))
      .send({ reason: 'No money arrived in our account' });
    expect(rej.body.transfer.status).toBe('rejected');
    const row = await db('bank_transfers').where({ token }).first();
    const p = await db('payments').where({ id: row.payment_id }).first();
    expect(p.status).toBe('failed');
    expect((await db('orders').where({ id: p.order_id }).first()).payment_status).toBe('unpaid');
    const mails = (await db('jobs').where({ name: 'mail.send' }))
      .map((j) => json(j.payload))
      .filter((m) => m.to === 'kemi@mail.example' && m.template === 'order_update');
    expect(mails.length).toBeGreaterThan(0);
    const page = await pub.get(`/t/${token}`);
    expect(page.text).toContain('No money arrived in our account');
  });

  it('pure receipt comparison: tolerant of formatting, strict on amount and account', () => {
    const t = {
      amount: 500000,
      currency: 'NGN',
      code: 'PAY-ABC234',
      accounts: JSON.stringify(ACCOUNTS),
      sender_name: 'Kemi Bello',
      created_at: new Date(),
    };
    const good = compareReceipt(t, {
      amount: '5000',
      recipientAccount: '012-345-6789',
      narration: 'pay abc234 pay-abc234',
      senderName: 'BELLO KEMI A',
      date: new Date().toISOString().slice(0, 10),
      status: 'successful',
    });
    expect(good.every((c) => c.ok === true)).toBe(true);
    const less = compareReceipt(t, { amount: 4999.99 });
    expect(less[0].ok).toBe(false);
    expect(compareReceipt(t, { isReceipt: false })[0].ok).toBe(false);
  });

  it('expires unclaimed requests', async () => {
    const token = tokenOf(await checkout('transfer'));
    await db('bank_transfers')
      .where({ token })
      .update({ expires_at: new Date(Date.now() - 1000) });
    expect(await expireTransfers()).toBeGreaterThan(0);
    const row = await db('bank_transfers').where({ token }).first();
    expect(row.status).toBe('expired');
    expect((await db('payments').where({ id: row.payment_id }).first()).status).toBe('expired');
    // Money that turns up late can still be confirmed.
    const done = await a.post(W(`/transfers/${row.public_id}/confirm`));
    expect(done.body.transfer.status).toBe('confirmed');
    expect((await db('payments').where({ id: row.payment_id }).first()).status).toBe('succeeded');
  });

  it('shows both choices on checkout and the order page; card stays the default', async () => {
    const cart = (await pub.post(S('/api/cart'))).body.token;
    const page = await pub.get(S(`/checkout/${cart}`));
    expect(page.text).toContain('name="payWith"');
    const url = await checkout('checkout');
    expect(url).toMatch(/\/pay\/demo\//); // Demo gateway in tests
    const payment = await db('payments').orderBy('id', 'desc').first();
    const order = await db('orders').where({ id: payment.order_id }).first();
    const op = await pub.get(`/o/${order.token}`);
    expect(op.text).toContain('Pay by bank transfer');
    const go = await pub.post(`/o/${order.token}/pay?method=transfer`);
    expect(go.status).toBe(303);
    expect(go.headers.location).toMatch(/\/t\/[\w-]+$/);
    // The dashboard can send a transfer link too.
    const link = await a
      .post(W(`/orders/${order.public_id}/payment-link`))
      .send({ method: 'transfer' });
    expect(link.body.payment.checkoutUrl).toBe(go.headers.location);
  });

  it('demo automatic mode: one-time account number, the simulated transfer settles it', async () => {
    const s = await a.put(W('/payments/transfer')).send({ automatic: 'paystack' });
    expect(s.status, JSON.stringify(s.body)).toBe(200);
    const token = tokenOf(await checkout('transfer'));
    const row = await db('bank_transfers').where({ token }).first();
    expect(row).toMatchObject({ mode: 'automatic', provider: 'demo' });
    expect(json(row.accounts)[0].bankName).toBe('Demo Bank');
    const page = await pub.get(`/t/${token}`);
    expect(page.text).toContain('simulate the transfer');
    expect((await pub.post(`/t/${token}/claim`).send({ senderName: 'Kemi' })).status).toBe(409);
    const sim = await pub.post(`/t/${token}/simulate`);
    expect(sim.body.status).toBe('confirmed');
    const p = await db('payments').where({ id: row.payment_id }).first();
    expect(p.status).toBe('succeeded');
    expect((await db('orders').where({ id: p.order_id }).first()).payment_status).toBe('paid');
    await a.put(W('/payments/transfer')).send({ automatic: 'off' });
  });

  it('real gateways: Paystack charge and Flutterwave virtual account, settled by their webhooks', async () => {
    const calls = [];
    let verifyAmount = 500000;
    setProviderFetch(async (url, init = {}) => {
      const u = String(url);
      const body = init.body ? JSON.parse(init.body) : null;
      calls.push({ u, body });
      if (u.endsWith('/balance') || u.includes('/balances'))
        return ok({ status: 'success', data: [{ currency: 'NGN' }] });
      if (u.endsWith('/charge'))
        return ok({
          status: true,
          data: {
            status: 'pending_bank_transfer',
            reference: body.reference,
            account_name: 'PAYSTACK-TITAN',
            account_number: '9900112233',
            bank: { name: 'Paystack-Titan' },
            account_expires_at: new Date(Date.now() + 3600_000).toISOString(),
          },
        });
      if (u.includes('/transaction/verify/'))
        return ok({
          status: true,
          data: { status: 'success', amount: verifyAmount, currency: 'NGN' },
        });
      if (u.endsWith('/virtual-account-numbers'))
        return ok({
          status: 'success',
          data: {
            account_number: '7824822527',
            bank_name: 'WEMA BANK',
            note: 'Please make a bank transfer to Ada Foods',
            flw_ref: 'FLW-x',
            expiry_date: new Date(Date.now() + 3600_000).toISOString(),
          },
        });
      if (u.includes('/transactions/') && u.endsWith('/verify'))
        return ok({
          status: 'success',
          data: {
            status: 'successful',
            tx_ref: calls.at(-1)?.txRef,
            amount: 5000,
            currency: 'NGN',
          },
        });
      return new Response('{}', { status: 404 });
    });

    // Paystack: connect, switch automatic on, pay.
    const acct = await a
      .put(W('/payments/accounts/paystack'))
      .send({ secretKey: 'sk_test_1234567890abcdef' });
    expect(acct.status, JSON.stringify(acct.body)).toBe(200);
    await a.put(W('/payments/transfer')).send({ automatic: 'paystack' });
    const token = tokenOf(await checkout('transfer'));
    const row = await db('bank_transfers').where({ token }).first();
    expect(row).toMatchObject({ mode: 'automatic', provider: 'paystack' });
    expect(json(row.accounts)[0]).toMatchObject({
      bankName: 'Paystack-Titan',
      accountNumber: '9900112233',
    });
    const charge = calls.find((c) => c.u.endsWith('/charge'));
    expect(charge.body.bank_transfer).toBeTruthy();
    const payment = await db('payments').where({ id: row.payment_id }).first();
    expect(charge.body.reference).toBe(payment.reference);
    expect(payment.provider_ref).toBeNull();
    // charge.success webhook, signed with the secret key.
    const account = await db('payment_accounts').where({ public_id: acct.body.account.id }).first();
    const event = {
      event: 'charge.success',
      data: {
        id: 77,
        reference: payment.reference,
        status: 'success',
        amount: 500000,
        currency: 'NGN',
      },
    };
    const raw = JSON.stringify(event);
    const sig = crypto.createHmac('sha512', 'sk_test_1234567890abcdef').update(raw).digest('hex');
    const hook = await pub
      .post(`/webhooks/payments/paystack/${account.public_id}`)
      .set('content-type', 'application/json')
      .set('x-paystack-signature', sig)
      .send(raw);
    expect(hook.status).toBe(200);
    await drainJobs();
    expect((await db('payments').where({ id: payment.id }).first()).status).toBe('succeeded');
    expect((await db('bank_transfers').where({ token }).first()).status).toBe('confirmed');
    expect((await a.delete(W('/payments/accounts/paystack'))).status).toBe(204);

    // Flutterwave: the dynamic virtual account carries our tx_ref.
    const fl = await a
      .put(W('/payments/accounts/flutterwave'))
      .send({ secretKey: 'FLWSECK_TEST-1234567890abcdef-X' });
    expect(fl.status, JSON.stringify(fl.body)).toBe(200);
    await a.put(W('/payments/transfer')).send({ automatic: 'flutterwave' });
    const t2 = tokenOf(await checkout('transfer'));
    const r2 = await db('bank_transfers').where({ token: t2 }).first();
    expect(r2).toMatchObject({ mode: 'automatic', provider: 'flutterwave' });
    const va = calls.find((c) => c.u.endsWith('/virtual-account-numbers'));
    const p2 = await db('payments').where({ id: r2.payment_id }).first();
    expect(va.body).toMatchObject({ tx_ref: p2.reference, is_permanent: false, amount: 5000 });
    expect(json(r2.accounts)[0].accountNumber).toBe('7824822527');

    // Gateway down: falls back to the business's own accounts.
    setProviderFetch(async () => new Response('{}', { status: 500 }));
    const t3 = tokenOf(await checkout('transfer'));
    const r3 = await db('bank_transfers').where({ token: t3 }).first();
    expect(r3.mode).toBe('manual');
    expect(json(r3.accounts)[0].accountNumber).toBe('0123456789');
    setProviderFetch(null);
    await a.put(W('/payments/transfer')).send({ automatic: 'off' });
    await db('payment_accounts').where({ workspace_id: owner.ws.id }).delete();
    verifyAmount = 0;
  });

  it('booking deposits can be paid by transfer and keep the slot held while checked', async () => {
    const { startPayment } = await import('../../src/modules/payments/service.js');
    const ws = await db('workspaces').where({ id: owner.ws.id }).first();
    const p = await startPayment(ws, {
      purpose: 'booking_deposit',
      bookingId: null,
      amount: 100000,
      currency: 'NGN',
      description: 'Deposit: Haircut',
      returnUrl: 'https://example.test/b/x',
      method: 'transfer',
    });
    expect(p.checkout_url).toMatch(/\/t\//);
    const row = await db('bank_transfers').where({ payment_id: p.id }).first();
    expect(row.description).toBe('Deposit: Haircut');
  });
});

describe('bank transfers (platform invoices) and manual payments', () => {
  let owner;
  let a;
  let admin;
  let pub;
  const W = (p) => `/api/w/${owner.ws.public_id}${p}`;

  async function openInvoice() {
    const ws = await db('workspaces').where({ id: owner.ws.id }).first();
    const plan = await db('plans').where({ code: 'growth' }).first();
    return createInvoice(ws, {
      kind: 'subscription',
      currency: 'NGN',
      lines: [
        { description: 'Growth plan (monthly)', quantity: 1, unitAmount: 1500000, amount: 1500000 },
      ],
      meta: { action: 'subscribe', planId: plan.id, interval: 'monthly' },
    });
  }

  beforeAll(async () => {
    owner = await makeUser({ name: 'Invoice Payer', plan: 'starter' });
    a = await loginAs(owner);
    admin = await loginAs(
      await makeUser({ platformRole: 'admin', workspace: false, twoFactor: true }),
    );
    pub = request(await getApp());
  });
  afterAll(async () => {
    await setSetting('billing', { bankTransfer: SETTING_DEFAULTS.billing.bankTransfer });
  });

  it('is off until staff add a bank account', async () => {
    const inv = await openInvoice();
    const r = await a.post(W(`/billing/invoices/${inv.public_id}/transfer`));
    expect(r.status).toBe(409);
    const save = await admin.put('/api/admin/settings/billing').send({
      bankTransfer: {
        enabled: true,
        accounts: [
          {
            bankName: 'Zenith',
            accountNumber: '1010101010',
            accountName: 'Platform Ltd',
            currency: 'NGN',
          },
          {
            bankName: 'Chase',
            accountNumber: '555000111',
            accountName: 'Platform Inc',
            currency: 'USD',
          },
        ],
        instructions: 'Use the invoice number as narration.',
      },
    });
    expect(save.status, JSON.stringify(save.body)).toBe(200);
    const ov = (await a.get(W('/billing'))).body;
    expect(ov.bankTransfer.enabled).toBe(true);
  });

  it('business claims, staff confirm, invoice is paid and the plan applies', async () => {
    const inv = await openInvoice();
    const r = await a.post(W(`/billing/invoices/${inv.public_id}/transfer`));
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.transfer.accounts.map((x) => x.accountNumber)).toEqual(['1010101010']);
    const again = await a.post(W(`/billing/invoices/${inv.public_id}/transfer`));
    expect(again.body.url).toBe(r.body.url); // reused while open
    const token = r.body.url.split('/').pop();
    const page = await pub.get(`/t/${token}`);
    expect(page.text).toContain('Use the invoice number as narration.');
    expect(page.text).toContain(inv.number);
    // The hosted invoice page offers it too.
    const ip = await pub.get(`/billing/invoice/${inv.pay_token}`);
    expect(ip.text).toContain('Pay by bank transfer');

    await pub.post(`/t/${token}/claim`).send({ senderName: 'Invoice Payer Ltd' });
    const staffNote = await db('notifications')
      .where({ type: 'billing' })
      .where('title', 'like', 'Bank transfer to confirm%')
      .first();
    expect(staffNote).toBeTruthy();
    const q = await admin.get('/api/admin/billing/transfers');
    expect(q.body.claimed).toBeGreaterThan(0);
    const tr = q.body.transfers.find((x) => x.url.endsWith(token));
    expect(tr.for).toMatchObject({
      type: 'invoice',
      workspace: { name: expect.stringContaining('Invoice Payer') },
    });

    // Workspaces can't reach the admin queue.
    expect((await a.post(`/api/admin/billing/transfers/${tr.id}/confirm`)).status).toBe(403);
    const ok2 = await admin.post(`/api/admin/billing/transfers/${tr.id}/confirm`);
    expect(ok2.status).toBe(200);
    const paid = await db('invoices').where({ id: inv.id }).first();
    expect(paid.status).toBe('paid');
    const bp = await db('billing_payments').where({ invoice_id: inv.id }).first();
    expect(bp).toMatchObject({ gateway: 'manual', method: 'transfer', status: 'succeeded' });
    expect((await db('workspaces').where({ id: owner.ws.id }).first()).plan_id).toBe(
      (await db('plans').where({ code: 'growth' }).first()).id,
    );
  });

  it('staff reject a claim: the owner is told', async () => {
    const inv = await openInvoice();
    const r = await a.post(W(`/billing/invoices/${inv.public_id}/transfer`));
    const token = r.body.url.split('/').pop();
    await pub.post(`/t/${token}/claim`).send({ senderName: 'Invoice Payer Ltd' });
    const tr = (await admin.get('/api/admin/billing/transfers')).body.transfers.find((x) =>
      x.url.endsWith(token),
    );
    const rej = await admin
      .post(`/api/admin/billing/transfers/${tr.id}/reject`)
      .send({ reason: 'Not in our statement yet' });
    expect(rej.body.transfer.status).toBe('rejected');
    const n = await db('notifications')
      .where({ workspace_id: owner.ws.id, type: 'billing' })
      .where('title', 'like', '%couldn’t find your bank transfer%')
      .first();
    expect(n.body).toContain('Not in our statement yet');
    expect((await db('invoices').where({ id: inv.id }).first()).status).toBe('open');
  });

  it('staff record cash, cheque, POS and other payments against an open invoice', async () => {
    const inv = await openInvoice();
    const bad = await admin
      .post(`/api/admin/billing/invoices/${inv.public_id}/record-payment`)
      .send({ method: 'barter' });
    expect(bad.status).toBe(422);
    const r = await admin
      .post(`/api/admin/billing/invoices/${inv.public_id}/record-payment`)
      .send({ method: 'cash', reference: 'RCPT-42', note: 'Paid at the Lagos office' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.invoice.status).toBe('paid');
    const bp = await db('billing_payments').where({ invoice_id: inv.id }).first();
    expect(bp).toMatchObject({ gateway: 'manual', method: 'manual', reference: 'man_RCPT-42' });
    expect(json(bp.raw)).toMatchObject({
      method: 'cash',
      label: 'Cash',
      note: 'Paid at the Lagos office',
    });
    const again = await admin
      .post(`/api/admin/billing/invoices/${inv.public_id}/record-payment`)
      .send({ method: 'cash' });
    expect(again.status).toBe(409);
    const list = await admin.get('/api/admin/billing/invoices?status=paid');
    expect(list.body.invoices.find((i) => i.id === inv.public_id).paidWith).toBe('Cash');
    const log = await db('audit_logs').where({ action: 'admin.billing.record_payment' }).first();
    expect(log).toBeTruthy();
  });

  it('dunning waits for staff while a transfer claim is pending', async () => {
    const inv = await openInvoice();
    await db('invoices').where({ id: inv.id }).update({ kind: 'renewal' });
    await a.get(W('/billing'));
    await db('subscriptions')
      .where({ workspace_id: owner.ws.id })
      .update({
        status: 'past_due',
        grace_until: new Date(Date.now() - 60_000),
        next_attempt_at: null,
      });
    const r = await a.post(W(`/billing/invoices/${inv.public_id}/transfer`));
    await pub.post(`/t/${r.body.url.split('/').pop()}/claim`).send({ senderName: 'Payer' });
    await runRenewals();
    expect((await db('subscriptions').where({ workspace_id: owner.ws.id }).first()).status).toBe(
      'past_due',
    );
    // Without the claim the grace period ends as before.
    await db('bank_transfers').where({ invoice_id: inv.id }).update({ status: 'rejected' });
    await runRenewals();
    expect(
      (await db('subscriptions').where({ workspace_id: owner.ws.id }).first()).status,
    ).not.toBe('past_due');
  });
});
