import crypto from 'node:crypto';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { makeUser, loginAs, drainJobs, getApp, db } from '../helpers/index.js';
import { setProviderFetch } from '../../src/adapters/http.js';
import { setSecret } from '../../src/modules/platform/settings.service.js';
import { setVoiceDriverFactory, mockVoiceDriver } from '../../src/adapters/voice/index.js';
import { twilioSignature, verifyTwilioSignature } from '../../src/adapters/channels/twilio.js';
import { processLead } from '../../src/modules/receptionist/leads.js';
import { quietUntil, recipientTimezone } from '../../src/modules/receptionist/compliance.js';
import { heuristicAnalysis } from '../../src/modules/receptionist/calls.js';
import { pickSlot, shouldTransfer } from '../../src/modules/receptionist/tools.js';
import { speakable } from '../../src/modules/receptionist/twiml.js';
import {
  isFiller,
  isGoodbye,
  looksIncomplete,
  nameFrom,
  searchTextFor,
  wantsBooking,
} from '../../src/modules/receptionist/understanding.js';
import { env } from '../../src/config/env.js';

const ALL_WEEK = Object.fromEntries(
  ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map((d) => [d, [['00:00', '23:59']]]),
);
const ok = (json) =>
  new Response(JSON.stringify(json), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });

async function runJobs(rounds = 2) {
  for (let i = 0; i < rounds; i++) {
    await db('jobs')
      .where({ status: 'pending' })
      .update({ run_at: new Date(Date.now() - 1000) });
    await drainJobs();
  }
}

const j = (v) => (typeof v === 'string' ? JSON.parse(v) : v);
const TOKEN = 'twilio-test-token';
const base = () => env.APP_URL.replace(/\/$/, '');
/** A Twilio-flavoured demo driver so webhooks require real signatures. */
const twilioish = () => ({
  ...mockVoiceDriver(),
  provider: 'twilio',
  authToken: TOKEN,
  isMock: false,
  canRecordLiveCalls: true,
  verifyWebhook: ({ url, params, headers }) =>
    verifyTwilioSignature(TOKEN, url, params, headers['x-twilio-signature']),
});

function signed(pub, path, params) {
  return pub
    .post(path)
    .type('form')
    .set('x-twilio-signature', twilioSignature(TOKEN, `${base()}${path}`, params))
    .send(params);
}

