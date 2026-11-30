import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { makeUser, loginAs, getApp, db, drainJobs } from '../helpers/index.js';
import { setSetting, getSetting } from '../../src/modules/platform/settings.service.js';
import {
  personalize,
  smsSegments,
  extractLinks,
  trackLinks,
} from '../../src/modules/campaigns/personalize.js';
import { hashSplit } from '../../src/modules/campaigns/service.js';

async function runJobs(rounds = 3) {
  for (let i = 0; i < rounds; i++) {
    await db('jobs')
      .where({ status: 'pending' })
      .update({ run_at: new Date(Date.now() - 1000) });
    await drainJobs();
  }
}

describe('campaign helpers', () => {
  it('personalises with fallbacks and fields', () => {
    const c = { name: 'Ada Obi', city: 'Lagos', custom_fields: JSON.stringify({ size: 'M' }) };
    expect(
      personalize('Hi {{first_name}} from {{city}} ({{field.size}}) at {{business}}', c, {
        name: 'Shop',
      }),
    ).toBe('Hi Ada from Lagos (M) at Shop');
    expect(personalize('Hi {{ first_name | there }}!', { name: null }, {})).toBe('Hi there!');
  });
  it('counts SMS segments and tracks links', () => {
    expect(smsSegments('a'.repeat(160))).toBe(1);
    expect(smsSegments('a'.repeat(161))).toBe(2);
    expect(smsSegments('Ọ'.repeat(70))).toBe(1);
    expect(smsSegments('Ọ'.repeat(71))).toBe(2);
    const links = extractLinks('Shop https://a.example/x now, or https://b.example');
    expect(links).toEqual(['https://a.example/x', 'https://b.example']);
    expect(trackLinks('Go https://b.example', links, (i) => `T${i}`)).toBe('Go T1');
  });
  it('splits A/B deterministically', () => {
    expect(hashSplit(1, 2)).toBe(hashSplit(1, 2));
    const b = Array.from({ length: 1000 }, (_, i) => hashSplit(i, 9) < 30).filter(Boolean).length;
    expect(b).toBeGreaterThan(240);
    expect(b).toBeLessThan(360);
  });
});

