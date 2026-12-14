/** D-136: the monthly "what we earned you" report. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeUser, loginAs, db, lastEmailTo } from '../helpers/index.js';
import { newPublicId } from '../../src/lib/ids.js';
import { setSetting } from '../../src/modules/platform/settings.service.js';
import { SETTING_DEFAULTS } from '../../src/config/defaults.js';
import { mockOutbox } from '../../src/adapters/channels/mock.js';
import {
  computeEarnings,
  monthBounds,
  previousMonth,
  reportDue,
  runMonthly,
} from '../../src/modules/analytics/earnings.js';

const json = (v) => (typeof v === 'string' ? JSON.parse(v) : v);

describe('monthly earnings report', () => {
  let owner;
  let a;
  let ws;
  const W = (p) => `/api/w/${owner.ws.public_id}${p}`;

  beforeAll(async () => {
    await setSetting('billingOutreach', { calls: { quietStart: 0, quietEnd: 0 } });
    owner = await makeUser({ name: 'Mama Put Kitchen', plan: 'growth' });
    a = await loginAs(owner);
    await a.get(W('/billing'));
    const start = await a.post(W('/billing/alerts/phone')).send({ phone: '+2348035550777' });
    await a.post(W('/billing/alerts/phone/verify')).send({ code: start.body.demoCode });
    await db('workspaces')
      .where({ id: owner.ws.id })
      .update({ timezone: 'Africa/Lagos', currency: 'NGN' });
    ws = await db('workspaces').where({ id: owner.ws.id }).first();

    // November 2026: a late-night chat that became a ₦12,500 order, an AI reply, a walk-in order.
    const night = new Date('2026-11-10T22:30:00Z'); // 23:30 in Lagos
    const [contactId] = await db('contacts').insert({
      public_id: newPublicId(),
      workspace_id: ws.id,
      name: 'Ada',
      created_at: night,
    });
    const [channelId] = await db('channels').insert({
      public_id: newPublicId(),
      workspace_id: ws.id,
      type: 'web',
      provider: 'web',
      name: 'Website',
      status: 'active',
    });
    const [convId] = await db('conversations').insert({
      public_id: newPublicId(),
      workspace_id: ws.id,
      channel_id: channelId,
      contact_id: contactId,
      status: 'closed',
      last_message_at: night,
      created_at: night,
    });
    await db('messages').insert({
      public_id: newPublicId(),
      workspace_id: ws.id,
      conversation_id: convId,
      direction: 'out',
      sender: 'bot',
      type: 'text',
      body: 'Jollof and chicken is ₦12,500.',
      created_at: night,
    });
    let n = 1;
    for (const [total, conv] of [
      [1250000, convId],
      [300000, null],
    ])
      await db('orders').insert({
        public_id: newPublicId(),
        workspace_id: ws.id,
        number: n++,
        token: newPublicId().toLowerCase(),
        channel: conv ? 'whatsapp' : 'dashboard',
        conversation_id: conv,
        status: 'completed',
        payment_status: 'paid',
        fulfilment: 'none',
        subtotal: total,
        discount: 0,
        delivery_fee: 0,
        total,
        currency: 'NGN',
        paid_at: night,
        created_at: night,
      });
  });
  afterAll(async () => {
    await setSetting('billingOutreach', SETTING_DEFAULTS.billingOutreach);
  });

  it('knows which month to report and when', () => {
    expect(monthBounds('2026-11').from.toISOString()).toBe('2026-11-01T00:00:00.000Z');
    expect(previousMonth(new Date('2027-01-01T08:30:00Z'), 'Africa/Lagos')).toBe('2026-12');
    expect(reportDue({ timezone: 'Africa/Lagos' }, new Date('2026-12-01T07:30:00Z'))).toBe(false);
    expect(reportDue({ timezone: 'Africa/Lagos' }, new Date('2026-12-01T08:30:00Z'))).toBe(true);
    expect(reportDue({ timezone: 'Africa/Lagos' }, new Date('2026-12-04T08:30:00Z'))).toBe(false);
  });

  it('counts money that came in through the AI separately from other sales', async () => {
    const d = await computeEarnings(ws, '2026-11');
    expect(d).toMatchObject({
      earned: 1250000,
      orders: 1,
      allOrders: 2,
      revenue: 1550000,
      conversations: 1,
      aiHandled: 1,
      aiRate: 100,
      aiReplies: 1,
      afterHours: 1,
      leads: 1,
    });
    expect(d.earnedFormatted).toMatch(/12,500/);
  });

  it('sends the report on the 1st by email and text, once', async () => {
    const before = mockOutbox.length;
    await runMonthly(new Date('2026-12-01T08:30:00Z'));
    const row = await db('earnings_reports')
      .where({ workspace_id: ws.id, month: '2026-11' })
      .first();
    expect(row.sent_at).toBeTruthy();
    expect(row.sent_via).toMatch(/email/);
    expect(json(row.data).earned).toBe(1250000);
    const mail = await lastEmailTo(owner.user.email);
    expect(mail.template).toBe('monthly_earnings');
    expect(mail.vars.month).toBe('November 2026');
    expect(mail.vars.details).toMatch(/brought Mama Put Kitchen[^<]* ₦12,500 in November 2026/);
    const text = mockOutbox.slice(before).find((m) => m.to === '+2348035550777');
    expect(text.text).toMatch(
      /Mama Put Kitchen[^:]* in November 2026: ₦12,500 in through the AI, 1 customer served, 1 new lead/,
    );

    await runMonthly(new Date('2026-12-02T08:30:00Z'));
    expect(mockOutbox.slice(before).filter((m) => m.to === '+2348035550777')).toHaveLength(1);

    const r = await a.get(W('/analytics/earnings'));
    expect(r.status).toBe(200);
    expect(r.body.reports[0]).toMatchObject({ month: '2026-11', earned: 1250000 });
    expect(r.body.current.partial).toBe(true);

    const off = await a.put(W('/analytics/digest')).send({ monthlyReport: false });
    expect(off.body.digest.monthlyReport).toBe(false);
  });
});