describe('AI receptionist', () => {
  let owner;
  let a;
  let ws;
  let wsRow;
  let pub;

  const W = (p) => `/api/w/${ws}${p}`;

  beforeAll(async () => {
    owner = await makeUser({ name: 'Summit Test', plan: 'growth' });
    a = await loginAs(owner);
    ws = owner.ws.public_id;
    await db('workspaces')
      .where({ id: owner.ws.id })
      .update({ country: 'US', timezone: 'America/Chicago', currency: 'USD' });
    wsRow = await db('workspaces').where({ id: owner.ws.id }).first();
    pub = request(await getApp());
    await a.post(W('/bots')).send({ name: 'Front desk' });
    await a
      .put(W('/bookings-settings'))
      .send({ hours: ALL_WEEK, slotStep: 60, minNoticeHours: 1, cancelUntilHours: 12 });
    await a.post(W('/services')).send({ name: 'AC Tune-up', durationMin: 60, price: 8900 });
    await a.patch(W('/receptionist/compliance')).send({ quietHours: { enabled: false } });
  });

  afterEach(() => {
    setVoiceDriverFactory(null);
    setProviderFetch(null);
  });

  it('reads and validates settings', async () => {
    const r = await a.get(W('/receptionist'));
    expect(r.status).toBe(200);
    expect(r.body.settings.missedCallTextBack.enabled).toBe(true);
    expect(r.body.forwardingGuides.length).toBeGreaterThan(2);
    const bad = await a.patch(W('/receptionist/settings')).send({ ringSeconds: 2 });
    expect(bad.status).toBe(422);
    const good = await a
      .patch(W('/receptionist/settings'))
      .send({ transfer: { number: '+12145550199' }, avgJobValue: 35000 });
    expect(good.body.settings.transfer.number).toBe('+12145550199');
    expect(good.body.settings.transfer.enabled).toBe(true);
  });

  let number;
  it('connects a phone line in one click (no prices, plan limit applies)', async () => {
    const s = await a.get(W('/receptionist/numbers/search?country=US&areaCode=214'));
    expect(s.status).toBe(200);
    expect(s.body.demo).toBe(true);
    expect(s.body.numbers[0].e164).toMatch(/^\+1214555/);
    expect(s.body.numbers[0]).not.toHaveProperty('cost');
    const b = await a.post(W('/receptionist/numbers/connect')).send({ areaCode: '214' });
    expect(b.status).toBe(201);
    number = b.body.number;
    expect(number.e164).toMatch(/^\+1214555/);
    expect(number).not.toHaveProperty('priceLabel');
    const row = await db('phone_numbers').where({ public_id: number.id }).first();
    expect(Number(row.monthly_price)).toBe(0);
    expect(row.voice_channel_id).toBeTruthy();
    const sms = await db('channels').where({ id: row.sms_channel_id }).first();
    expect(sms.type).toBe('sms');
    expect(sms.status).toBe('active');
    // The growth plan includes 1 phone line.
    const second = await a.post(W('/receptionist/numbers/connect')).send({});
    expect(second.status).toBe(402);
    expect(second.body.error.code).toBe('PLAN_LIMIT');
  });

  it('books an appointment over the simulator and texts the confirmation', async () => {
    const start = await a.post(W('/receptionist/simulator')).send({ from: '+12145550123' });
    expect(start.status).toBe(201);
    expect(start.body.say).toMatch(/Summit Test Co/);
    const id = start.body.callId;
    const say = async (text) =>
      (await a.post(W(`/receptionist/simulator/${id}`)).send({ text })).body;
    const offer = await say('Hi, my AC is making noise. Can I book an appointment for a tune-up?');
    expect(offer.say).toMatch(/I have .* or .*\?/);
    const pick = await say('The first one please');
    expect(pick.say).toMatch(/name/i);
    const booked = await say('Jane Rivera');
    expect(booked.say).toMatch(/all set/);
    const bye = await say('No thanks, bye');
    expect(bye.action).toBe('hangup');
    const call = await db('calls').where({ public_id: id }).first();
    expect(call.outcome).toBe('booked');
    expect(call.booking_id).toBeTruthy();
    expect(call.summary).toMatch(/Jane Rivera/);
    expect(call.lead_score).toBeGreaterThanOrEqual(60);
    const booking = await db('bookings').where({ id: call.booking_id }).first();
    expect(booking.channel).toBe('phone');
    expect(booking.customer_name).toBe('Jane Rivera');
    const sms = await db('messages')
      .where({ workspace_id: wsRow.id })
      .where('body', 'like', 'You’re booked%')
      .first();
    expect(sms).toBeTruthy();
    const detail = await a.get(W(`/receptionist/calls/${id}`));
    expect(detail.body.call.transcript.length).toBeGreaterThan(6);
    expect(detail.body.call.booking.id).toBeTruthy();
  });

  it('transfers on keywords', async () => {
    const start = await a.post(W('/receptionist/simulator')).send({ from: '+12145550124' });
    const r = await a
      .post(W(`/receptionist/simulator/${start.body.callId}`))
      .send({ text: 'This is an emergency, water everywhere' });
    expect(r.body).toMatchObject({ action: 'transfer', transferTo: '+12145550199' });
    const call = await db('calls').where({ public_id: start.body.callId }).first();
    expect(call.outcome).toBe('transferred');
    expect(call.urgency).toBe('high');
  });

  it('reads callers the way people speak (D-164)', () => {
    expect(looksIncomplete('Hi, I want to book a tune-up for the')).toBe(true);
    expect(looksIncomplete('I wan ask about my order and')).toBe(true);
    expect(looksIncomplete('What time do you open?')).toBe(false);
    expect(looksIncomplete('Thank you')).toBe(false);
    expect(isFiller('Okay.')).toBe(true);
    expect(isFiller('yes please')).toBe(true);
    expect(isFiller('I dey')).toBe(true);
    expect(isFiller('how much is delivery')).toBe(false);
    expect(isGoodbye('No thanks, bye')).toBe(true);
    expect(isGoodbye('Okay, that’s all. Thank you so much')).toBe(true);
    expect(isGoodbye('I’m good, how much is delivery to Ikeja?')).toBe(false);
    expect(isGoodbye('I’m fine, I want to book for Saturday')).toBe(false);
    expect(nameFrom('my name is chidi okafor')).toBe('Chidi Okafor');
    expect(nameFrom('I’m calling about my order')).toBeNull();
    expect(nameFrom('I am interested in the AC service')).toBeNull();
    expect(wantsBooking('Is the iPhone 13 available?')).toBe(false);
    expect(wantsBooking('Can I book something for tomorrow?')).toBe(true);
    expect(wantsBooking('Are you free tomorrow morning? I want to come')).toBe(true);
    expect(searchTextFor('How much is it?', [{ role: 'caller', text: 'Do you fix AC?' }])).toBe(
      'Do you fix AC? How much is it?',
    );
    expect(searchTextFor('What are your opening hours on Saturday please?', [])).toBe(
      'What are your opening hours on Saturday please?',
    );
  });

  it('waits for the rest of a sentence cut by a pause, and doesn’t hang up on “I’m good, …”', async () => {
    const start = await a.post(W('/receptionist/simulator')).send({ from: '+12145550125' });
    const id = start.body.callId;
    const say = async (text) =>
      (await a.post(W(`/receptionist/simulator/${id}`)).send({ text })).body;
    const half = await say('Hi, I want to book a tune-up for');
    expect(half.say).toBe('Okay, go on.');
    const offer = await say('tomorrow afternoon.');
    expect(offer.say).toMatch(/I have .* or .*\?/);
    const never = await say('None of those, never mind');
    expect(never.action).toBe('gather');
    // Demo mode has no answer, so it may go to a person; it must not hang up.
    const good = await say('I’m good, what areas do you cover?');
    expect(good.action).not.toBe('hangup');
    const call = await db('calls').where({ public_id: id }).first();
    const t = j(call.transcript);
    expect(t.filter((x) => x.role === 'caller').map((x) => x.text)).toEqual(
      expect.arrayContaining(['Hi, I want to book a tune-up for', 'tomorrow afternoon.']),
    );
  });

  describe('Twilio webhooks', () => {
    let row;
    beforeAll(async () => {
      row = await db('phone_numbers').where({ public_id: number.id }).first();
      await db('phone_numbers').where({ id: row.id }).update({ provider: 'twilio' });
    });

    it('rejects unsigned requests and answers with the IVR', async () => {
      setVoiceDriverFactory(twilioish);
      const path = `/voice/incoming/${number.id}`;
      const params = {
        CallSid: 'CA100',
        From: '+12145550177',
        To: row.e164,
        CallStatus: 'ringing',
      };
      expect((await pub.post(path).type('form').send(params)).status).toBe(401);
      const r = await signed(pub, path, params);
      expect(r.status).toBe(200);
      expect(r.text).toMatch(/<Gather[^>]+input="speech"/);
      expect(r.text).toMatch(/This call may be recorded/);
      const call = await db('calls').where({ provider_sid: 'CA100' }).first();
      expect(call.engine).toBe('ivr');

      const turn = await signed(pub, `/voice/ivr/${call.public_id}`, {
        CallSid: 'CA100',
        SpeechResult: 'I need to speak to a real person',
      });
      expect(turn.text).toMatch(/<Dial[^>]*>\+12145550199<\/Dial>/);
      const done = await signed(pub, `/voice/number-status/${number.id}`, {
        CallSid: 'CA100',
        CallStatus: 'completed',
        CallDuration: '42',
      });
      expect(done.status).toBe(204);
      const ended = await db('calls').where({ provider_sid: 'CA100' }).first();
      expect(ended).toMatchObject({ outcome: 'transferred', duration_s: 42 });
    });

    it('texts back a missed caller and logs the alert', async () => {
      setVoiceDriverFactory(twilioish);
      await a
        .patch(W('/receptionist/settings'))
        .send({ whenOpen: 'forward', forwardTo: '+12145550100' });
      const r = await signed(pub, `/voice/incoming/${number.id}`, {
        CallSid: 'CA200',
        From: '+12145550178',
        To: row.e164,
      });
      expect(r.text).toMatch(/<Dial[^>]*>\+12145550100<\/Dial>/);
      const call = await db('calls').where({ provider_sid: 'CA200' }).first();
      const dial = await signed(pub, `/voice/dial/${call.public_id}?then=voicemail`, {
        CallSid: 'CA200',
        DialCallStatus: 'no-answer',
      });
      expect(dial.text).toMatch(/<Record/);
      await signed(pub, `/voice/number-status/${number.id}`, {
        CallSid: 'CA200',
        CallStatus: 'completed',
        CallDuration: '9',
      });
      const ended = await db('calls').where({ provider_sid: 'CA200' }).first();
      expect(ended.text_back_at).toBeTruthy();
      expect(['missed', 'abandoned']).toContain(ended.outcome);
      const msg = await db('messages')
        .where({ workspace_id: wsRow.id })
        .where('body', 'like', '%Sorry we missed your call%')
        .first();
      expect(msg).toBeTruthy();
      await runJobs();
      const analysed = await db('calls').where({ id: ended.id }).first();
      expect(analysed.analyzed_at).toBeTruthy();
      const note = await db('notifications')
        .where({ type: 'call_summary', workspace_id: wsRow.id })
        .first();
      expect(note).toBeTruthy();
      await a.patch(W('/receptionist/settings')).send({ whenOpen: 'ai' });
    });

    it('serves gateway session config only with a valid token', async () => {
      const call = await db('calls').where({ provider_sid: 'CA100' }).first();
      expect(
        (await pub.get(`/voice/session/${call.public_id}`).set('x-gateway-token', '1.abc')).status,
      ).toBe(401);
      const { streamToken } = await import('../../src/modules/receptionist/gateway.js');
      const r = await pub
        .get(`/voice/session/${call.public_id}`)
        .set('x-gateway-token', streamToken(call.public_id));
      expect(r.status).toBe(200);
      expect(r.body.tools.map((t) => t.name)).toContain('book_appointment');
      expect(r.body.instructions).toMatch(/phone receptionist/);
    });
  });

  describe('speed-to-lead', () => {
    let form;
    it('captures a hosted form lead with consent and replies by SMS', async () => {
      const r = await a
        .post(W('/receptionist/lead-sources'))
        .send({ type: 'form', name: 'Website form' });
      expect(r.status).toBe(201);
      form = r.body.source;
      const token = form.urls.form.split('/f/')[1];
      const page = await pub.get(`/f/${token}`);
      expect(page.status).toBe(200);
      expect(page.text).toMatch(/may contact you/);
      const bad = await pub.post(`/f/${token}`).type('form').send({ name: 'Lee', phone: '12' });
      expect(bad.status).toBe(422);
      const good = await pub.post(`/f/${token}`).type('form').send({
        name: 'Lee Park',
        phone: '(214) 555-0166',
        message: 'Quote for a new AC',
        consent: 'yes',
      });
      expect(good.text).toMatch(/Thanks!/);
      const sub = await db('lead_submissions')
        .where({ workspace_id: wsRow.id })
        .orderBy('id', 'desc')
        .first();
      const contact = await db('contacts').where({ id: sub.contact_id }).first();
      expect(contact.phone_e164).toBe('+12145550166');
      expect(
        await db('consents')
          .where({ contact_id: contact.id, status: 'granted' })
          .count({ n: '*' })
          .first(),
      ).toMatchObject({ n: 3 });
      await runJobs(1);
      const done = await db('lead_submissions').where({ id: sub.id }).first();
      expect(done.status).toBe('contacted');
      expect(done.channel).toBe('sms');
      expect(done.response_ms).toBeLessThan(60_000);
    });

    it('waits for quiet hours and blocks DNC numbers', async () => {
      await a
        .patch(W('/receptionist/compliance'))
        .send({ quietHours: { enabled: true, start: '21:00', end: '08:00' } });
      const src = await db('lead_sources').where({ public_id: form.id }).first();
      const { intake } = await import('../../src/modules/receptionist/leads.js');
      const { submission } = await intake(src, {
        raw: { name: 'Night Owl', phone: '+12145550167' },
      });
      // 23:30 in Dallas.
      const late = new Date('2026-12-02T05:30:00Z');
      await processLead(submission.id, late);
      const s1 = await db('lead_submissions').where({ id: submission.id }).first();
      expect(s1.status).toBe('scheduled');
      expect(new Date(s1.contact_at).toISOString()).toBe('2026-12-02T14:00:00.000Z');
      await a.post(W('/receptionist/dnc')).send({ values: ['(214) 555-0168'] });
      const { submission: s2 } = await intake(src, {
        raw: { name: 'No Calls', phone: '+12145550168' },
      });
      await processLead(s2.id, new Date('2026-12-02T18:00:00Z'));
      expect((await db('lead_submissions').where({ id: s2.id }).first()).status).toBe('blocked');
      await a.patch(W('/receptionist/compliance')).send({ quietHours: { enabled: false } });
    });

    it('accepts Google Ads lead forms with the key', async () => {
      const r = await a
        .post(W('/receptionist/lead-sources'))
        .send({ type: 'google', name: 'Google Ads', credential: 'g-key-123456' });
      const path = new URL(r.body.source.urls.webhook).pathname;
      const body = {
        lead_id: 'GL1',
        google_key: 'wrong',
        user_column_data: [
          { column_id: 'FULL_NAME', string_value: 'Gia Moss' },
          { column_id: 'PHONE_NUMBER', string_value: '+12145550170' },
        ],
      };
      expect((await pub.post(path).send(body)).status).toBe(401);
      expect((await pub.post(path).send({ ...body, google_key: 'g-key-123456' })).status).toBe(200);
      expect((await pub.post(path).send({ ...body, google_key: 'g-key-123456' })).status).toBe(200);
      const subs = await db('lead_submissions').where({ external_id: 'GL1' });
      expect(subs).toHaveLength(1);
      expect(j(subs[0].payload).fields).toMatchObject({
        name: 'Gia Moss',
        phone: '+12145550170',
      });
    });

    it('fetches Facebook Lead Ads leads from the leadgen webhook', async () => {
      await setSecret('messaging.meta.appSecret', 'app-secret');
      const r = await a.post(W('/receptionist/lead-sources')).send({
        type: 'facebook',
        name: 'FB ads',
        externalId: '1234567890',
        credential: 'page-token-xyz',
      });
      expect(r.status).toBe(201);
      const body = JSON.stringify({
        object: 'page',
        entry: [
          {
            id: '1234567890',
            changes: [
              {
                field: 'leadgen',
                value: { leadgen_id: '444', page_id: '1234567890', form_id: '9' },
              },
            ],
          },
        ],
      });
      const sig = `sha256=${crypto.createHmac('sha256', 'app-secret').update(body).digest('hex')}`;
      expect(
        (
          await pub
            .post('/webhooks/meta')
            .set('content-type', 'application/json')
            .set('x-hub-signature-256', sig)
            .send(body)
        ).status,
      ).toBe(200);
      const urls = [];
      setProviderFetch(async (url) => {
        urls.push(String(url));
        return ok({
          id: '444',
          field_data: [
            { name: 'full_name', values: ['Fay Lin'] },
            { name: 'phone_number', values: ['+12145550171'] },
            { name: 'email', values: ['fay@example.com'] },
          ],
        });
      });
      await runJobs(1);
      expect(urls[0]).toMatch(/\/444\?fields=.*access_token=page-token-xyz/);
      const sub = await db('lead_submissions').where({ external_id: '444' }).first();
      expect(j(sub.payload).fields.email).toBe('fay@example.com');
    });

    it('accepts generic webhooks and lists leads', async () => {
      const r = await a
        .post(W('/receptionist/lead-sources'))
        .send({ type: 'webhook', name: 'Zapier' });
      const path = new URL(r.body.source.urls.webhook).pathname;
      const res = await pub
        .post(path)
        .send({ fields: { 'First Name': 'Ola', 'Last Name': 'Ade', Phone: '+12145550172' } });
      expect(res.status).toBe(201);
      const list = await a.get(W('/receptionist/leads'));
      expect(list.body.leads.length).toBeGreaterThanOrEqual(4);
      expect(list.body.leads.some((l) => l.fields.name === 'Ola Ade')).toBe(true);
    });
  });

  it('GDPR erase removes the caller’s calls and lead submissions', async () => {
    const call = await db('calls')
      .where({ workspace_id: wsRow.id })
      .whereNotNull('contact_id')
      .first();
    const contact = await db('contacts').where({ id: call.contact_id }).first();
    await db('lead_submissions')
      .where({ workspace_id: wsRow.id })
      .first()
      .then((l) => db('lead_submissions').where({ id: l.id }).update({ contact_id: contact.id }));
    expect((await a.delete(W(`/contacts/${contact.public_id}`))).status).toBe(200);
    expect(await db('calls').where({ contact_id: contact.id }).first()).toBeUndefined();
    expect(await db('calls').where({ id: call.id }).first()).toBeUndefined();
    expect(await db('lead_submissions').where({ contact_id: contact.id }).first()).toBeUndefined();
  });

  it('reports analytics', async () => {
    const r = await a.get(W('/receptionist/analytics?days=30'));
    expect(r.status).toBe(200);
    expect(r.body.calls.total).toBeGreaterThanOrEqual(2);
    expect(r.body.heatmap.hours).toHaveLength(7);
    expect(r.body.leads.total).toBeGreaterThanOrEqual(3);
  });
});

