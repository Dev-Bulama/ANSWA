/** Growth Agent (D-100): discovery, qualification, approval, sending, follow-ups and every stop rule. */
import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import {
  makeUser,
  loginAs,
  getApp,
  db,
  drainJobs,
  freshTotpWindow,
  agent as anonAgent,
  uniqueEmail,
} from '../helpers/index.js';
import { newPublicId } from '../../src/lib/ids.js';
import { emit } from '../../src/lib/events.js';
import { setSetting } from '../../src/modules/platform/settings.service.js';
import { SETTING_DEFAULTS } from '../../src/config/defaults.js';
import {
  setProspectSource,
  fromOverpass,
  overpassQuery,
} from '../../src/adapters/prospects/index.js';
import { setWebDriver } from '../../src/adapters/web/index.js';
import { setMailDriverFactory } from '../../src/adapters/mail/index.js';
import { mockMailDriver } from '../../src/adapters/mail/providers.js';
import { readPage } from '../../src/modules/growth/enrich.js';
import { render, templateEmail } from '../../src/modules/growth/compose.js';
import { contentSpamScore } from '../../src/modules/email/sanitize.js';
import { discover, parseContacts, runAgent, tick } from '../../src/modules/growth/service.js';

const sent = [];
const listing = (name, extra = {}) => {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '');
  return {
    name,
    category: 'restaurant',
    website: `https://${slug}.example`,
    email: `hello@${slug}.example`,
    city: 'Lagos',
    country: 'NG',
    socials: {},
    signals: { hasChat: false, hasBooking: false, enriched: true },
    source: 'osm',
    sourceRef: `node/${slug}`,
    ...extra,
  };
};
const LISTINGS = [
  listing('Jollof House'),
  listing('Suya Corner'),
  listing('Pepper Soup Place'),
  listing('Amala Spot'),
  listing('Berlin Grill', { country: 'DE' }),
  listing('Quiet Kitchen', { email: 'noreply@quietkitchen.example' }),
  // Needs its website read to find an address.
  listing('Bole Hub', { email: null, signals: {} }),
];

