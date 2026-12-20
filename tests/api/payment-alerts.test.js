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
      popup: true,
      sound: true,
      call: false,
      callMinAmount: 0,
      callQuietHours: true,
      callRounds: 2,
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

  it('shows missed payment pop-ups until attended or dismissed, and can be switched off (D-175)', async () => {
    const ref = await checkout('Data bundle');
    await pub.post(`/pay/demo/${ref}`).type('form').send({ action: 'pay' });
    await drainJobs();
    const payment = await db('payments').where({ reference: ref }).first();
    expect(payment.status).toBe('succeeded');
    const missed = await a.get(W('/payments/missed'));
    expect(missed.status).toBe(200);
    const mine = missed.body.payments.find((x) => x.id === payment.public_id);
    expect(mine).toMatchObject({
      loud: true,
      missed: true,
      customer: 'Kemi Bello',
      amount: '₦30,000',
    });

    // A teammate dismissing hides it only for them.
    const agent = await makeUser({ name: 'Shop Agent', workspace: false });
    await db('workspace_members').insert({
      workspace_id: owner.ws.id,
      user_id: agent.user.id,
      role: 'agent',
    });
    const b = await loginAs(agent);
    expect((await b.post(W(`/payments/${payment.public_id}/dismiss`))).status).toBe(200);
    const theirs = (await b.get(W('/payments/missed'))).body.payments;
    expect(theirs.some((x) => x.id === payment.public_id)).toBe(false);
    expect(
      (await a.get(W('/payments/missed'))).body.payments.some((x) => x.id === payment.public_id),
    ).toBe(true);

    // Attending clears it for everyone.
    await a.post(W(`/payments/${payment.public_id}/attend`));
    expect(
      (await a.get(W('/payments/missed'))).body.payments.some((x) => x.id === payment.public_id),
    ).toBe(false);

    // Switched off: a toast instead of the pop-up, and nothing waits for the next visit.
    await a.put(W('/payments/alerts')).send({ popup: false });
    events = [];
    const ref2 = await checkout('Airtime');
    await pub.post(`/pay/demo/${ref2}`).type('form').send({ action: 'pay' });
    await drainJobs();
    expect(events.find((e) => e.payload.kind === 'succeeded').payload.loud).toBe(false);
    expect((await a.get(W('/payments/missed'))).body.payments).toEqual([]);
    await a.put(W('/payments/alerts')).send({ popup: true });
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

  it('rings the team in turn until someone presses 1, then stops', async () => {
    // No verified phones yet: nobody to call.
    expect((await a.get(W('/payments/alerts'))).body.calls.chain).toEqual([]);
    const start = await a.post(W('/billing/alerts/phone')).send({ phone: '+2348035550188' });
    await a.post(W('/billing/alerts/phone/verify')).send({ code: start.body.demoCode });
    // A teammate (admin) verifies their phone and asks to be rung too.
    const tunde = await makeUser({ name: 'Tunde Ade', workspace: false });
    await db('workspace_members').insert({
      workspace_id: owner.ws.id,
      user_id: tunde.user.id,
      role: 'admin',
    });
    const t = await loginAs(tunde);
    const ts = await t.post(W('/billing/alerts/phone')).send({ phone: '+2348035550199' });
    await t.post(W('/billing/alerts/phone/verify')).send({ code: ts.body.demoCode });
    expect((await t.get(W('/payments/alerts'))).body.me).toMatchObject({
      verified: true,
      calls: false,
      canBeCalled: true,
    });
    expect((await t.put(W('/payments/alerts/me')).send({ calls: true })).body.me.calls).toBe(true);
    await a.put(W('/payments/alerts')).send({ call: true, callMinAmount: 2_000_000 });
    const view = (await a.get(W('/payments/alerts'))).body.calls;
    expect(view.chain.map((c) => [c.name, c.role, c.phone])).toEqual([
      ['Alarm Shop', 'owner', '+234 ••• ••• 0188'],
      ['Tunde Ade', 'admin', '+234 ••• ••• 0199'],
    ]);

    // Below the minimum: no call.
    const small = await checkout('Small Item', 500_000);
    await pub.post(`/pay/demo/${small}`).type('form').send({ action: 'pay' });
    expect(
      Number((await db('jobs').where({ name: 'payments.alert.call' }).count({ n: '*' }).first()).n),
    ).toBe(0);

    const calls = () =>
      db('billing_outreach')
        .where({ workspace_id: owner.ws.id, kind: 'call', reason: 'payment_received' })
        .orderBy('id');
    const status = (row, CallStatus, CallDuration = '0') =>
      pub
        .post(`/voice/billing/${row.public_id}/status`)
        .type('form')
        .send({ CallStatus, CallDuration });
    const turn = (row, body) =>
      pub.post(`/voice/billing/${row.public_id}/turn`).type('form').send(body);

    const ref = await checkout('Wedding Gown', 5_000_000);
    await pub.post(`/pay/demo/${ref}`).type('form').send({ action: 'pay' });
    await drainJobs();
    let list = await calls();
    expect(list.map((c) => c.to_e164)).toEqual(['+2348035550188']); // the owner first
    // The owner doesn't pick up: Tunde is rung straight away.
    await status(list[0], 'no-answer');
    await drainJobs();
    list = await calls();
    expect(list.map((c) => c.to_e164)).toEqual(['+2348035550188', '+2348035550199']);
    const open = await pub.post(`/voice/billing/${list[1].public_id}`).type('form').send({
      CallStatus: 'in-progress',
    });
    expect(open.text).toMatch(/<Gather[^>]*input="dtmf speech"[^>]*numDigits="1"/);
    expect(open.text).toMatch(/Hello Tunde/);
    expect(open.text).toMatch(/Kemi Bello just paid 100,000 naira for order number \d+/);
    expect(open.text).toMatch(/2 Wedding Gown/);
    expect(open.text).toMatch(/0 8 0 3 5 5 5 0 1 2 3/);
    expect(open.text).toMatch(/Press 1, or say I’m on it/);
    expect((await turn(list[1], { Digits: '2' })).text).toMatch(/just paid 100,000 naira/);
    const before = mockOutbox.length;
    const ok = await turn(list[1], { Digits: '1' });
    expect(ok.text).toMatch(/Thank you, Tunde\. I’ve told your team you’re attending/);
    expect(ok.text).toMatch(/<Hangup\/>/);
    const msg = mockOutbox.slice(before).find((m) => m.to === '+2348035550199');
    expect(msg.text).toMatch(
      /Kemi Bello just paid ₦100,000 for order #\d+\. Customer's number: 08035550123\./,
    );
    const attended = events.find((e) => e.event === 'payment.attended');
    expect(attended.payload).toMatchObject({ by: 'Tunde Ade' });
    const pay = await db('payments').where({ reference: ref }).first();
    expect(pay.attended_by).toBe(tunde.user.id);
    await status(list[1], 'completed', '35');
    await drainJobs();
    expect(await calls()).toHaveLength(2); // nobody else is rung
    const done = await db('billing_outreach').where({ id: list[1].id }).first();
    expect(done.summary).toBe(
      'Answered; asked to hear it again, confirmed they’re attending to the customer, texted the customer’s details.',
    );

    // Nobody can attend: two rounds (owner, Tunde, owner again after a pause, Tunde), then a text.
    const ref2 = await checkout('Second Gown', 5_000_000);
    await pub.post(`/pay/demo/${ref2}`).type('form').send({ action: 'pay' });
    await drainJobs();
    let chain2 = (await calls()).slice(2);
    await pub
      .post(`/voice/billing/${chain2[0].public_id}`)
      .type('form')
      .send({ CallStatus: 'in-progress' });
    expect(
      (await turn(chain2[0], { SpeechResult: 'I can’t right now, I’m driving' })).text,
    ).toMatch(/ring someone else/);
    await status(chain2[0], 'completed', '20');
    await drainJobs();
    chain2 = (await calls()).slice(2);
    expect(chain2.map((c) => c.to_e164)).toEqual(['+2348035550188', '+2348035550199']);
    await status(chain2[1], 'no-answer');
    // Round two starts with the owner again, after the retry pause.
    const next = await db('jobs')
      .where({ name: 'payments.alert.call.next', status: 'pending' })
      .orderBy('id', 'desc')
      .first();
    expect(new Date(next.run_at).getTime()).toBeGreaterThan(Date.now() + 60_000);
    await db('jobs')
      .where({ id: next.id })
      .update({ run_at: new Date(Date.now() - 1000) });
    await drainJobs();
    chain2 = (await calls()).slice(2);
    expect(chain2).toHaveLength(3);
    await status(chain2[2], 'no-answer');
    await drainJobs();
    chain2 = (await calls()).slice(2);
    expect(chain2.map((c) => c.to_e164)).toEqual([
      '+2348035550188',
      '+2348035550199',
      '+2348035550188',
      '+2348035550199',
    ]);
    const textsBefore = await db('billing_outreach')
      .where({ workspace_id: owner.ws.id, reason: 'payment_received', to_e164: '+2348035550188' })
      .whereNot('kind', 'call')
      .count({ n: '*' })
      .first();
    await status(chain2[3], 'no-answer');
    await drainJobs();
    expect(await calls()).toHaveLength(6); // no fifth call for this payment
    const texts = await db('billing_outreach')
      .where({ workspace_id: owner.ws.id, reason: 'payment_received', to_e164: '+2348035550188' })
      .whereNot('kind', 'call');
    expect(texts.length).toBe(Number(textsBefore.n) + 1);

    // Someone clicks "Attend to customer" in the dashboard: the chain stops.
    const ref3 = await checkout('Third Gown', 5_000_000);
    await pub.post(`/pay/demo/${ref3}`).type('form').send({ action: 'pay' });
    await drainJobs();
    const p3 = await db('payments').where({ reference: ref3 }).first();
    const att = await t.post(W(`/payments/${p3.public_id}/attend`));
    expect(att.body).toMatchObject({ attended: true, by: 'Tunde Ade', mine: true });
    expect((await a.post(W(`/payments/${p3.public_id}/attend`))).body).toMatchObject({
      by: 'Tunde Ade',
      mine: false,
      already: true,
    });
    const third = (await calls()).slice(6);
    expect(third).toHaveLength(1);
    await status(third[0], 'no-answer');
    await drainJobs();
    expect(await calls()).toHaveLength(7);

    // "Stop calling" on a payment call opts that person out.
    const ref4 = await checkout('Fourth Gown', 5_000_000);
    await pub.post(`/pay/demo/${ref4}`).type('form').send({ action: 'pay' });
    await drainJobs();
    const fourth = (await calls()).slice(7);
    await pub
      .post(`/voice/billing/${fourth[0].public_id}`)
      .type('form')
      .send({ CallStatus: 'in-progress' });
    expect((await turn(fourth[0], { SpeechResult: 'Please stop calling me' })).text).toMatch(
      /won’t call you about payments again/,
    );
    expect((await a.get(W('/payments/alerts'))).body.calls.chain.map((c) => c.name)).toEqual([
      'Tunde Ade',
    ]);
    expect((await a.get(W('/payments/alerts'))).body.me.calls).toBe(false);
    await a.put(W('/payments/alerts/me')).send({ calls: true });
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
    // Owner and the admin added above.
    expect(r.body).toMatchObject({ email: 2, realtime: true, call: { status: 'calling' } });
    const mail = (await emailsTo(owner.email)).pop();
    expect(mail.vars.subject).toMatch(/^\[Test\] Payment received: ₦25,000/);
    expect(events[0].payload).toMatchObject({ test: true, loud: true, kind: 'succeeded' });
    expect(spokenMoney(12_345_050, 'USD')).toBe('123,450.5 dollars');
  });
});