describe('receptionist helpers', () => {
  it('works out quiet hours in the recipient’s time zone', () => {
    expect(recipientTimezone('+12125550100', 'UTC')).toBe('America/New_York');
    expect(recipientTimezone('+2348030000000', 'UTC')).toBe('Africa/Lagos');
    const noon = new Date('2026-12-02T17:00:00Z'); // 11:00 Chicago
    expect(quietUntil(noon, 'America/Chicago', { start: '21:00', end: '08:00' })).toBeNull();
    const early = new Date('2026-12-02T12:00:00Z'); // 06:00 Chicago
    expect(
      quietUntil(early, 'America/Chicago', { start: '21:00', end: '08:00' }).toISOString(),
    ).toBe('2026-12-02T14:00:00.000Z');
  });
  it('picks slots from speech', () => {
    const slots = [
      { label: 'tomorrow at 9 AM' },
      { label: 'tomorrow at 11 AM' },
      { label: 'Friday, December 4 at 2 PM' },
    ];
    expect(pickSlot(slots, 'the second one')).toBe(slots[1]);
    expect(pickSlot(slots, 'eleven... I mean 11 works')).toBe(slots[1]);
    expect(pickSlot(slots, 'Friday at 2 is good')).toBe(slots[2]);
    expect(pickSlot(slots, 'hmm')).toBeNull();
  });
  it('decides transfers', () => {
    const s = {
      transfer: {
        enabled: true,
        number: '+1999',
        keywords: ['manager'],
        vipNumbers: ['(214) 555-0101'],
      },
    };
    expect(shouldTransfer(s, { direction: 'inbound', from_number: '+12145550101' }, 'hi')).toBe(
      '+1999',
    );
    expect(
      shouldTransfer(
        s,
        { direction: 'inbound', from_number: '+12145550102' },
        'get me your MANAGER',
      ),
    ).toBe('+1999');
    expect(
      shouldTransfer(s, { direction: 'inbound', from_number: '+12145550102' }, 'management fees?'),
    ).toBeNull();
  });
  it('makes answers speakable and analyses calls', () => {
    expect(speakable('**Yes** [1], see https://x.y/z')).toBe('Yes, see our website');
    const h = heuristicAnalysis({ outcome: 'answered', captured: '{}' }, [
      { role: 'caller', text: 'Our furnace has no heat, it is urgent. How much to replace it?' },
    ]);
    expect(h.urgency).toBe('high');
    expect(h.leadScore).toBeGreaterThanOrEqual(60);
  });
});