describe('growth agent', () => {
  let owner;
  let a;
  let pub;
  let addressId;
  const W = (p) => `/api/w/${owner.ws.public_id}${p}`;
  const runJobs = async () => {
    await db('jobs')
      .where({ status: 'pending' })
      .update({ run_at: new Date(Date.now() - 1000) });
    await drainJobs();
  };
  const agentRow = () => db('growth_agents').where({ workspace_id: owner.ws.id }).first();
  const prospect = (name) =>
    db('growth_prospects').where({ workspace_id: owner.ws.id, name }).first();

  beforeAll(async () => {
    setProspectSource(async ({ limit }) => ({ listings: LISTINGS.slice(0, limit), country: 'NG' }));
    setWebDriver({
      fetch: async (url) => {
        const body = url.includes('bolehub')
          ? '<html><title>Bole Hub</title><a href="mailto:orders@bolehub.example">Email</a><a href="https://instagram.com/bolehub">IG</a></html>'
          : '<html></html>';
        return { status: 200, headers: {}, url, body: Buffer.from(body), text: () => body };
      },
    });
    setMailDriverFactory(() => ({
      ...mockMailDriver(),
      async send(msg) {
        sent.push(msg);
        return mockMailDriver().send(msg);
      },
    }));
    owner = await makeUser({ name: 'Growth Owner', plan: 'growth' });
    a = await loginAs(owner);
    pub = request(await getApp());
    const [domainId] = await db('email_domains').insert({
      public_id: newPublicId(),
      workspace_id: owner.ws.id,
      domain: 'growth-owner.example.org',
      status: 'active',
      setup_step: 5,
      sending_provider: 'mock',
      inbound_provider: 'mock',
      inbound_secret: crypto.randomBytes(24).toString('hex'),
      sending_verified_at: new Date(Date.now() - 60 * 86_400_000),
      warmup_started_at: new Date(Date.now() - 60 * 86_400_000),
    });
    addressId = newPublicId();
    await db('email_addresses').insert({
      public_id: addressId,
      workspace_id: owner.ws.id,
      domain_id: domainId,
      local_part: 'hello',
      display_name: 'Growth Owner',
      kind: 'shared',
    });
    // An address that unsubscribed from this business before.
    await db('email_suppressions').insert({
      workspace_id: owner.ws.id,
      address: 'hello@amalaspot.example',
      reason: 'manual',
    });
  });

  afterAll(async () => {
    setProspectSource(null);
    setWebDriver();
    setMailDriverFactory();
    await setSetting('growth', SETTING_DEFAULTS.growth);
  });

  it('reads emails, socials and chat signals from a page', () => {
    const page = readPage(
      '<title>Kitchen</title><a href="mailto:Info@Kitchen.example?subject=x">x</a> sales@other.example <img src="logo@2x.png"> <a href="https://facebook.com/kitchen">fb</a>',
      'kitchen.example',
    );
    expect(page.emails[0]).toBe('info@kitchen.example');
    expect(page.emails).not.toContain('logo@2x.png');
    expect(page.socials.facebook).toMatch(/facebook\.com\/kitchen/);
    expect(page.signals.hasChat).toBe(false);
    expect(overpassQuery(['amenity=restaurant'], [6.4, 3.3, 6.7, 3.6], 20)).toMatch(/amenity/);
    const parsed = fromOverpass(
      [{ type: 'node', id: 1, tags: { name: 'A', website: 'a.example', email: 'x@a.example' } }],
      { category: 'restaurant', country: 'NG', city: 'Lagos' },
    );
    expect(parsed[0]).toMatchObject({ name: 'A', email: 'x@a.example', sourceRef: 'node/1' });
  });

  it('writes short emails that pass the spam check and carry an unsubscribe link', () => {
    const p = {
      name: 'Jollof House',
      category: 'restaurant',
      city: 'Lagos',
      signals: { hasChat: false },
    };
    const settings = {
      offer: 'An AI assistant that answers your customers.',
      senderName: 'Ada',
      steps: 4,
    };
    for (const step of [1, 2, 3, 4]) {
      const m = templateEmail(p, settings, step);
      expect(contentSpamScore({ subject: m.subject, text: m.body })).toBeLessThan(3);
      const text = render(m, {
        clickUrl: 'https://app.test/g/t/1',
        unsubscribeUrl: 'https://app.test/g/t/unsubscribe',
        settings,
        business: 'Biz',
      });
      expect(text).toContain('https://app.test/g/t/1');
      expect(text).toContain('Unsubscribe in one click: https://app.test/g/t/unsubscribe');
      expect(text).not.toContain('{{link}}');
    }
  });

  it('drafts the offer, ideal customer and categories for the owner to edit', async () => {
    const res = await a.post(W('/growth/suggest')).send({});
    expect(res.status).toBe(200);
    const x = res.body.suggestion;
    expect(x.offer).toContain('Growth Owner');
    expect(x.idealCustomer.length).toBeGreaterThan(10);
    expect(x.categories.length).toBeGreaterThan(1);
    // An owner's own draft is kept, not replaced.
    const mine = await a
      .post(W('/growth/suggest'))
      .send({ offer: 'We cater office lunches in Ikeja.' });
    expect(mine.body.suggestion.offer).toBe('We cater office lunches in Ikeja.');
    // Nothing is saved until the owner presses Save.
    expect((await a.get(W('/growth'))).body.agent.settings.offer).toBe('');
  });

  it('accepts long place lists and 100+ emails a day', async () => {
    const places = Array.from({ length: 40 }, (_, i) => `Area ${i + 1}, Lagos`);
    const r = await a.put(W('/growth')).send({ places, dailyCap: 150 });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.agent.settings.places).toHaveLength(40);
    expect(r.body.agent.settings.dailyCap).toBe(150);
    // The Growth plan allows 100 agent emails a day (D-123).
    expect(r.body.queue.dailyCap).toBe(100);
    expect((await a.put(W('/growth')).send({ dailyCap: 501 })).status).toBe(422);
    await a.put(W('/growth')).send({ places: [], dailyCap: 50 }).expect(200);
  });

  it('explains what is missing before it can start', async () => {
    const res = await a.get(W('/growth'));
    expect(res.status).toBe(200);
    expect(res.body.agent.status).toBe('setup');
    expect(res.body.agent.missing.length).toBeGreaterThan(2);
    expect(res.body.addresses[0]).toMatchObject({ id: addressId, ready: true });
    const start = await a.post(W('/growth/resume'));
    expect(start.status).toBe(422);
    expect(start.body.error.code).toBe('GROWTH_NOT_READY');
  });

  it('finds and qualifies businesses, skipping the ones it must not write to', async () => {
    const put = await a.put(W('/growth')).send({
      offer:
        'An AI assistant that answers your customers on WhatsApp and your website, day and night.',
      link: 'https://answa.example/start',
      categories: ['restaurant'],
      places: ['Lagos, Nigeria'],
      senderName: 'Ada from Growth Owner',
      addressId,
      approval: true,
    });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    expect(put.body.agent.missing).toEqual([]);
    const start = await a.post(W('/growth/resume'));
    expect(start.body.agent.status).toBe('running');
    await runJobs();

    const rows = await db('growth_prospects').where({ workspace_id: owner.ws.id });
    expect(rows).toHaveLength(LISTINGS.length);
    const by = Object.fromEntries(rows.map((r) => [r.name, r]));
    expect(by['Jollof House']).toMatchObject({ status: 'qualified' });
    expect(by['Jollof House'].fit_score).toBeGreaterThanOrEqual(50);
    expect(by['Berlin Grill']).toMatchObject({ status: 'skipped' });
    expect(by['Berlin Grill'].skip_reason).toMatch(/consent/);
    expect(by['Quiet Kitchen'].skip_reason).toMatch(/no-reply/);
    expect(by['Amala Spot'].skip_reason).toMatch(/Unsubscribed/);
    expect(by['Bole Hub']).toMatchObject({ status: 'qualified', email: 'orders@bolehub.example' });

    // Running discovery again doesn't add the same businesses twice.
    await db('growth_agents')
      .where({ workspace_id: owner.ws.id })
      .update({ next_discovery_at: new Date(0) });
    await discover((await agentRow()).id);
    await runJobs();
    expect(
      await db('growth_prospects').where({ workspace_id: owner.ws.id }).count({ n: '*' }).first(),
    ).toMatchObject({
      n: LISTINGS.length,
    });
  });

  it('queues emails for approval, then sends the approved one through Business Email', async () => {
    const r = await runAgent(await agentRow(), { ignoreHours: true });
    expect(r.pending).toBe(4);
    const list = await a.get(W('/growth/messages'));
    expect(list.body.messages).toHaveLength(4);
    const m = list.body.messages.find((x) => x.prospect.name === 'Jollof House');
    expect(m.preview).toMatch(/\/g\/[\w-]+\/1/);
    expect(m.preview).toMatch(/\/g\/[\w-]+\/unsubscribe/);
    expect(m.preview).not.toContain('{{link}}');

    // Ticking again doesn't write a second email while one waits.
    expect((await runAgent(await agentRow(), { ignoreHours: true })).pending).toBe(0);

    const ok = await a
      .post(W(`/growth/messages/${m.id}/approve`))
      .send({ subject: 'Quick idea for Jollof House' });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    await runJobs();
    expect(sent.at(-1).to).toEqual(
      expect.arrayContaining([expect.objectContaining({ address: 'hello@jollofhouse.example' })]),
    );
    expect(sent.at(-1).subject).toBe('Quick idea for Jollof House');
    const p = await prospect('Jollof House');
    expect(p).toMatchObject({ status: 'contacting', step: 1 });
    expect(p.thread_id).toBeTruthy();
    expect(new Date(p.next_send_at).getTime()).toBeGreaterThan(Date.now() + 2 * 86_400_000);
    // D-151: prospects go straight into Contacts (tagged), without any consent or lead automations.
    const contact = await db('contacts')
      .where({ workspace_id: owner.ws.id, email: p.email })
      .first();
    expect(contact).toMatchObject({ source: 'growth_agent', lifecycle: 'lead' });
    expect(Number(p.contact_id)).toBe(Number(contact.id));
    const tag = await db('contact_tags as ct')
      .join('tags as t', 't.id', 'ct.tag_id')
      .where({ 'ct.contact_id': contact.id })
      .first('t.name');
    expect(tag.name).toBe('Growth prospect');
    expect(await db('consents').where({ contact_id: contact.id }).first()).toBeUndefined();

    const discard = list.body.messages.find((x) => x.prospect.name === 'Pepper Soup Place');
    await a.post(W(`/growth/messages/${discard.id}/discard`)).expect(200);
    expect((await prospect('Pepper Soup Place')).status).toBe('skipped');
  });

  it('sends on its own when approval is off, and follows up in the same thread', async () => {
    await a.put(W('/growth')).send({ approval: false }).expect(200);
    // The two still waiting for approval are sent once approved; new ones go straight out.
    for (const m of (await a.get(W('/growth/messages'))).body.messages)
      await a.post(W(`/growth/messages/${m.id}/approve`)).expect(200);
    await runJobs();
    expect((await prospect('Suya Corner')).status).toBe('contacting');

    const jollof = await prospect('Jollof House');
    await db('growth_prospects')
      .where({ id: jollof.id })
      .update({ next_send_at: new Date(Date.now() - 1000) });
    const r = await runAgent(await agentRow(), { ignoreHours: true });
    expect(r.sent).toBe(1);
    await runJobs();
    const after = await prospect('Jollof House');
    expect(after.step).toBe(2);
    const msgs = await db('growth_messages').where({ prospect_id: jollof.id }).orderBy('step');
    expect(msgs[1].subject).toBe('Re: Quick idea for Jollof House');
    const emails = await db('email_messages').where({ thread_id: jollof.thread_id }).orderBy('id');
    expect(emails).toHaveLength(2);
    expect(emails[1].in_reply_to).toBe(emails[0].message_id_header);
  });

  it('stops on a click and creates a lead', async () => {
    const p = await prospect('Suya Corner');
    // A click seconds after sending is a mail scanner (D-183): this one comes a minute later.
    await db('growth_messages')
      .where({ prospect_id: p.id })
      .update({ sent_at: new Date(Date.now() - 60_000) });
    const res = await pub.get(`/g/${p.token}/1`);
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe('https://answa.example/start');
    const after = await prospect('Suya Corner');
    expect(after).toMatchObject({ status: 'clicked', next_send_at: null });
    const contact = await db('contacts').where({ id: after.contact_id }).first();
    expect(contact).toMatchObject({ email: p.email, source: 'growth_agent', lifecycle: 'lead' });
    expect(
      await db('notifications').where({ user_id: owner.user.id, type: 'growth_lead' }).first(),
    ).toBeTruthy();
  });

  it('stops on a reply', async () => {
    const p = await prospect('Jollof House');
    await emit('email.received', { workspaceId: owner.ws.id, threadId: p.thread_id, emailId: 0 });
    expect(await prospect('Jollof House')).toMatchObject({ status: 'replied' });
    const list = await a.get(W('/growth/prospects?status=responded'));
    expect(list.body.prospects.map((x) => x.name).sort()).toEqual(['Jollof House', 'Suya Corner']);
  });

  it('keeps following up after a click, on its own, until they buy', async () => {
    const suya = await prospect('Suya Corner');
    // The first follow-up is due minutes after the click.
    expect(new Date(suya.nurture_next_at).getTime()).toBeLessThan(Date.now() + 15 * 60_000);
    expect((await a.get(W('/growth/prospects?status=clicked'))).body.prospects[0]).toMatchObject({
      name: 'Suya Corner',
      nurtureNextAt: expect.any(String),
    });
    await db('growth_prospects')
      .where({ id: suya.id })
      .update({ nurture_next_at: new Date(Date.now() - 1000) });
    const before = sent.length;
    const r = await runAgent(await agentRow(), { ignoreHours: true });
    expect(r.followUps).toBe(1);
    await runJobs();
    const mail = sent.slice(before).find((m) => JSON.stringify(m.to).includes(suya.email));
    expect(mail, 'follow-up email').toBeTruthy();
    expect(mail.text).toMatch(new RegExp(`/g/${suya.token}/n1`));
    expect(mail.text).toMatch(/unsubscribe/i);
    // The HTML part shows the tracked link as a button with words on it (D-167).
    expect(mail.html).toMatch(
      new RegExp(
        `<a href="[^"]*/g/${suya.token}/n1"[^>]*>(See what we offer|See how it works)</a>`,
      ),
    );
    expect(mail.html).toMatch(/>Unsubscribe<\/a>/);
    expect(mail.html).not.toMatch(new RegExp(`>[^<]*/g/${suya.token}/n1`));
    let after = await prospect('Suya Corner');
    expect(after).toMatchObject({ status: 'clicked', nurture_step: 1 });
    expect(new Date(after.nurture_next_at).getTime()).toBeGreaterThan(Date.now() + 19 * 3_600_000);
    const msg = await db('growth_messages')
      .where({ prospect_id: suya.id, kind: 'nurture' })
      .first();
    expect(msg).toMatchObject({ step: 1, status: 'sent' });

    // A click on a follow-up is recorded on that email.
    await db('growth_messages')
      .where({ id: msg.id })
      .update({ sent_at: new Date(Date.now() - 60_000) });
    expect((await pub.get(`/g/${suya.token}/n1`)).status).toBe(302);
    expect((await db('growth_messages').where({ id: msg.id }).first()).clicked_at).toBeTruthy();

    // The whole series, then monthly check-ins, then it rests.
    for (let i = 0; i < 20; i += 1) {
      await db('growth_prospects')
        .where({ id: suya.id })
        .update({ nurture_next_at: new Date(Date.now() - 1000) });
      if ((await runAgent(await agentRow(), { ignoreHours: true })).followUps === 0) break;
    }
    after = await prospect('Suya Corner');
    const { nurture } = SETTING_DEFAULTS.growth;
    expect(after.nurture_step).toBe(8 + nurture.monthlyMax);
    expect(after.nurture_next_at).toBeNull();
    const sig = typeof after.signals === 'string' ? JSON.parse(after.signals) : after.signals;
    const themes = sig.sentThemes;
    expect(themes.slice(0, 3)).toEqual(['welcome', 'how', 'value']);
    expect(themes).toContain('last');
    expect(themes).toContain('monthly');
    await runJobs();
  });

  it('pauses follow-ups after a reply, respects a no, and stops when they buy', async () => {
    const jollof = await prospect('Jollof House');
    // Replied (previous test): the series waits for the conversation.
    expect(new Date(jollof.nurture_next_at).getTime()).toBeGreaterThan(Date.now() + 40 * 3_600_000);
    // They pay an order from this business: a customer, every follow-up stops.
    await emit('order.paid', {
      workspaceId: owner.ws.id,
      orderId: 0,
      contactId: jollof.contact_id,
    });
    const won = await prospect('Jollof House');
    expect(won).toMatchObject({ status: 'converted', nurture_next_at: null });
    expect(won.converted_at).toBeTruthy();
    expect(
      await db('notifications')
        .where({ user_id: owner.user.id, type: 'growth_lead' })
        .where('title', 'like', '%became a customer%')
        .first(),
    ).toBeTruthy();
    const ov = await a.get(W('/growth'));
    expect(ov.body.stats.customers).toBe(1);
  });

  it('counts a platform sign-up and a paid plan as the sale (house workspace)', async () => {
    await setSetting('growth', { houseWorkspaceId: owner.ws.public_id });
    const agent = await agentRow();
    const token = crypto.randomBytes(16).toString('base64url');
    await db('growth_prospects').insert({
      public_id: newPublicId(),
      workspace_id: owner.ws.id,
      agent_id: agent.id,
      name: 'Signup Spa',
      email: 'owner@signupspa.example',
      domain: 'signupspa.example',
      source: 'manual',
      status: 'contacting',
      step: 1,
      token,
    });
    const visitor = await anonAgent();
    const click = await visitor.raw.get(`/g/${token}/1`);
    expect(click.status).toBe(302);
    expect(String(click.headers['set-cookie'])).toMatch(/gref=/);
    // Signs up with a different email than the one we wrote to: the click cookie links them.
    const reg = await visitor
      .post('/api/auth/register')
      .send({ name: 'Spa Owner', email: uniqueEmail('spa'), password: 'Sup3r-Secret-Pass!' });
    expect(reg.status, JSON.stringify(reg.body)).toBe(201);
    const p = await prospect('Signup Spa');
    expect(p.status).toBe('signed_up');
    expect(p.customer_workspace_id).toBeTruthy();
    expect(new Date(p.nurture_next_at).getTime()).toBeGreaterThan(Date.now() + 20 * 3_600_000);

    // The next follow-up helps them set up, then pick a plan (with the platform's real prices).
    await db('growth_prospects')
      .where({ id: p.id })
      .update({ nurture_next_at: new Date(Date.now() - 1000) });
    await runAgent(await agentRow(), { ignoreHours: true });
    await db('growth_prospects')
      .where({ id: p.id })
      .update({ nurture_next_at: new Date(Date.now() - 1000) });
    await runAgent(await agentRow(), { ignoreHours: true });
    const msgs = await db('growth_messages')
      .where({ prospect_id: p.id, kind: 'nurture' })
      .orderBy('id');
    expect(msgs.map((m) => m.subject)).toEqual([
      'Welcome, here’s how to go live today'.replace('’', "'"),
      'Choosing the right plan',
    ]);
    expect(msgs[1].body).toMatch(/Plans: .*month/);

    const [invoiceId] = await db('invoices').insert({
      public_id: newPublicId(),
      workspace_id: p.customer_workspace_id,
      number: `G-${Date.now()}`,
      currency: 'NGN',
      total: 1500000,
      lines: '[]',
      pay_token: crypto.randomBytes(8).toString('hex'),
    });
    await emit('billing.invoice_paid', { workspaceId: p.customer_workspace_id, invoiceId });
    expect(await prospect('Signup Spa')).toMatchObject({
      status: 'converted',
      nurture_next_at: null,
    });
    await setSetting('growth', { houseWorkspaceId: null });
    await runJobs();
  });

  it('stops for good on unsubscribe', async () => {
    const p = await prospect('Bole Hub');
    const page = await pub.get(`/g/${p.token}/unsubscribe`);
    expect(page.status).toBe(200);
    expect(page.text).toContain(`/g/${p.token}/unsubscribe`);
    await pub.post(`/g/${p.token}/unsubscribe`).type('form').send({}).expect(200);
    expect((await prospect('Bole Hub')).status).toBe('unsubscribed');
    expect(
      await db('email_suppressions').where({ workspace_id: owner.ws.id, address: p.email }).first(),
    ).toBeTruthy();
  });

  it('stops on a bounce', async () => {
    const p = await prospect('Suya Corner');
    await db('growth_prospects').where({ id: p.id }).update({ status: 'contacting' });
    const m = await db('growth_messages').where({ prospect_id: p.id, status: 'sent' }).first();
    await db('email_messages').where({ id: m.email_message_id }).update({ status: 'bounced' });
    await runAgent(await agentRow(), { ignoreHours: true });
    expect((await prospect('Suya Corner')).status).toBe('bounced');
  });

  it('can be paused by its owner, by staff and platform-wide', async () => {
    const paused = await a.post(W('/growth/pause'));
    expect(paused.body.agent.status).toBe('paused');
    await a.post(W('/growth/resume')).expect(200);

    await freshTotpWindow(3);
    const staff = await loginAs(
      await makeUser({ platformRole: 'owner', workspace: false, twoFactor: true }),
    );
    const list = await staff.get('/api/admin/growth');
    expect(list.status).toBe(200);
    const mine = list.body.agents.find((x) => x.workspaceId === owner.ws.public_id);
    expect(mine.stats.emailsSent).toBeGreaterThanOrEqual(4);
    await staff.post(`/api/admin/growth/agents/${mine.id}/pause`).expect(200);
    const blocked = await a.post(W('/growth/resume'));
    expect(blocked.status).toBe(423);
    await staff.post(`/api/admin/growth/agents/${mine.id}/resume`).expect(200);
    await a.post(W('/growth/resume')).expect(200);

    const gp = await staff.put('/api/admin/growth').send({ globalPaused: true });
    expect(gp.status, JSON.stringify(gp.body)).toBe(200);
    expect(await tick()).toEqual({ agents: 0 });
    expect((await a.get(W('/growth'))).body.agent.platformPaused).toBe(true);
    await staff.put('/api/admin/growth').send({ globalPaused: false }).expect(200);
  });

  it('respects the plan’s monthly prospect limit', async () => {
    const free = await makeUser({ name: 'Free Biz', plan: 'free' });
    const f = await loginAs(free);
    const res = await f.post(`/api/w/${free.ws.public_id}/growth/discover`);
    expect(res.status).toBe(402);
    expect(res.body.error.code).toBe('PLAN_LIMIT');
  });

  it('searches every place in one run and retries failed places within the hour', async () => {
    const agent = await agentRow();
    const settings =
      typeof agent.settings === 'string' ? JSON.parse(agent.settings) : agent.settings;
    await db('growth_agents')
      .where({ id: agent.id })
      .update({
        status: 'running',
        settings: JSON.stringify({
          ...settings,
          placeIndex: 0,
          places: ['Ikeja, Lagos', 'Texas', 'Atlantis Nowhere'],
        }),
      });
    const asked = [];
    setProspectSource(async ({ place }) => {
      asked.push(place);
      if (place === 'Texas')
        throw Object.assign(new Error('406 <html><title>406 Not Acceptable</title></html>'), {
          status: 406,
        });
      if (place === 'Atlantis Nowhere') return { listings: [], notFound: true };
      return { listings: [listing('Ikeja Grill', { city: 'Ikeja' })], country: 'NG' };
    });
    const r = await discover(agent.id);
    setProspectSource(async ({ limit }) => ({ listings: LISTINGS.slice(0, limit), country: 'NG' }));
    expect(asked).toEqual(['Ikeja, Lagos', 'Texas', 'Atlantis Nowhere']);
    expect(r).toMatchObject({ found: 1, searched: ['Ikeja, Lagos'] });
    const after = await agentRow();
    expect(after.last_error).toMatch(
      /Couldn’t search Texas right now \(the free map service is limiting/,
    );
    expect(after.last_error).toMatch(/couldn’t find “Atlantis Nowhere”/);
    expect(after.last_error).not.toMatch(/<html>/);
    const inMinutes = (new Date(after.next_discovery_at) - Date.now()) / 60_000;
    expect(inMinutes).toBeGreaterThan(50);
    expect(inMinutes).toBeLessThan(61);
    expect(await prospect('Ikeja Grill')).toBeTruthy();
  });

  it('parses pasted contacts', () => {
    const { entries, invalid } = parseContacts(
      'ada@lekkibakes.com, Ada, lekkibakes.com\nTunde <TUNDE@example.com>\n\nnot an email\nfriend@gmail.com',
    );
    expect(entries).toEqual([
      {
        email: 'ada@lekkibakes.com',
        phone: null,
        name: 'Ada',
        company: null,
        website: 'https://lekkibakes.com',
      },
      { email: 'tunde@example.com', phone: null, name: 'Tunde', company: null, website: null },
      { email: 'friend@gmail.com', phone: null, name: null, company: null, website: null },
    ]);
    expect(invalid).toEqual(['not an email']);
    // Phones, in any order, with or without an email.
    const ph = parseContacts('Ada, ada@shop.com, 0803 555 0100\nBisi, +234 812 345 6789\nnope 12');
    expect(ph.entries).toEqual([
      { email: 'ada@shop.com', phone: '0803 555 0100', name: 'Ada', company: null, website: null },
      { email: null, phone: '+234 812 345 6789', name: 'Bisi', company: null, website: null },
    ]);
    expect(ph.invalid).toEqual(['nope 12']);
    // A CSV exported from Excel / Google Sheets: read by its header row.
    const csv = parseContacts(
      'First Name,Last Name,Business,E-mail Address,Mobile Phone,Website\n' +
        'Ngozi,Eze,"Eze Foods, Ltd",ngozi@ezefoods.ng,08031112222,ezefoods.ng\n' +
        'Kunle,,,,0705 333 4444,\n' +
        'Nobody,,,,,\n',
    );
    expect(csv.entries).toEqual([
      {
        email: 'ngozi@ezefoods.ng',
        phone: '08031112222',
        name: 'Ngozi Eze',
        company: 'Eze Foods, Ltd',
        website: 'https://ezefoods.ng',
      },
      { email: null, phone: '0705 333 4444', name: 'Kunle', company: null, website: null },
    ]);
    expect(csv.invalid).toHaveLength(1);
  });

  it('reads phone and WhatsApp numbers from a business website', () => {
    const page = readPage(
      '<a href="tel:+2348035550100">Call</a> <a href="https://wa.me/2348091112222">Chat</a>' +
        '<p>Office: 0812 345 6789</p><script>var id = 08035550199</script>',
      'shop.ng',
    );
    expect(page.phones).toEqual([
      { number: '+2348035550100', kind: 'phone' },
      { number: '+2348091112222', kind: 'whatsapp' },
      { number: '0812 345 6789', kind: 'phone' },
    ]);
  });

  it('imports contacts with phone numbers: emails go to the agent, everyone goes to Contacts', async () => {
    const r = await a.post(W('/growth/prospects')).send({
      text:
        'Name,Email,Phone\n' +
        'Chidi Okafor,chidi@okaforlaw.example,0803 777 1234\n' +
        'Amaka (makeup),,0816 222 3333\n',
    });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body).toMatchObject({ added: 1, phoneOnly: 1 });
    await runJobs();
    const chidi = await db('contacts')
      .where({ workspace_id: owner.ws.id, email: 'chidi@okaforlaw.example' })
      .first();
    expect(chidi).toMatchObject({ name: 'Chidi Okafor', phone_e164: '+2348037771234' });
    const amaka = await db('contacts')
      .where({ workspace_id: owner.ws.id, phone_e164: '+2348162223333' })
      .first();
    expect(amaka).toMatchObject({ name: 'Amaka (makeup)', source: 'growth_agent', email: null });
    // Phone-only people aren't emailed (nothing to send to) and aren't on the agent's list.
    expect(
      await db('growth_prospects')
        .where({ workspace_id: owner.ws.id, name: 'Amaka (makeup)' })
        .first(),
    ).toBeUndefined();
    // Switched off: the agent keeps its list to itself.
    const agentRow = await db('growth_agents').where({ workspace_id: owner.ws.id }).first();
    const settings =
      typeof agentRow.settings === 'string' ? JSON.parse(agentRow.settings) : agentRow.settings;
    await db('growth_agents')
      .where({ id: agentRow.id })
      .update({ settings: JSON.stringify({ ...settings, addToContacts: false }) });
    await a.post(W('/growth/prospects')).send({ text: 'Tobi <tobi@quiet.example>' }).expect(201);
    await runJobs();
    expect(
      await db('contacts')
        .where({ workspace_id: owner.ws.id, email: 'tobi@quiet.example' })
        .first(),
    ).toBeUndefined();
    await db('growth_agents')
      .where({ id: agentRow.id })
      .update({ settings: JSON.stringify(settings) });
  });

  it('adds the user’s own contacts and writes to them personally', async () => {
    const r = await a.post(W('/growth/prospects')).send({
      text: 'Bisi <bisi@gmail.com>\ncousin@gmail.com\nbisi@gmail.com\nnoreply@shop.example\nbad line',
    });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body).toMatchObject({ added: 3, duplicates: 1, invalid: ['bad line'] });
    await runJobs();
    const bisi = await db('growth_prospects')
      .where({ workspace_id: owner.ws.id, email: 'bisi@gmail.com' })
      .first();
    expect(bisi).toMatchObject({
      source: 'manual',
      status: 'qualified',
      name: 'Bisi',
      fit_score: 100,
    });
    // Two gmail addresses aren't "the same business".
    const cousin = await db('growth_prospects')
      .where({ workspace_id: owner.ws.id, email: 'cousin@gmail.com' })
      .first();
    expect(cousin).toMatchObject({ status: 'qualified', name: 'cousin' });
    // Safety rules still apply.
    const noreply = await db('growth_prospects')
      .where({ workspace_id: owner.ws.id, email: 'noreply@shop.example' })
      .first();
    expect(noreply.status).toBe('skipped');
    // Greeting for a person, not a "team".
    const t = templateEmail(bisi, { offer: 'We help.', senderName: 'Ada' }, 1);
    expect(t.body).toMatch(/^Hi Bisi,/);
    expect(templateEmail(cousin, { offer: 'We help.' }, 1).body).toMatch(/^Hi there,/);
    expect(templateEmail(cousin, { offer: 'We help.' }, 1).subject).toBe('An idea for you');
    const bad = await a.post(W('/growth/prospects')).send({ text: 'nothing here' });
    expect(bad.status).toBe(422);
  });

  it('writes to the address an auto-reply suggests, and tries the next site address after a bounce', async () => {
    const r = await a.post(W('/growth/prospects')).send({
      text: 'El Alma <info@elalma.example>\nClosed Shop <info@closedshop.example>',
    });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    await runJobs();
    const byEmail = (email) =>
      db('growth_prospects').where({ workspace_id: owner.ws.id, email }).first();
    const sig = (p) => (typeof p.signals === 'string' ? JSON.parse(p.signals) : p.signals) ?? {};
    const jollof = await prospect('Jollof House');
    const {
      id: _id,
      public_id: _pid,
      ...base
    } = await db('email_threads').where({ id: jollof.thread_id }).first();
    const [threadId] = await db('email_threads').insert({
      ...base,
      public_id: newPublicId(),
      conversation_id: null,
    });

    // Auto-reply: another company's address is ignored, the same company's is used.
    let alma = await byEmail('info@elalma.example');
    await db('growth_prospects')
      .where({ id: alma.id })
      .update({ status: 'contacting', step: 1, thread_id: threadId });
    const ev = { workspaceId: owner.ws.id, threadId, emailId: 0, automated: true };
    await emit('email.received', { ...ev, kind: 'auto_reply', alternates: ['book@other.example'] });
    expect(await byEmail('info@elalma.example')).toMatchObject({ status: 'contacting', step: 1 });
    await emit('email.received', {
      ...ev,
      kind: 'auto_reply',
      alternates: ['reservations@elalma.example'],
    });
    alma = await prospect('El Alma');
    expect(alma).toMatchObject({
      email: 'reservations@elalma.example',
      status: 'qualified',
      step: 0,
      thread_id: null,
    });
    expect(sig(alma).redirect).toMatchObject({ from: 'info@elalma.example', why: 'auto_reply' });

    // Bounce: the next address from their website, then stop when none is left.
    const shop = await byEmail('info@closedshop.example');
    await db('growth_prospects')
      .where({ id: shop.id })
      .update({
        status: 'contacting',
        step: 1,
        signals: JSON.stringify({
          ...sig(shop),
          emails: ['info@closedshop.example', 'sales@closedshop.example'],
        }),
      });
    await emit('email.bounced', {
      workspaceId: owner.ws.id,
      addresses: ['info@closedshop.example'],
    });
    let after = await prospect('Closed Shop');
    expect(after).toMatchObject({
      email: 'sales@closedshop.example',
      status: 'qualified',
      step: 0,
    });
    expect(sig(after).redirect).toMatchObject({ why: 'bounce' });
    expect(
      await db('email_suppressions')
        .where({ workspace_id: owner.ws.id, address: 'info@closedshop.example' })
        .first(),
    ).toBeTruthy();
    await emit('email.bounced', {
      workspaceId: owner.ws.id,
      addresses: ['sales@closedshop.example'],
    });
    after = await prospect('Closed Shop');
    expect(after).toMatchObject({ email: 'sales@closedshop.example', status: 'bounced' });
  });

  it('keeps bounce emails out of the inbox and stops writing to that address', async () => {
    const { receiveEmail } = await import('../../src/modules/email/receive.js');
    const convs = await db('conversations').where({ workspace_id: owner.ws.id }).count({ n: '*' });
    const res = await receiveEmail({
      provider: 'mock',
      providerId: null,
      envelopeTo: ['hello@growth-owner.example.org'],
      from: { address: 'mailer-daemon@googlemail.com', name: 'Mail Delivery Subsystem' },
      to: [{ address: 'hello@growth-owner.example.org', name: '' }],
      cc: [],
      replyTo: null,
      subject: 'Delivery Status Notification (Failure)',
      messageId: 'dsn-1@mail.gmail.com',
      inReplyTo: null,
      references: [],
      date: new Date(),
      text: "Address not found\n\nYour message wasn't delivered to anthony@stridefit.example because the address couldn't be found.",
      html: null,
      headers: {},
      attachments: [],
      spamScore: 0,
      auth: { spf: 'pass', dkim: 'pass', dmarc: 'pass' },
    });
    expect(res.status).toBe('bounce');
    const after = await db('conversations').where({ workspace_id: owner.ws.id }).count({ n: '*' });
    expect(Number(after[0].n)).toBe(Number(convs[0].n));
    expect(
      await db('email_suppressions')
        .where({ workspace_id: owner.ws.id, address: 'anthony@stridefit.example' })
        .first(),
    ).toBeTruthy();
  });

  it('keeps workspaces apart', async () => {
    const other = await makeUser({ name: 'Other Biz' });
    const o = await loginAs(other);
    const p = await prospect('Jollof House');
    const res = await o
      .patch(`/api/w/${other.ws.public_id}/growth/prospects/${p.public_id}`)
      .send({ action: 'exclude' });
    expect(res.status).toBe(404);
    expect((await o.get(`/api/w/${other.ws.public_id}/growth/prospects`)).body.total).toBe(0);
  });
});