describe('campaigns', () => {
  let owner;
  let a;
  let ws;
  let pub;
  let sms;
  let saved;
  const contacts = {};
  const W = (p) => `/api/w/${ws}${p}`;

  beforeAll(async () => {
    saved = await getSetting('campaigns');
    owner = await makeUser({ name: 'Camp Shop', plan: 'growth' });
    await db('workspaces')
      .where({ id: owner.ws.id })
      .update({ country: 'NG', timezone: 'Africa/Lagos', currency: 'NGN' });
    a = await loginAs(owner);
    ws = owner.ws.public_id;
    pub = request(await getApp());
    await a.patch(W('/receptionist/compliance')).send({ quietHours: { enabled: false } });
    sms = (await a.post(W('/channels/connect')).send({ provider: 'demo', type: 'sms' })).body
      .channel;
    for (const [k, name, phone, email, consent] of [
      ['ada', 'Ada Obi', '+2348031111111', 'ada@mail.example', ['sms', 'email']],
      ['bayo', 'Bayo Ade', '+2348032222222', 'bayo@mail.example', ['sms', 'email']],
      ['chi', 'Chi Eze', '+2348033333333', null, []],
      ['dayo', 'Dayo Bello', null, 'dayo@mail.example', ['email']],
    ]) {
      const c = (
        await a
          .post(W('/contacts'))
          .send({ name, phone: phone ?? undefined, email: email ?? undefined })
      ).body.contact;
      contacts[k] = c;
      for (const ch of consent)
        await a.post(W(`/contacts/${c.id}/consents`)).send({ channel: ch, status: 'granted' });
    }
  });
  afterAll(() => setSetting('campaigns', saved));

  let campaign;
  it('previews the audience with consent enforcement and a cost estimate', async () => {
    const r = await a.post(W('/campaigns')).send({
      name: 'Weekend promo',
      channelType: 'sms',
      channelId: sms.id,
      audience: { filters: { hasPhone: true } },
      variants: [
        { key: 'A', body: 'Hi {{first_name}}, 10% off this weekend: https://shop.example/promo' },
        { key: 'B', body: '{{first_name|Friend}}, weekend deal! https://shop.example/promo' },
      ],
      abSplit: 50,
      throttlePerMinute: 120,
    });
    expect(r.status).toBe(201);
    campaign = r.body.campaign;
    expect(campaign.abSplit).toBe(50);
    const pr = await a.post(W(`/campaigns/${campaign.id}/preview`));
    const p = pr.body.preview;
    expect(p.total).toBe(3);
    expect(p.eligible).toBe(2);
    expect(p.excluded).toEqual({ 'No marketing consent on record': 1 });
    expect(p.byCountry).toEqual({ NG: 2 });
    expect(p.cost.usd).toBeGreaterThan(0);
    expect(p.cost.lines[0].label).toMatch(/2 SMS to NG/);
  });

  it('sends, tracks delivery, clicks, replies, opt-outs and attributes revenue', async () => {
    const r = await a.post(W(`/campaigns/${campaign.id}/send`));
    expect(r.status).toBe(200);
    expect(['sending', 'sent']).toContain(r.body.campaign.status);
    await runJobs(4);
    const c = (await a.get(W(`/campaigns/${campaign.id}`))).body.campaign;
    expect(c.status).toBe('sent');
    expect(c.stats).toMatchObject({ recipients: 3, sent: 2, skipped: 1 });
    expect(c.stats.skippedReasons).toEqual({ 'No marketing consent on record': 1 });
    // The demo SMS provider reports delivered/read.
    expect(c.stats.delivered).toBe(2);
    const row = await db('campaign_recipients as r')
      .join('campaigns as c', 'c.id', 'r.campaign_id')
      .where('c.public_id', campaign.id)
      .where('r.status', '!=', 'skipped')
      .orderBy('r.id')
      .first('r.*');
    const msg = await db('messages').where({ id: row.message_id }).first();
    expect(msg.body).toMatch(new RegExp(`/r/${row.token}/0`));
    expect(msg.body).not.toMatch(/\{\{/);
    // Click
    const click = await pub.get(`/r/${row.token}/0`);
    expect(click.status).toBe(302);
    expect(click.headers.location).toBe('https://shop.example/promo');
    // Reply (customer texts back)
    const contact = await db('contacts').where({ id: row.contact_id }).first();
    const chan = await db('channels').where({ public_id: sms.id }).first();
    await a
      .post(W(`/channels/${sms.id}/simulate`))
      .send({ text: 'Is it still on?', from: contact.phone_e164 });
    await runJobs(2);
    // Revenue: an order within the attribution window.
    await db('orders').insert({
      public_id: '01JORDERATTRIB0000000000AA',
      workspace_id: chan.workspace_id,
      number: 9001,
      token: 'tok-attr-1',
      contact_id: contact.id,
      status: 'paid',
      payment_status: 'paid',
      subtotal: 1500000,
      total: 1500000,
      currency: 'NGN',
      fulfilment: 'pickup',
    });
    const after = (await a.get(W(`/campaigns/${campaign.id}`))).body.campaign.stats;
    expect(after.clicked).toBe(1);
    expect(after.replied).toBe(1);
    expect(after.attribution).toMatchObject({ orders: 1, revenue: 1500000 });
    expect(after.attribution.revenueLabel).toMatch(/15,000/);
    // STOP marks the recipient unsubscribed.
    await a
      .post(W(`/channels/${sms.id}/simulate`))
      .send({ text: 'STOP', from: contact.phone_e164 });
    await runJobs(2);
    expect((await a.get(W(`/campaigns/${campaign.id}`))).body.campaign.stats.unsubscribed).toBe(1);
  });

  it('sends email with an unsubscribe link that revokes consent', async () => {
    const r = await a.post(W('/campaigns')).send({
      name: 'Newsletter',
      channelType: 'email',
      audience: { filters: { hasEmail: true } },
      variants: [
        {
          key: 'A',
          subject: 'News for {{first_name}}',
          body: 'Hello {{first_name}},\n\nNew arrivals: https://shop.example/new',
        },
      ],
    });
    const id = r.body.campaign.id;
    await a.post(W(`/campaigns/${id}/send`));
    await runJobs(3);
    const st = (await a.get(W(`/campaigns/${id}`))).body.campaign.stats;
    expect(st).toMatchObject({ recipients: 3, delivered: 3 });
    const log = await db('email_logs')
      .where({ template: 'campaign', to_email: 'dayo@mail.example' })
      .orderBy('id', 'desc')
      .first();
    expect(log.subject).toBe('News for Dayo');
    const tok = log.preview_html.match(/\/u\/([A-Za-z0-9_-]{16})/)[1];
    expect((await pub.get(`/u/${tok}`)).text).toMatch(/Unsubscribe/);
    expect((await pub.post(`/u/${tok}`).type('form').send({})).text).toMatch(/You’re unsubscribed/);
    const consent = await db('consents')
      .where({
        contact_id: (await db('contacts').where({ public_id: contacts.dayo.id }).first()).id,
        channel: 'email',
      })
      .orderBy('id', 'desc')
      .first();
    expect(consent.status).toBe('revoked');
    // Next campaign skips them.
    const again = (
      await a.post(W('/campaigns')).send({
        name: 'Again',
        channelType: 'email',
        audience: { filters: { hasEmail: true } },
        variants: [{ key: 'A', subject: 'Hi', body: 'Hi' }],
      })
    ).body.campaign;
    expect((await a.post(W(`/campaigns/${again.id}/preview`))).body.preview.eligible).toBe(2);
  });

  it('defers recipients in quiet hours, validates content and locks sent campaigns', async () => {
    const bad = await a.post(W('/campaigns')).send({
      name: 'Empty',
      channelType: 'sms',
      channelId: sms.id,
      variants: [{ key: 'A', body: '' }],
    });
    const send = await a.post(W(`/campaigns/${bad.body.campaign.id}/send`));
    expect(send.status).toBe(422);
    expect(send.body.error.details.fields.variantA).toBeTruthy();
    const edit = await a
      .put(W(`/campaigns/${campaign.id}`))
      .send({ name: 'x', channelType: 'sms', variants: [{ key: 'A', body: 'x' }] });
    expect(edit.status).toBe(409);
    // Quiet hours all day → deferred, not skipped.
    await a
      .patch(W('/receptionist/compliance'))
      .send({ quietHours: { enabled: true, start: '00:00', end: '23:59' } });
    const q = (
      await a.post(W('/campaigns')).send({
        name: 'Night',
        channelType: 'sms',
        channelId: sms.id,
        audience: { filters: { hasPhone: true } },
        variants: [{ key: 'A', body: 'Hi {{first_name}}' }],
      })
    ).body.campaign;
    await a.post(W(`/campaigns/${q.id}/send`));
    await runJobs(1);
    const st = (await a.get(W(`/campaigns/${q.id}`))).body.campaign;
    expect(st.status).toBe('sending');
    expect(st.stats.pending).toBe(1);
    const rec = await a.get(W(`/campaigns/${q.id}/recipients?status=deferred`));
    expect(rec.body.recipients[0].reason).toMatch(/Quiet hours/);
    await a.patch(W('/receptionist/compliance')).send({ quietHours: { enabled: false } });
    await a.post(W(`/campaigns/${q.id}/cancel`));
    expect((await a.get(W(`/campaigns/${q.id}`))).body.campaign.status).toBe('cancelled');
  });

  it('runs drip sequences on triggers and stops on reply', async () => {
    const tag = (await a.post(W('/tags')).send({ name: 'VIP' })).body.tag;
    const r = await a.post(W('/drips')).send({
      name: 'VIP welcome',
      trigger: 'tag_added',
      triggerValue: tag.id,
      channelType: 'sms',
      channelId: sms.id,
      active: true,
      steps: [
        { delayMinutes: 0, body: 'Welcome to VIP, {{first_name}}!' },
        { delayMinutes: 60, body: 'Your VIP gift is waiting.' },
      ],
    });
    expect(r.status).toBe(201);
    await a.put(W(`/contacts/${contacts.bayo.id}/tags`)).send({ tagIds: [tag.id] });
    await runJobs(1);
    const { enqueue } = await import('../../src/jobs/queue.js');
    await enqueue('drips.tick', {});
    await runJobs(2);
    const bayo = await db('contacts').where({ public_id: contacts.bayo.id }).first();
    const sent = await db('messages')
      .where({ workspace_id: owner.ws.id })
      .where('body', 'Welcome to VIP, Bayo!')
      .first();
    expect(sent).toBeTruthy();
    let e = await db('drip_enrollments').where({ contact_id: bayo.id }).first();
    expect(e).toMatchObject({ step: 1, status: 'active' });
    // Bayo replies → the sequence stops before step 2.
    await a
      .post(W(`/channels/${sms.id}/simulate`))
      .send({ text: 'Thanks!', from: bayo.phone_e164 });
    await runJobs(2);
    e = await db('drip_enrollments').where({ contact_id: bayo.id }).first();
    expect(e).toMatchObject({ status: 'stopped', stop_reason: 'Replied' });
    const list = (await a.get(W('/drips'))).body.drips;
    expect(list[0].enrollments).toEqual({ stopped: 1 });
  });
});
