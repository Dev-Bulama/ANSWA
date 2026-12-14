import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { makeUser, loginAs, getApp, db } from '../helpers/index.js';
import { setSetting } from '../../src/modules/platform/settings.service.js';
import { SETTING_DEFAULTS } from '../../src/config/defaults.js';
import { runRenewals } from '../../src/modules/billing/service.js';
import { quietUntil, smsText } from '../../src/modules/billing/outreach.js';
import { mockOutbox } from '../../src/adapters/channels/mock.js';

const DAY = 86400_000;
const json = (v) => (typeof v === 'string' ? JSON.parse(v) : v);

describe('billing reminders and AI billing calls', () => {
  let pub;
  beforeAll(async () => {
    pub = request(await getApp());
    // Quiet hours off so the test doesn't depend on the clock (checked separately below).
    await setSetting('billingOutreach', { calls: { quietStart: 0, quietEnd: 0 } });
  });
  afterAll(async () => {
    await setSetting('billingOutreach', SETTING_DEFAULTS.billingOutreach);
  });

  async function setup(name) {
    const owner = await makeUser({ name, plan: 'growth' });
    const a = await loginAs(owner);
    const W = (p) => `/api/w/${owner.ws.public_id}${p}`;
    await a.get(W('/billing')); // creates the subscription row
    return { owner, a, W };
  }
  async function verifyPhone(a, W, phone = '0803 555 0142') {
    const start = await a.post(W('/billing/alerts/phone')).send({ phone });
    expect(start.status).toBe(200);
    expect(start.body.demoCode).toMatch(/^\d{6}$/);
    const wrong = await a
      .post(W('/billing/alerts/phone/verify'))
      .send({ code: '000000' === start.body.demoCode ? '111111' : '000000' });
    expect(wrong.status).toBe(422);
    const ok = await a.post(W('/billing/alerts/phone/verify')).send({ code: start.body.demoCode });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ phone: start.body.phone, verified: true, isOwner: true });
    return ok.body;
  }
  const rows = (wsId) => db('billing_outreach').where({ workspace_id: wsId }).orderBy('id');

  it('verifies the owner’s phone and only texts verified numbers', async () => {
    const { owner, a, W } = await setup('Alert Shop');
    // Trial ending in 3 days, no phone yet: in-app notification only.
    await db('subscriptions')
      .where({ workspace_id: owner.ws.id })
      .update({ status: 'trialing', trial_end: new Date(Date.now() + 3 * DAY) });
    await runRenewals();
    expect(await rows(owner.ws.id)).toHaveLength(0);
    const note = await db('notifications')
      .where({ user_id: owner.user.id, type: 'billing' })
      .orderBy('id', 'desc')
      .first();
    expect(note.title).toMatch(/free trial ends on/);

    const state = await verifyPhone(a, W);
    expect(state.prefs).toMatchObject({ sms: true, whatsapp: true, calls: true });
    // Next reminder (a different date): WhatsApp from the platform sender.
    await db('subscriptions')
      .where({ workspace_id: owner.ws.id })
      .update({ trial_end: new Date(Date.now() + 3 * DAY + 3600_000) });
    await db('billing_events').where('event_id', 'like', `remind:%`).delete();
    const before = mockOutbox.length;
    await runRenewals();
    const [msg] = await rows(owner.ws.id);
    expect(msg).toMatchObject({ reason: 'trial_ending', kind: 'whatsapp', status: 'sent' });
    const sent = mockOutbox.slice(before).find((m) => m.to === '+2348035550142');
    expect(sent.template.name).toBe('billing_trial_ending');
    expect(sent.template.components[0].parameters[0].text).toBe(owner.ws.name);
    // The owner prefers SMS only.
    await a.put(W('/billing/alerts')).send({ whatsapp: false });
    const { sendAlert } = await import('../../src/modules/billing/outreach.js');
    const ws = await db('workspaces').where({ id: owner.ws.id }).first();
    const sms = await sendAlert(
      ws,
      'renewal_reminder',
      {
        workspace: ws.name,
        plan: 'Growth',
        date: '2026-12-20',
        total: '₦35,000',
        url: 'https://x',
      },
      { issueKey: 'test:sms' },
    );
    expect(sms).toMatchObject({ kind: 'sms', status: 'sent' });
    expect(sms.summary).toMatch(/renews on 2026-12-20 \(₦35,000\)/);
    // Sent once per problem.
    expect(await sendAlert(ws, 'renewal_reminder', {}, { issueKey: 'test:sms' })).toEqual({
      skipped: 'duplicate',
    });
    expect(
      smsText('trial_ending', { brand: 'X', workspace: 'A', plan: 'P', date: 'd', url: 'u' }),
    ).toMatch(/free trial of P for A ends on d/);
  });

  it('texts and calls on a failed renewal; the call sends the pay link, answers questions and logs a summary', async () => {
    const { owner, a, W } = await setup('Call Shop');
    await verifyPhone(a, W, '+2348035550177');
    const start = await a.post(W('/billing/change')).send({ planCode: 'growth' });
    const path = new URL(start.body.url).pathname;
    const post = await pub.post(path).type('form').send({ action: 'pay_decline_later' });
    await pub.get(post.headers.location);
    await db('subscriptions')
      .where({ workspace_id: owner.ws.id })
      .update({ current_period_end: new Date(Date.now() - 1000) });
    await runRenewals();

    const list = await rows(owner.ws.id);
    const text = list.find((r) => r.kind !== 'call');
    const call = list.find((r) => r.kind === 'call');
    expect(text).toMatchObject({ reason: 'payment_failed', status: 'sent' });
    expect(call).toMatchObject({
      reason: 'payment_failed',
      status: 'calling',
      to_e164: '+2348035550177',
    });

    // The owner answers.
    const open = await pub
      .post(`/voice/billing/${call.public_id}`)
      .type('form')
      .send({ CallStatus: 'in-progress' });
    expect(open.status).toBe(200);
    expect(open.text).toMatch(/<Gather/);
    expect(open.text).toMatch(/payment of .* didn’t go through/);
    const turn = (said) =>
      pub.post(`/voice/billing/${call.public_id}/turn`).type('form').send({ SpeechResult: said });
    expect((await turn('How much is it?')).text).toMatch(/amount due is/);
    const before = mockOutbox.length;
    expect((await turn('Yes please send it')).text).toMatch(/sent the link by WhatsApp/);
    expect(mockOutbox.slice(before).some((m) => m.to === '+2348035550177')).toBe(true);
    const bye = await turn('No thanks, bye');
    expect(bye.text).toMatch(/<Hangup\/>/);
    await pub
      .post(`/voice/billing/${call.public_id}/status`)
      .type('form')
      .send({ CallStatus: 'completed', CallDuration: '75' });
    const done = await db('billing_outreach').where({ id: call.id }).first();
    expect(done.status).toBe('completed');
    expect(done.summary).toBe('Answered; asked about the amount, sent the payment link.');
    expect(Number(done.cost_minor)).toBe(2 * 3000);
    expect(json(done.transcript).length).toBeGreaterThan(4);

    // Day before grace ends: second (and last) call for this invoice.
    await db('subscriptions')
      .where({ workspace_id: owner.ws.id })
      .update({ grace_until: new Date(Date.now() + 12 * 3600_000), next_attempt_at: null });
    await runRenewals();
    const calls = (await rows(owner.ws.id)).filter((r) => r.kind === 'call');
    expect(calls.map((c) => c.reason)).toEqual(['payment_failed', 'grace_ending']);
    // Nobody answers: a text goes instead.
    await pub
      .post(`/voice/billing/${calls[1].public_id}/status`)
      .type('form')
      .send({ CallStatus: 'no-answer', CallDuration: '0' });
    const missed = await db('billing_outreach').where({ id: calls[1].id }).first();
    expect(missed).toMatchObject({ status: 'no_answer', summary: 'Not answered.' });
    expect(Number(missed.cost_minor)).toBe(0);
    expect(
      (await rows(owner.ws.id)).filter((r) => r.reason === 'grace_ending' && r.kind !== 'call'),
    ).toHaveLength(1);
    // A third trigger for the same invoice doesn't call again (max 2 per problem).
    const { placeCall } = await import('../../src/modules/billing/outreach.js');
    const ws = await db('workspaces').where({ id: owner.ws.id }).first();
    const inv = await db('invoices').where({ workspace_id: ws.id, status: 'open' }).first();
    expect(await placeCall(ws, 'grace_ending', {}, { issueKey: `invoice:${inv.id}` })).toEqual({
      skipped: 'max_calls',
    });

    // Admin sees the log and this month's spend.
    const staff = await makeUser({ platformRole: 'admin', workspace: false, twoFactor: true });
    const admin = await loginAs(staff);
    const log = await admin.get('/api/admin/billing/outreach');
    expect(log.status).toBe(200);
    expect(log.body.items.some((i) => i.summary?.startsWith('Answered'))).toBe(true);
    expect(log.body.month.find((m) => m.kind === 'call').count).toBeGreaterThanOrEqual(2);
    expect(log.body.items[0].to).toMatch(/^…\d{4}$/);
    expect(log.body.available).toMatchObject({
      sms: true,
      whatsapp: true,
      calls: true,
      demo: true,
    });
    expect(
      (
        await admin
          .post('/api/admin/billing/outreach/test')
          .send({ kind: 'sms', to: '+2348035550199' })
      ).body,
    ).toEqual({ ok: true, demo: true });
  });

  it('respects “stop calling”, the owner’s switches and quiet hours', async () => {
    const { owner, a, W } = await setup('Quiet Shop');
    await verifyPhone(a, W, '+2348035550188');
    const { placeCall, callTurn } = await import('../../src/modules/billing/outreach.js');
    const ws = await db('workspaces').where({ id: owner.ws.id }).first();
    const vars = {
      workspace: ws.name,
      plan: 'Growth',
      total: '₦35,000',
      graceUntil: '2026-12-09',
      url: 'https://x/pay',
    };
    const row = await placeCall(ws, 'payment_failed', vars, { issueKey: 'test:stop' });
    const r = await callTurn(row, 'Please stop calling me');
    expect(r.action).toBe('hangup');
    const u = await db('users').where({ id: owner.user.id }).first();
    expect(json(u.billing_alerts).calls).toBe(false);
    expect(await placeCall(ws, 'payment_failed', vars, { issueKey: 'test:stop2' })).toEqual({
      skipped: 'owner_opted_out',
    });
    // Quiet hours (20:00–08:00 Lagos): 23:00 Lagos is quiet until 08:05 next morning.
    const cfg = { calls: { quietStart: 20, quietEnd: 8 } };
    const night = new Date('2026-12-02T22:00:00Z'); // 23:00 in Lagos
    expect(quietUntil(cfg, 'Africa/Lagos', night).toISOString()).toBe('2026-12-03T07:05:00.000Z');
    expect(quietUntil(cfg, 'Africa/Lagos', new Date('2026-12-02T11:00:00Z'))).toBeNull();
    expect(quietUntil(cfg, 'Africa/Lagos', new Date('2026-12-03T05:00:00Z')).toISOString()).toBe(
      '2026-12-03T07:05:00.000Z',
    );
  });
});
