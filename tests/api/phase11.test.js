import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { makeUser, loginAs, resetState, getApp, db, lastEmailTo } from '../helpers/index.js';
import { newPublicId } from '../../src/lib/ids.js';
import { topics } from '../../src/modules/analytics/service.js';
import { digestDue, sendDigest } from '../../src/modules/analytics/jobs.js';
import { setProviderFetch } from '../../src/adapters/http.js';
import { setSetting, setSecret } from '../../src/modules/platform/settings.service.js';

describe('Phase 11: analytics, developer API, help centre, domains waitlist', () => {
  let owner;
  let a;
  let ws;
  let pub;
  const W = (p) => `/api/w/${ws}${p}`;

  beforeAll(async () => {
    owner = await makeUser({ name: 'Metric Mart', plan: 'growth' });
    a = await loginAs(owner);
    ws = owner.ws.public_id;
    pub = request(await getApp());
    // A paid order today and one 40 days ago (outside 30d), a contact, a conversation with questions.
    const now = new Date();
    const [contactId] = await db('contacts').insert({
      public_id: newPublicId(),
      workspace_id: owner.ws.id,
      name: 'Ada',
      email: 'ada@metric.example',
      lifecycle: 'lead',
    });
    const [channelId] = await db('channels').insert({
      public_id: newPublicId(),
      workspace_id: owner.ws.id,
      type: 'web',
      provider: 'web',
      name: 'Website',
      status: 'active',
    });
    const [convId] = await db('conversations').insert({
      public_id: newPublicId(),
      workspace_id: owner.ws.id,
      channel_id: channelId,
      contact_id: contactId,
      status: 'open',
      last_message_at: now,
    });
    for (const [i, body] of [
      'How much is delivery to Abuja?',
      'how much is delivery to abuja',
      'What time do you open on Sunday?',
      'Do you sell solar inverters please',
    ].entries())
      await db('messages').insert({
        public_id: newPublicId(),
        workspace_id: owner.ws.id,
        conversation_id: convId,
        direction: 'in',
        sender: 'contact',
        type: 'text',
        body,
        created_at: new Date(now.getTime() - i * 1000),
      });
    await db('messages').insert({
      public_id: newPublicId(),
      workspace_id: owner.ws.id,
      conversation_id: convId,
      direction: 'out',
      sender: 'bot',
      type: 'text',
      body: 'Delivery to Abuja is ₦3,500.',
    });
    let n = 1;
    for (const [total, paidAt] of [
      [1250000, now],
      [500000, new Date(now.getTime() - 40 * 86400000)],
    ])
      await db('orders').insert({
        public_id: newPublicId(),
        workspace_id: owner.ws.id,
        number: n++,
        token: newPublicId().toLowerCase(),
        channel: 'whatsapp',
        conversation_id: convId,
        status: 'completed',
        payment_status: 'paid',
        fulfilment: 'none',
        subtotal: total,
        discount: 0,
        delivery_fee: 0,
        total,
        currency: 'NGN',
        paid_at: paidAt,
        created_at: paidAt,
      });
    const bot = await a.post(W('/bots')).send({ name: 'Bot' });
    const botId = (await db('bots').where({ public_id: bot.body.bot.id }).first()).id;
    await db('unanswered_questions').insert({
      public_id: newPublicId(),
      workspace_id: owner.ws.id,
      bot_id: botId,
      question: 'Do you sell solar inverters?',
      question_hash: 'f'.repeat(64),
      times_asked: 3,
      last_asked_at: now,
    });
  });
  beforeEach(resetState);

  it('groups questions into themes without AI', () => {
    const t = topics([
      'how much is it',
      'what is the price of rice',
      'do you deliver to Ikeja',
      'inverter battery',
      'inverter warranty',
      'hmm',
    ]);
    expect(t[0]).toMatchObject({ label: 'Prices & costs', count: 2 });
    expect(t.find((x) => x.label === 'Delivery & shipping').count).toBe(1);
    expect(t.find((x) => x.label === 'About “inverter”').count).toBe(2);
    expect(t.at(-1).label).toBe('Other');
  });

  it('reports revenue first, questions, topics, CSV and PDF', async () => {
    const r = await a.get(W('/analytics?range=30d'));
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const o = r.body.overview;
    expect(o.revenue).toMatchObject({ total: 1250000, viaChat: 1250000, orders: 1 });
    expect(o.revenue.byChannel).toEqual({ whatsapp: 1250000 });
    expect(o.series).toHaveLength(30);
    expect(o.series.at(-1).revenue).toBe(1250000);
    expect(o.kpis.conversations.value).toBe(1);
    expect(o.kpis.aiResolved).toMatchObject({ value: 1, rate: 100 });
    expect(o.kpis.leads.value).toBeGreaterThanOrEqual(1);
    const q = r.body.questions;
    expect(q.top[0]).toMatchObject({ count: 2 });
    expect(q.top[0].question.toLowerCase()).toContain('delivery to abuja');
    expect(q.unanswered[0]).toMatchObject({ question: 'Do you sell solar inverters?', count: 3 });
    expect(q.topics.map((x) => x.label)).toEqual(
      expect.arrayContaining(['Delivery & shipping', 'Opening hours']),
    );
    const ninety = await a.get(W('/analytics?range=90d'));
    expect(ninety.body.overview.revenue.total).toBe(1750000);

    const csv = await a.get(W('/analytics/export.csv?range=7d'));
    expect(csv.status).toBe(200);
    expect(csv.headers['content-type']).toContain('text/csv');
    expect(csv.text.split('\n')[0]).toBe('date,revenue,currency,conversations,new_contacts');
    expect(csv.text).toContain(',12500.00,NGN,');
    const pdf = await a.get(W('/analytics/report.pdf')).buffer(true);
    expect(pdf.status).toBe(200);
    expect(pdf.headers['content-type']).toBe('application/pdf');
    expect(String(pdf.body.slice(0, 5))).toBe('%PDF-');
  });

  it('sends the weekly digest on Monday morning, once, and can be turned off', async () => {
    const monday9 = new Date('2026-12-14T08:00:00Z'); // 09:00 in Lagos
    const sunday = new Date('2026-12-13T08:00:00Z');
    const fresh = await db('workspaces').where({ id: owner.ws.id }).first();
    expect(digestDue(fresh, sunday)).toBe(false);
    expect(digestDue(fresh, monday9)).toBe(true);
    expect(await sendDigest(fresh, new Date())).toBe(1);
    const mail = await lastEmailTo(owner.email, 'weekly_digest');
    expect(mail.vars.details).toContain('Do you sell solar inverters?');
    const after = await db('workspaces').where({ id: owner.ws.id }).first();
    expect(digestDue(after, new Date(Date.now() + 2 * 86400000))).toBe(false);
    const off = await a.put(W('/analytics/digest')).send({ weeklyDigest: false });
    expect(off.body.digest.weeklyDigest).toBe(false);
    const later = await db('workspaces').where({ id: owner.ws.id }).first();
    expect(digestDue(later, new Date(Date.now() + 14 * 86400000))).toBe(false);
  });

  it('issues scoped API keys that read the workspace through /api/v1', async () => {
    const bad = await a.post(W('/developer/keys')).send({ name: 'x', scopes: [] });
    expect(bad.status).toBe(422);
    const k = await a
      .post(W('/developer/keys'))
      .send({ name: 'Zapier', scopes: ['contacts:read', 'contacts:write', 'orders:read'] });
    expect(k.status, JSON.stringify(k.body)).toBe(201);
    expect(k.body.secret).toMatch(/^sk_live_/);
    const list = await a.get(W('/developer/keys'));
    expect(list.body.keys[0]).toMatchObject({ name: 'Zapier', prefix: k.body.secret.slice(0, 12) });
    expect(JSON.stringify(list.body)).not.toContain(k.body.secret);
    const row = await db('api_keys').where({ public_id: k.body.key.id }).first();
    expect(row.key_hash).not.toContain(k.body.secret);

    const auth = { Authorization: `Bearer ${k.body.secret}` };
    expect((await pub.get('/api/v1/me')).status).toBe(401);
    expect((await pub.get('/api/v1/me').set({ Authorization: 'Bearer sk_live_nope' })).status).toBe(
      401,
    );
    const me = await pub.get('/api/v1/me').set(auth);
    expect(me.body.workspace).toMatchObject({ id: ws, currency: 'NGN' });

    const contacts = await pub.get('/api/v1/contacts').set(auth);
    expect(contacts.status).toBe(200);
    expect(contacts.body.data.some((c) => c.email === 'ada@metric.example')).toBe(true);
    const made = await pub
      .post('/api/v1/contacts')
      .set(auth)
      .send({ name: 'Bola', email: 'bola@lead.example', note: 'From the website form' });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    expect(made.body).toMatchObject({ created: true, data: { name: 'Bola', source: 'api' } });
    const again = await pub.post('/api/v1/contacts').set(auth).send({ email: 'bola@lead.example' });
    expect(again.status).toBe(200);
    expect(again.body.created).toBe(false);
    expect((await pub.post('/api/v1/contacts').set(auth).send({ name: 'x' })).status).toBe(422);
    const one = await pub.get(`/api/v1/contacts/${made.body.data.id}`).set(auth);
    expect(one.body.data.email).toBe('bola@lead.example');

    const orders = await pub.get('/api/v1/orders?per=1').set(auth);
    expect(orders.body).toMatchObject({ per: 1, total: 2 });
    expect(orders.body.data[0]).toMatchObject({ total: expect.any(Number), currency: 'NGN' });
    // Scope missing → 403.
    const conv = await pub.get('/api/v1/conversations').set(auth);
    expect(conv.status).toBe(403);
    expect(conv.body.error.message).toContain('conversations:read');

    // Another workspace's contact is invisible.
    const other = await makeUser({ name: 'Other Shop' });
    const [cid] = await db('contacts').insert({
      public_id: newPublicId(),
      workspace_id: other.ws.id,
      name: 'Secret',
    });
    const otherId = (await db('contacts').where({ id: cid }).first()).public_id;
    expect((await pub.get(`/api/v1/contacts/${otherId}`).set(auth)).status).toBe(404);

    const spec = await pub.get('/api/v1/openapi.json');
    expect(spec.body.openapi).toBe('3.1.0');
    expect(Object.keys(spec.body.paths)).toContain('/contacts');
    const docs = await pub.get('/developers');
    expect(docs.status).toBe(200);
    expect(docs.text).toContain('/contacts');

    const used = await a.get(W('/developer/keys'));
    expect(used.body.keys[0].requests).toBeGreaterThan(3);
    await a.delete(W(`/developer/keys/${k.body.key.id}`)).expect(200);
    expect((await pub.get('/api/v1/me').set(auth)).status).toBe(401);
  });

  it('opens a support ticket, staff reply by email, customer answers back', async () => {
    const arts = await a.get(W('/help/articles'));
    expect(arts.status).toBe(200);
    expect(arts.body.articles.length).toBeGreaterThan(15);
    expect(JSON.stringify(arts.body)).not.toContain('{brand}');
    const t = await a.post(W('/help/tickets')).send({
      subject: 'WhatsApp not replying',
      category: 'problem',
      body: 'Since this morning the AI does not answer on WhatsApp.',
      page: '/app/w/x/channels',
    });
    expect(t.status, JSON.stringify(t.body)).toBe(201);
    expect(t.body.ticket).toMatchObject({ status: 'open', messages: [{ author: 'customer' }] });

    const staff = await makeUser({ platformRole: 'support', workspace: false, twoFactor: true });
    const s = await loginAs(staff);
    const list = await s.get('/api/admin/support/tickets');
    expect(list.body.tickets.some((x) => x.id === t.body.ticket.id)).toBe(true);
    const r = await s
      .post(`/api/admin/support/tickets/${t.body.ticket.id}/replies`)
      .send({ body: 'Please reconnect your number in Channels.' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.ticket.status).toBe('waiting');
    const mail = await lastEmailTo(owner.email, 'support_ticket');
    expect(mail.vars.message).toContain('reconnect');

    const back = await a
      .post(W(`/help/tickets/${t.body.ticket.id}/replies`))
      .send({ body: 'Done, it works now. Thanks!' });
    expect(back.body.ticket.status).toBe('open');
    expect(back.body.ticket.messages.map((m) => m.author)).toEqual([
      'customer',
      'staff',
      'customer',
    ]);
    const solved = await s
      .post(`/api/admin/support/tickets/${t.body.ticket.id}/replies`)
      .send({ status: 'solved' });
    expect(solved.body.ticket.status).toBe('solved');
  });

  it('joins the Domains & Hosting waitlist; admin sees it and tests the registrar', async () => {
    expect((await a.get(W('/waitlist/domains'))).body.joined).toBe(false);
    const j = await a.post(W('/waitlist/domains')).send({ note: 'I need a .ng domain' });
    expect(j.body).toMatchObject({ joined: true, already: false });
    expect((await a.post(W('/waitlist/domains')).send({})).body.already).toBe(true);
    expect((await a.get(W('/waitlist/domains'))).body.joined).toBe(true);

    const staff = await makeUser({ platformRole: 'owner', workspace: false, twoFactor: true });
    const s = await loginAs(staff);
    const wl = await s.get('/api/admin/waitlist/domains');
    expect(wl.body.entries.find((e) => e.email === owner.email)).toMatchObject({
      note: 'I need a .ng domain',
    });
    const demo = await s.post('/api/admin/domains/test').send({ domain: 'metricmart.com' });
    expect(demo.body).toMatchObject({ ok: true, provider: 'demo', check: [{ available: true }] });

    // Namecheap: XML API, errors surfaced.
    await setSetting('domains', {
      provider: 'namecheap',
      namecheap: { apiUser: 'shopuser', clientIp: '1.2.3.4', sandbox: true },
    });
    await setSecret('domains.namecheap.apiKey', 'nc-key-123');
    const urls = [];
    setProviderFetch(async (url) => {
      urls.push(String(url));
      const cmd = new URL(url).searchParams.get('Command');
      const xml =
        cmd === 'namecheap.users.getBalances'
          ? '<ApiResponse Status="OK"><CommandResponse><UserGetBalancesResult Currency="USD" AvailableBalance="42.50" /></CommandResponse></ApiResponse>'
          : '<ApiResponse Status="OK"><CommandResponse><DomainCheckResult Domain="metricmart.com" Available="false" IsPremiumName="false" /></CommandResponse></ApiResponse>';
      return new Response(xml, { status: 200 });
    });
    try {
      const nc = await s.post('/api/admin/domains/test').send({ domain: 'metricmart.com' });
      expect(nc.body).toMatchObject({
        ok: true,
        provider: 'namecheap',
        balance: '42.50',
        currency: 'USD',
        check: [{ domain: 'metricmart.com', available: false }],
      });
      expect(urls[0]).toContain('https://api.sandbox.namecheap.com/xml.response?');
      expect(urls[0]).toContain('ApiUser=shopuser');
      setProviderFetch(
        async () =>
          new Response(
            '<ApiResponse Status="ERROR"><Errors><Error Number="1011150">Invalid request IP</Error></Errors></ApiResponse>',
          ),
      );
      const fail = await s.post('/api/admin/domains/test').send({});
      expect(fail.status).toBe(502);
      expect(fail.body.error.message).toContain('Invalid request IP');
    } finally {
      setProviderFetch(null);
      await setSetting('domains', { provider: 'demo' });
      await setSecret('domains.namecheap.apiKey', '');
    }
  });

  it('speaks the homepage intro unless the admin turned it off; guide pages render', async () => {
    const app = await getApp();
    const home = await request(app).get('/');
    expect(home.status).toBe(200);
    expect(home.text).toContain('id="voice-intro"');
    expect(home.text).toContain('data-autoplay="1"');
    expect(home.text).toContain('/js/voice-intro.js');
    expect(home.text).toMatch(/data-text="Hello, and welcome to [^"]+\./);
    // No inline code (the JSON-LD data block is not executable).
    expect(home.text).not.toMatch(/<script(?![^>]*(?:src=|ld\+json))[^>]*>[^<]+<\/script>/);

    await setSetting('marketing', { voiceIntro: { text: 'Custom words.', autoplay: false } });
    const custom = await request(app).get('/');
    expect(custom.text).toContain('data-text="Custom words."');
    expect(custom.text).toContain('data-autoplay="0"');

    await setSetting('marketing', { voiceIntro: { enabled: false } });
    expect((await request(app).get('/')).text).not.toContain('id="voice-intro"');
    await setSetting('marketing', { voiceIntro: { enabled: true, autoplay: true, text: '' } });

    const guide = await request(app).get('/guide');
    expect(guide.status).toBe(200);
    expect(guide.text).toContain('/guide/create-account');
    expect((await request(app).get('/guide?q=whatsapp')).text).toContain('WhatsApp');
    expect((await request(app).get('/guide/create-account')).status).toBe(200);
    expect((await request(app).get('/guide/nope')).status).toBe(404);
    expect((await request(app).get('/developers')).text).toContain('/api/v1');
  });
});
