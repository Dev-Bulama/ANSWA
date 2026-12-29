/**
 * SMS sending agent (D-214): yearly Growth/Pro only, chunked lists, preflight, pacing inside sending hours,
 * opt-outs, slow-down and pause on failures, receipts, milestones, and the page-count audit fix.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeUser, loginAs, db } from '../helpers/index.js';
import { setChannelDriverFactory } from '../../src/adapters/channels/index.js';
import { newPublicId } from '../../src/lib/ids.js';
import { counter, monthKey } from '../../src/modules/ai/metering.js';
import * as agent from '../../src/modules/messaging/sms-agent.js';
import { smsSegments } from '../../src/modules/campaigns/personalize.js';

// 10:00 in Lagos (UTC+1) on a weekday: inside the 08:00-20:00 window.
const MORNING = new Date('2027-03-03T09:00:00Z');
const NIGHT = new Date('2027-03-03T22:30:00Z');

let failNext = 0;
const sent = [];

async function yearly(ws, code) {
  await db('plans')
    .where({ code })
    .first('id')
    .then(async (p) => {
      const sub = await db('subscriptions').where({ workspace_id: ws.id }).first();
      if (sub)
        await db('subscriptions')
          .where({ id: sub.id })
          .update({ interval: 'yearly', plan_id: p.id, status: 'active' });
      else
        await db('subscriptions').insert({
          workspace_id: ws.id,
          plan_id: p.id,
          interval: 'yearly',
          status: 'active',
          currency: 'NGN',
        });
    });
}

describe('SMS sending agent (D-214)', () => {
  let a;
  let wsRow;
  let blastId;
  const W = (p) => `/api/w/${wsRow.public_id}${p}`;

  beforeAll(async () => {
    setChannelDriverFactory(() => ({
      async send({ to, text }) {
        if (failNext > 0) {
          failNext -= 1;
          const err = new Error('Invalid number');
          err.permanent = true;
          throw err;
        }
        sent.push({ to, text });
        return { externalId: `ext-${sent.length}` };
      },
    }));
    const owner = await makeUser({ name: 'Blast Owner', plan: 'growth' });
    a = await loginAs(owner);
    wsRow = await db('workspaces').where({ id: owner.ws.id }).first();
    await db('workspaces')
      .where({ id: wsRow.id })
      .update({ country: 'NG', timezone: 'Africa/Lagos' });
    wsRow = await db('workspaces').where({ id: wsRow.id }).first();
    await db('channels').insert({
      public_id: newPublicId(),
      workspace_id: wsRow.id,
      type: 'sms',
      provider: 'twilio',
      name: 'Shop SMS',
      status: 'active',
    });
  });
  afterAll(() => setChannelDriverFactory(null));

  it('is only for yearly Growth and Pro', async () => {
    expect((await a.get(W('/billing'))).status).toBe(200);
    let r = await a.post(W('/sms/blasts')).send({ name: 'Promo', message: 'Hi' });
    expect(r.status).toBe(402);
    expect(r.body.error.message).toMatch(/yearly Growth and Pro/);
    await yearly(wsRow, 'growth');
    r = await a.get(W('/sms/blasts'));
    expect(r.body.allowance).toMatchObject({ included: true, limit: 2_000_000, used: 0 });
    r = await a.post(W('/sms/blasts')).send({
      name: 'Easter promo',
      message: 'Hello {name}, Easter sale: 20% off all cakes till Sunday. Order: https://x.ng/c',
      perMinute: 3,
    });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    blastId = r.body.blast.id;
    expect(r.body.blast).toMatchObject({ status: 'draft', perMinute: 10, optOutLine: true });
  });

  it('takes the list in pieces, dropping duplicates and bad lines', async () => {
    let r = await a
      .post(W(`/sms/blasts/${blastId}/numbers`))
      .set('Content-Type', 'text/plain')
      .send('phone,name\n08031230001,Ada Obi\n08031230002\n+2348031230001,Again\nnot a number\n');
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toEqual({ added: 2, duplicates: 0, invalid: 1, total: 2 });
    const lines = Array.from({ length: 30 }, (_, i) => `0803124${String(i).padStart(4, '0')}`);
    r = await a
      .post(W(`/sms/blasts/${blastId}/numbers`))
      .set('Content-Type', 'text/plain')
      .send(`${lines.join('\n')}\n08031230002`);
    expect(r.body).toMatchObject({ added: 30, duplicates: 1, total: 32 });
    // Somebody said STOP before: counted in the check, skipped when sending.
    await db('dnc_entries').insert({
      public_id: newPublicId(),
      workspace_id: wsRow.id,
      kind: 'phone',
      value: '+2348031240005',
      source: 'manual',
    });
    r = await a.get(W(`/sms/blasts/${blastId}/check`));
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ numbers: 32, optedOut: 1, pages: 1, ready: true });
    expect(r.body.sample).toMatch(/^Hello Oluwaseun, Easter sale.*Reply STOP to opt out\.$/);
  });

  it('starts only with consent, counts the numbers once, and paces itself in sending hours', async () => {
    let r = await a.post(W(`/sms/blasts/${blastId}/start`)).send({});
    expect(r.status).toBe(422);
    r = await a.post(W(`/sms/blasts/${blastId}/start`)).send({ consent: true });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.blast.status).toBe('running');
    expect(await counter(wsRow.id, monthKey(), 'sms_blast_numbers')).toBe(32);
    const b = await db('sms_blasts').where({ public_id: blastId }).first();

    // At night nothing goes.
    expect(await agent.runBatch(b.id, NIGHT)).toMatchObject({ skipped: 'outside sending hours' });
    expect(sent).toHaveLength(0);

    // A morning batch: 10 a minute, the opted-out number skipped, names filled in.
    let out = await agent.runBatch(b.id, MORNING);
    expect(out).toMatchObject({ sent: 9, failed: 0, skipped: 1 });
    expect(sent[0]).toEqual({
      to: '+2348031230001',
      text: 'Hello Ada, Easter sale: 20% off all cakes till Sunday. Order: https://x.ng/c Reply STOP to opt out.',
    });
    expect(sent[1].text).toMatch(/^Hello, Easter sale/);

    // Many failures: the agent slows down, then pauses and tells the owner.
    failNext = 5;
    out = await agent.runBatch(b.id, MORNING);
    expect(out.failed).toBe(5);
    let row = await db('sms_blasts').where({ id: b.id }).first();
    expect(row.status).toBe('running');
    expect(JSON.stringify(row.log)).toMatch(/already at the slowest pace \(10\/min\)/);

    // Receipts update the rows.
    const one = await db('sms_blast_recipients').where({ blast_id: b.id, status: 'sent' }).first();
    expect(
      await agent.recordReceipt(
        { workspace_id: wsRow.id },
        { externalId: one.external_id, status: 'delivered' },
      ),
    ).toBe(true);
    expect((await db('sms_blast_recipients').where({ id: one.id }).first()).status).toBe(
      'delivered',
    );

    // Milestones: 20 of 32 done = 62% → the 25% and 50% notes (the latest one).
    row = await db('sms_blasts').where({ id: b.id }).first();
    expect(row.milestone).toBe(50);
    const notes = await db('notifications').where({ workspace_id: wsRow.id, type: 'sms_agent' });
    expect(notes.some((n) => /50% done/.test(n.title))).toBe(true);

    // Pause and resume by hand; resuming doesn't count the numbers again.
    r = await a.post(W(`/sms/blasts/${blastId}/action`)).send({ action: 'pause' });
    expect(r.body.blast.status).toBe('paused');
    expect((await agent.runBatch(b.id, MORNING)).skipped).toBe('not running');
    r = await a.post(W(`/sms/blasts/${blastId}/action`)).send({ action: 'resume' });
    expect(r.body.blast.status).toBe('running');
    expect(await counter(wsRow.id, monthKey(), 'sms_blast_numbers')).toBe(32);

    // Finish: the rest goes out, the STOP number is skipped, the owner gets a report.
    for (let i = 0; i < 3; i++) await agent.runBatch(b.id, MORNING);
    row = await db('sms_blasts').where({ id: b.id }).first();
    expect(row.status).toBe('finished');
    const s = await agent.statsOf(row);
    expect(s).toMatchObject({ total: 32, skipped: 1, failed: 5, pending: 0 });
    expect(s.sent + s.delivered).toBe(26);
    expect(sent.some((x) => x.to === '+2348031240005')).toBe(false);
    r = await a.get(W(`/sms/blasts/${blastId}/failed.csv`));
    expect(r.text.split('\n')).toHaveLength(7);
    expect(r.text).toContain('Opted out');
    r = await a.get(W(`/sms/blasts/${blastId}`));
    expect(r.body.blast.log[0].text).toMatch(/^Finished: 26 of 32 sent/);
  });

  it('pauses a send when most texts fail', async () => {
    const r = await a
      .post(W('/sms/blasts'))
      .send({ name: 'Bad list', message: 'Hi there, visit x.ng' });
    const id = r.body.blast.id;
    const lines = Array.from({ length: 25 }, (_, i) => `0803125${String(i).padStart(4, '0')}`);
    await a
      .post(W(`/sms/blasts/${id}/numbers`))
      .set('Content-Type', 'text/plain')
      .send(lines.join('\n'));
    await a.patch(W(`/sms/blasts/${id}`)).send({ perMinute: 25 });
    expect((await a.post(W(`/sms/blasts/${id}/start`)).send({ consent: true })).status).toBe(200);
    failNext = 25;
    const b = await db('sms_blasts').where({ public_id: id }).first();
    await agent.runBatch(b.id, MORNING);
    const row = await db('sms_blasts').where({ id: b.id }).first();
    expect(row.status).toBe('paused');
    expect(row.pause_reason).toMatch(/100% of the last 25 texts failed \(“Invalid number”\)/);
    expect(await counter(wsRow.id, monthKey(), 'sms_blast_numbers')).toBe(57);
  });

  it('paces to a finish time and refuses more than the month allows', async () => {
    const b = { window_start: '08:00', window_end: '20:00', per_minute: 10, finish_by: null };
    const cfg = { minPerMinute: 10, maxPerMinute: 600 };
    // 2 hours of sending left today, 7,200 to go → 60 a minute.
    const now = new Date('2027-03-03T17:00:00Z'); // 18:00 Lagos
    const pace = agent.paceFor(
      { ...b, finish_by: new Date('2027-03-03T20:00:00Z') },
      wsRow,
      cfg,
      7200,
      now,
    );
    expect(pace).toBe(60);
    // At 10 a minute, 7,200 numbers end the next day (120 minutes today, 600 tomorrow from 08:00).
    const end = agent.estimateFinish(b, wsRow, 7200, 10, now);
    expect(end.toISOString()).toBe('2027-03-04T17:00:00.000Z');

    await db('usage_counters')
      .where({ workspace_id: wsRow.id, period: monthKey(), metric: 'sms_blast_numbers' })
      .update({ value: 1_999_990 });
    const r = await a.post(W('/sms/blasts')).send({ name: 'Too big', message: 'Hi, call 0803' });
    const id = r.body.blast.id;
    const lines = Array.from({ length: 20 }, (_, i) => `0803126${String(i).padStart(4, '0')}`);
    await a
      .post(W(`/sms/blasts/${id}/numbers`))
      .set('Content-Type', 'text/plain')
      .send(lines.join('\n'));
    const s = await a.post(W(`/sms/blasts/${id}/start`)).send({ consent: true });
    expect(s.status).toBe(402);
    expect(s.body.error.code).toBe('PLAN_LIMIT');
  });

  it('suggests cheaper, clearer wording without AI and counts pages like the networks do', async () => {
    const r = await a
      .post(W('/sms/blasts/improve'))
      .send({ message: 'Big sale!!! ₦5,000 off – “today” only 🎉' });
    expect(r.status).toBe(200);
    expect(r.body.suggestions[0].text).toBe('Big sale!!! N5,000 off - "today" only');
    expect(r.body.suggestions[0].pages).toBe(1);
    expect(agent.costlyChars('₦5,000 🎉')).toEqual(['₦', '🎉']);
    // Audit: a naira sign makes pages 70 characters, not 160.
    expect(smsSegments(`₦${'a'.repeat(80)}`)).toBe(2);
    expect(smsSegments('a'.repeat(160))).toBe(1);
  });
});
