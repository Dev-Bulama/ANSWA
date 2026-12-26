/**
 * D-205: payment tampering. A webhook or return URL is never trusted: the gateway is asked what was
 * paid for our reference; smaller amounts, other currencies, other references and missing amounts
 * are refused (and the owner is warned); a payment settles and fulfils the order once, even when the
 * webhook, the return page and the reconcile job arrive together; test-key payments are marked.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { makeUser, loginAs, getApp, db } from '../helpers/index.js';
import { setPaymentDriverFactory } from '../../src/adapters/payments/index.js';
import { mockPaymentDriver } from '../../src/adapters/payments/mock.js';
import { paymentProblem, settlePayment } from '../../src/modules/payments/service.js';
import { demoMoneyAllowed } from '../../src/lib/demoMoney.js';

describe('payment safety', () => {
  let owner;
  let a;
  let pub;
  let answer;
  const W = (p) => `/api/w/${owner.ws.public_id}${p}`;
  const S = (p) => `/s/${owner.ws.slug}${p}`;

  /** A real-looking order payment (₦30,000) on "Paystack". */
  async function paystackPayment(name) {
    const p = (await a.post(W('/products')).send({ name, price: 1_500_000 })).body.product;
    const cart = (await pub.post(S('/api/cart'))).body.token;
    await pub.post(S(`/api/cart/${cart}/items`)).send({ productId: p.id, qty: 2 });
    const out = await pub.post(S(`/api/cart/${cart}/checkout`)).send({
      name: 'Tolu Ade',
      phone: '08035550199',
      email: 'tolu@mail.example',
      fulfilment: 'pickup',
    });
    expect(out.status, JSON.stringify(out.body)).toBe(200);
    const ref = out.body.redirect.split('/').pop();
    await db('payments').where({ reference: ref }).update({ provider: 'paystack' });
    return db('payments').where({ reference: ref }).first();
  }
  const orderOf = (p) => db('orders').where({ id: p.order_id }).first();

  beforeAll(async () => {
    owner = await makeUser({ name: 'Safe Shop', plan: 'growth' });
    a = await loginAs(owner);
    pub = request(await getApp());
    // The demo gateway makes the checkout link; "verify" answers like the real gateway would.
    setPaymentDriverFactory((account) => ({
      ...mockPaymentDriver(account),
      verify: async () => answer,
    }));
  });
  afterAll(() => setPaymentDriverFactory(null));

  it('spots short, foreign, swapped and unknown amounts', () => {
    const p = { amount: 3_000_000, currency: 'NGN', reference: 'ORD-1' };
    const ok = { status: 'succeeded', amount: 3_000_000, currency: 'NGN', reference: 'ORD-1' };
    expect(paymentProblem(p, ok)).toBeNull();
    expect(paymentProblem(p, { ...ok, amount: 10_000 })).toMatch(/less than/);
    expect(paymentProblem(p, { ...ok, amount: undefined })).toMatch(/unknown/);
    expect(paymentProblem(p, { ...ok, currency: 'USD' })).toMatch(/expected NGN/);
    expect(paymentProblem(p, { ...ok, reference: 'ORD-2' })).toMatch(/different/);
    expect(paymentProblem(p, { status: 'pending' })).toBeNull();
    expect(demoMoneyAllowed()).toBe(true); // tests run outside production
  });

  it('refuses a payment whose real amount is smaller, and warns the owner', async () => {
    const p = await paystackPayment('Lace Gown');
    // The webhook body claims success; the gateway says only ₦100 was paid.
    answer = { status: 'succeeded', amount: 10_000, currency: 'NGN', reference: p.reference };
    const fresh = await settlePayment(p, { status: 'succeeded', raw: { amount: 3_000_000 } });
    expect(fresh.status).toBe('failed');
    expect(fresh.failure_reason).toMatch(/less than/);
    expect((await orderOf(p)).payment_status).not.toBe('paid');
    const n = await db('notifications')
      .where({ user_id: owner.user.id, title: 'Payment refused: possible fraud' })
      .first();
    expect(n?.body).toContain(p.reference);
  });

  it('settles and fulfils once when several confirmations arrive together', async () => {
    const p = await paystackPayment('Ankara Set');
    answer = { status: 'succeeded', amount: 3_000_000, currency: 'NGN', reference: p.reference };
    await Promise.all([1, 2, 3].map(() => settlePayment(p, { status: 'succeeded' })));
    expect((await orderOf(p)).payment_status).toBe('paid');
    const events = await db('order_events')
      .where({ order_id: p.order_id, type: 'payment' })
      .count({ n: '*' })
      .first();
    expect(Number(events.n)).toBe(1);
  });

  it('marks payments made with test keys and never pays an order with too little', async () => {
    const p = await paystackPayment('Test Kaftan');
    answer = {
      status: 'succeeded',
      amount: 3_000_000,
      currency: 'NGN',
      reference: p.reference,
      test: true,
    };
    const fresh = await settlePayment(p, { status: 'succeeded' });
    expect(fresh.test_mode).toBeTruthy();

    // The order total went up after the payment link was made: the old amount doesn't cover it.
    const q = await paystackPayment('Wrapper');
    await db('orders').where({ id: q.order_id }).update({ total: 5_000_000 });
    answer = { status: 'succeeded', amount: 3_000_000, currency: 'NGN', reference: q.reference };
    await settlePayment(q, { status: 'succeeded' });
    expect((await orderOf(q)).payment_status).not.toBe('paid');
  });
});
