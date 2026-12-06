/**
 * D-087: payment alerts. A customer starts paying, pays, or fails: the owner gets an email with the
 * transaction, the dashboard gets an alarm event, and (opt-in) the AI calls the owner's phone.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { makeUser, loginAs, resetState, drainJobs, getApp, db } from '../helpers/index.js';
import { setSetting } from '../../src/modules/platform/settings.service.js';
import { SETTING_DEFAULTS } from '../../src/config/defaults.js';
import { setAlertEmitter, spokenMoney } from '../../src/modules/payments/alerts.js';
import { settlePayment } from '../../src/modules/payments/service.js';
import { mockOutbox } from '../../src/adapters/channels/mock.js';

const json = (v) => (typeof v === 'string' ? JSON.parse(v) : v);

async function emailsTo(to, template = 'payment_alert') {
  const rows = await db('jobs').where({ name: 'mail.send' }).orderBy('id');
  return rows.map((r) => json(r.payload)).filter((p) => p.to === to && p.template === template);
}

describe('payment alerts', () => {
  let owner;
  let a;
  let pub;
  let events = [];
  const W = (p) => `/api/w/${owner.ws.public_id}${p}`;
  const S = (p) => `/s/${owner.ws.slug}${p}`;

  async function checkout(name, price = 1_500_000) {
    const p = (await a.post(W('/products')).send({ name, price })).body.product;
    const cart = (await pub.post(S('/api/cart'))).body.token;
    await pub.post(S(`/api/cart/${cart}/items`)).send({ productId: p.id, qty: 2 });
    const out = await pub.post(S(`/api/cart/${cart}/checkout`)).send({
      name: 'Kemi Bello',
      phone: '08035550123',
      email: 'kemi@mail.example',
      fulfilment: 'pickup',
    });
    expect(out.status, JSON.stringify(out.body)).toBe(200);
    return out.body.redirect.split('/').pop();
  }

  beforeAll(async () => {
    owner = await makeUser({ name: 'Alarm Shop', plan: 'growth' });
    a = await loginAs(owner);
    pub = request(await getApp());
    await setSetting('billingOutreach', { calls: { quietStart: 0, quietEnd: 0 } });
  });
  beforeEach(async () => {
    await resetState();
    events = [];
    setAlertEmitter((wsId, event, payload) => events.push({ wsId, event, payload }));
  });
  afterEach(() => setAlertEmitter(null));
  afterAll(async () => {
    await setSetting('billingOutreach', SETTING_DEFAULTS.billingOutreach);
  });

  it('has sensible defaults the owner can change', async () => {
    const r = await a.get(W('/payments/alerts'));
    expect(r.status).toBe(200);
    expect(r.body.settings).toEqual({
      email: true,
      emailAttempts: true,
      sound: true,
      call: false,
      callMinAmount: 0,
      callQuietHours: true,
    });
    expect(r.body.calls).toMatchObject({ available: true, demo: true, ownerPhone: null });
    const bad = await a.put(W('/payments/alerts')).send({ callMinAmount: -5 });
    expect(bad.status).toBe(422);
    const put = await a.put(W('/payments/alerts')).send({ emailAttempts: false });
    expect(put.body.settings).toMatchObject({ emailAttempts: false, email: true });
    await a.put(W('/payments/alerts')).send({ emailAttempts: true });
  });

  it('emails and rings the dashboard when a customer starts paying and when they pay', async () => {
    const ref = await checkout('Agbada Set');
    // Started: an email and a soft (not loud) dashboard alert.
    let mails = await emailsTo(owner.email);
    expect(mails).toHaveLength(1);
    expect(mails[0].vars.subject).toMatch(/^Payment started: ₦30,000 for order #\d+$/);
    expect(mails[0].vars.headline).toBe('Kemi Bello is paying ₦30,000');
    const started = events.find((e) => e.payload.kind === 'started');
    expect(started).toMatchObject({ wsId: owner.ws.id, event: 'payment.alert' });
    expect(started.payload).toMatchObject({ loud: false, sound: true, amount: '₦30,000' });

    // Paid on the demo gateway: email with the transaction details + the loud alarm.
    await pub.post(`/pay/demo/${ref}`).type('form').send({ action: 'pay' });
    mails = await emailsTo(owner.email);
    expect(mails).toHaveLength(2);
    const paid = mails[1].vars;
    expect(paid.subject).toMatch(/^Payment received: ₦30,000 for order #\d+$/);
    expect(paid.details).toContain('2 × Agbada Set');
    expect(paid.details).toContain('08035550123');
    expect(paid.details).toContain(ref);
    expect(paid.buttonUrl).toMatch(/\/app\/w\/[0-9A-Z]{26}\/orders\/[0-9A-Z]{26}$/);
    const loud = events.find((e) => e.payload.kind === 'succeeded');
    expect(loud.payload).toMatchObject({
      loud: true,
      customer: 'Kemi Bello',
      customerPhone: '08035550123',
    });
    expect(loud.payload.link).toMatch(/\/orders\//);

    // A repeated webhook or reconcile run never alerts twice.
    const payment = await db('payments').where({ reference: ref }).first();
    expect(Object.keys(json(payment.alerts)).sort()).toEqual(['started', 'succeeded']);
    await db('payments').where({ id: payment.id }).update({ status: 'pending' });
    await settlePayment(
      { ...payment, status: 'pending' },
      { status: 'succeeded' },
      { verified: true },
    );
    expect(await emailsTo(owner.email)).toHaveLength(2);
  });

  it('emails when a payment fails, and respects the owner’s switches', async () => {
    const before = (await emailsTo(owner.email)).length;
    const ref = await checkout('Buba and Sokoto');
    await pub.post(`/pay/demo/${ref}`).type('form').send({ action: 'cancel' });
    const mails = (await emailsTo(owner.email)).slice(before);
    expect(mails.map((m) => m.vars.subject.split(':')[0])).toEqual([
      'Payment started',
      'Payment failed',
    ]);
    expect(events.map((e) => e.payload.kind)).toEqual(['started', 'failed']);

    // Attempts off, sound off: only the "paid" email, and a silent dashboard alert.
    await a.put(W('/payments/alerts')).send({ emailAttempts: false, sound: false });
    events = [];
    const ref2 = await checkout('Fila Cap');
    await pub.post(`/pay/demo/${ref2}`).type('form').send({ action: 'pay' });
    const after = (await emailsTo(owner.email)).slice(before + 2);
    expect(after.map((m) => m.vars.subject.split(':')[0])).toEqual(['Payment received']);
    expect(events.find((e) => e.payload.kind === 'succeeded').payload.sound).toBe(false);
    await a.put(W('/payments/alerts')).send({ emailAttempts: true, sound: true });
  });

  it('calls the owner when a customer pays, and the call can text the customer’s details', async () => {
    // Can't turn calls on usefully without a verified phone: the page says so.
    expect((await a.get(W('/payments/alerts'))).body.calls.ownerPhone).toBeNull();
    const start = await a.post(W('/billing/alerts/phone')).send({ phone: '+2348035550188' });
    await a.post(W('/billing/alerts/phone/verify')).send({ code: start.body.demoCode });
    await a.put(W('/payments/alerts')).send({ call: true, callMinAmount: 2_000_000 });
    expect((await a.get(W('/payments/alerts'))).body.calls.ownerPhone).toBe('+2348035550188');

    // Below the minimum: no call.
    const small = await checkout('Small Item', 500_000);
    await pub.post(`/pay/demo/${small}`).type('form').send({ action: 'pay' });
    expect(
      await db('jobs').where({ name: 'payments.alert.call' }).count({ n: '*' }).first(),
    ).toEqual({ n: 0 });

    const ref = await checkout('Wedding Gown', 5_000_000);
    await pub.post(`/pay/demo/${ref}`).type('form').send({ action: 'pay' });
    await drainJobs();
    const call = await db('billing_outreach')
      .where({ workspace_id: owner.ws.id, kind: 'call', reason: 'payment_received' })
      .first();
    expect(call).toMatchObject({ status: 'calling', to_e164: '+2348035550188' });

    const open = await pub.post(`/voice/billing/${call.public_id}`).type('form').send({
      CallStatus: 'in-progress',
    });
    expect(open.text).toMatch(/<Gather/);
    expect(open.text).toMatch(/Kemi Bello just paid 100,000 naira for order number \d+/);
    expect(open.text).toMatch(/2 Wedding Gown/);
    expect(open.text).toMatch(/0 8 0 3 5 5 5 0 1 2 3/);
    const turn = (said) =>
      pub.post(`/voice/billing/${call.public_id}/turn`).type('form').send({ SpeechResult: said });
    expect((await turn('Sorry, say that again')).text).toMatch(/just paid 100,000 naira/);
    const before = mockOutbox.length;
    const sent = await turn('Yes, text me the details');
    expect(sent.text).toMatch(/sent the details by WhatsApp/);
    expect(sent.text).toMatch(/<Hangup\/>/);
    const msg = mockOutbox.slice(before).find((m) => m.to === '+2348035550188');
    expect(msg.text).toMatch(
      /Kemi Bello just paid ₦100,000 for order #\d+\. Customer's number: 08035550123\./,
    );
    await pub
      .post(`/voice/billing/${call.public_id}/status`)
      .type('form')
      .send({ CallStatus: 'completed', CallDuration: '40' });
    const done = await db('billing_outreach').where({ id: call.id }).first();
    expect(done.summary).toBe('Answered; asked to hear it again, texted the customer’s details.');

    // "Stop calling" on a payment call turns payment calls off for the business.
    const ref2 = await checkout('Second Gown', 5_000_000);
    await pub.post(`/pay/demo/${ref2}`).type('form').send({ action: 'pay' });
    await drainJobs();
    const call2 = await db('billing_outreach')
      .where({ workspace_id: owner.ws.id, kind: 'call', reason: 'payment_received' })
      .whereNot({ id: call.id })
      .first();
    await pub
      .post(`/voice/billing/${call2.public_id}`)
      .type('form')
      .send({ CallStatus: 'in-progress' });
    const stop = await pub
      .post(`/voice/billing/${call2.public_id}/turn`)
      .type('form')
      .send({ SpeechResult: 'Please stop calling me' });
    expect(stop.text).toMatch(/won’t call you about payments again/);
    expect((await a.get(W('/payments/alerts'))).body.settings.call).toBe(false);
  });

  it('skips calls during quiet hours when the owner asked for that', async () => {
    const { placePaymentCall } = await import('../../src/modules/billing/outreach.js');
    await setSetting('billingOutreach', { calls: { quietStart: 0, quietEnd: 23 } });
    const ws = await db('workspaces').where({ id: owner.ws.id }).first();
    const night = new Date('2026-12-06T21:30:00Z'); // 22:30 in Lagos
    await setSetting('billingOutreach', { calls: { quietStart: 20, quietEnd: 8 } });
    expect(
      await placePaymentCall(ws, { workspace: ws.name }, { issueKey: 'pay:quiet-1', now: night }),
    ).toEqual({ skipped: 'quiet_hours' });
    const r = await placePaymentCall(
      ws,
      { workspace: ws.name, customer: 'X', amount: '₦1', what: 'order #1' },
      { issueKey: 'pay:quiet-2', now: night, quiet: false },
    );
    expect(r).toMatchObject({ reason: 'payment_received', status: 'calling' });
    await setSetting('billingOutreach', { calls: { quietStart: 0, quietEnd: 0 } });
  });

  it('sends a test alert (email, alarm and call) from the settings page', async () => {
    await a.put(W('/payments/alerts')).send({ call: true });
    const r = await a.post(W('/payments/alerts/test'));
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ email: 1, realtime: true, call: { status: 'calling' } });
    const mail = (await emailsTo(owner.email)).pop();
    expect(mail.vars.subject).toMatch(/^\[Test\] Payment received: ₦25,000/);
    expect(events[0].payload).toMatchObject({ test: true, loud: true, kind: 'succeeded' });
    expect(spokenMoney(12_345_050, 'USD')).toBe('123,450.5 dollars');
  });
});
