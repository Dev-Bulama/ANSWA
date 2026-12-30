import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import JSZip from 'jszip';
import {
  makeUser,
  loginAs,
  resetState,
  drainJobs,
  parseSse,
  getApp,
  db,
} from '../helpers/index.js';
import { setFetcher, getFetcher } from '../../src/modules/kb/crawler.js';
import { signVisitorToken } from '../../src/modules/widget/token.js';

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);
const VISITOR = 'visitor-abcdef123456';
const jobPayload = (j) => (typeof j.payload === 'string' ? JSON.parse(j.payload) : j.payload);

const HOME = `<!doctype html><html lang="en"><head><title>Mama Put Lagos | Home</title>
<meta name="description" content="Affordable home-cooked meals in Ikeja with same-day delivery.">
<meta name="theme-color" content="#B45309"><meta property="og:site_name" content="Mama Put Lagos">
</head><body><header><nav><a href="/">Home</a><a href="/menu">Our Menu</a><a href="/delivery">Delivery</a></nav></header>
<main><h1>Mama Put Lagos</h1><p>We cook fresh jollof rice, egusi soup and pounded yam every day in Ikeja. Order for delivery anywhere in Lagos.</p>
<p>Call us on <a href="tel:+2348035550199">0803 555 0199</a> or WhatsApp <a href="https://wa.me/2348035550199">us</a>.</p>
<h2>Prices</h2><p>Jollof rice and chicken costs ₦3,000. Egusi soup with pounded yam costs ₦3,500.</p>
<h2>Opening hours</h2><p>We are open every day from 8am to 9pm.</p></main></body></html>`;

function fakeSite(pages) {
  return async (url) => {
    const u = new URL(url);
    const body = pages[u.pathname];
    if (body === undefined)
      return { status: 404, headers: { 'content-type': 'text/html' }, url, text: () => 'nope' };
    return {
      status: 200,
      headers: { 'content-type': u.pathname === '/robots.txt' ? 'text/plain' : 'text/html' },
      url,
      text: () => body,
    };
  };
}

describe('website chat widget', () => {
  let owner;
  let a;
  let ws;
  let bot;
  let pub;
  const original = getFetcher();
  const W = (path) => `/api/widget/${bot.id}${path}`;

  async function session(origin, extra = {}) {
    let r = pub.post(W('/session'));
    if (origin) r = r.set('Origin', origin);
    return r.send({ visitorId: VISITOR, ...extra });
  }
  async function say(token, text, files) {
    const res = await pub
      .post(W('/messages'))
      .set('x-widget-token', token)
      .send({ text, ...(files ? { files } : {}) });
    return { status: res.status, body: res.body, events: parseSse(res.text) };
  }

  beforeAll(async () => {
    owner = await makeUser({ name: 'Ada Kitchen', plan: 'growth' });
    a = await loginAs(owner);
    ws = owner.ws.public_id;
    bot = (await a.post(`/api/w/${ws}/bots`).send({ name: 'Ada Assistant' })).body.bot;
    await a.post(`/api/w/${ws}/bots/${bot.id}/sources`).send({
      type: 'text',
      title: 'Kitchen FAQ',
      text: 'We deliver to Yaba and Surulere every day. Delivery to Yaba costs ₦1,500.\n\nWe are open Monday to Saturday from 9am to 10pm.',
    });
    await drainJobs();
    pub = request(await getApp());
  });
  beforeEach(resetState);
  afterEach(() => setFetcher(original));

  it('serves public config with CORS and records where it is installed', async () => {
    const r = await pub
      .get(W('/config?page=https://adakitchen.example/menu'))
      .set('Origin', 'https://adakitchen.example');
    expect(r.status).toBe(200);
    expect(r.headers['access-control-allow-origin']).toBe('https://adakitchen.example');
    expect(r.body.config).toMatchObject({ key: bot.id, name: 'Ada Assistant', online: true });
    expect(r.body.config.poweredBy.name).toBeTruthy();
    expect(r.body.config).not.toHaveProperty('allowedDomains');
    const inst = await db('widget_installs').where({ host: 'adakitchen.example' }).first();
    expect(inst.last_page_url).toBe('https://adakitchen.example/menu');
    // Previews and our own pages don't count as installs.
    await pub.get(W('/config?mode=preview')).set('Origin', 'https://preview.example');
    expect(await db('widget_installs').where({ host: 'preview.example' }).first()).toBeUndefined();
    const ov = await a.get(`/api/w/${ws}/overview`);
    expect(ov.body.checklist.find((c) => c.key === 'install').done).toBe(true);
  });

  it('enforces the domain allow-list (including preflight)', async () => {
    const p = await a
      .patch(`/api/w/${ws}/bots/${bot.id}/widget`)
      .send({ allowedDomains: ['*.adakitchen.example'] });
    expect(p.status).toBe(200);
    const bad = await pub.get(W('/config')).set('Origin', 'https://evil.example');
    expect(bad.status).toBe(403);
    expect(bad.body.error.code).toBe('DOMAIN_NOT_ALLOWED');
    const pre = await pub.options(W('/session')).set('Origin', 'https://evil.example');
    expect(pre.status).toBe(403);
    const ok = await pub.options(W('/session')).set('Origin', 'https://shop.adakitchen.example');
    expect(ok.status).toBe(204);
    expect(ok.headers['access-control-allow-headers']).toContain('x-widget-token');
    expect((await session('https://adakitchen.example')).status).toBe(200);
    await a.patch(`/api/w/${ws}/bots/${bot.id}/widget`).send({ allowedDomains: [] });
  });

  it('chats: streams the AI reply, stores both messages and resumes the session', async () => {
    const s = await session();
    expect(s.status).toBe(200);
    expect(s.body.messages).toEqual([]);
    const r = await say(s.body.token, 'Do you deliver to Yaba?');
    expect(r.status).toBe(200);
    const kinds = r.events.map((e) => e.event);
    expect(kinds[0]).toBe('ack');
    expect(kinds).toContain('delta');
    const done = r.events.find((e) => e.event === 'done').data;
    expect(done.message.from).toBe('bot');
    expect(done.message.text).toMatch(/Yaba/);

    const again = await pub
      .post(W('/session'))
      .set('x-widget-token', s.body.token)
      .send({ visitorId: 'someone-else-1234' });
    expect(again.body.conversationId).toBe(s.body.conversationId);
    expect(again.body.messages.map((m) => m.from)).toEqual(['visitor', 'bot']);
    const poll = await pub
      .get(W(`/messages?after=${again.body.messages[0].id}`))
      .set('x-widget-token', s.body.token);
    expect(poll.body.messages).toHaveLength(1);

    const conv = await db('conversations').where({ public_id: s.body.conversationId }).first();
    expect(conv.unread).toBe(1);
    expect(conv.last_inbound_at).toBeTruthy();
    const channel = await db('channels').where({ id: conv.channel_id }).first();
    expect(channel).toMatchObject({ type: 'web', external_id: bot.id });
    const usage = await db('usage_events')
      .where({ workspace_id: owner.ws.id, kind: 'chat' })
      .count({ n: '*' })
      .first();
    expect(Number(usage.n)).toBeGreaterThan(0);
  });

  it('rejects bad, foreign and tampered tokens', async () => {
    const s = await session();
    const noTok = await pub.get(W('/messages'));
    expect(noTok.status).toBe(401);
    const tampered = `${s.body.token.slice(0, -2)}xx`;
    expect((await pub.get(W('/messages')).set('x-widget-token', tampered)).status).toBe(401);
    const other = signVisitorToken({
      conversation: s.body.conversationId,
      bot: '01ARZ3NDEKTSV4RRFFQ69G5FAV',
      visitor: VISITOR,
    });
    expect((await pub.get(W('/messages')).set('x-widget-token', other)).status).toBe(401);
    expect((await pub.post(W('/session')).send({ visitorId: 'x' })).status).toBe(422);
    expect((await pub.get('/api/widget/01ARZ3NDEKTSV4RRFFQ69G5FAV/config')).status).toBe(404);
  });

  it('pre-chat details make the visitor a lead', async () => {
    const s = await pub.post(W('/session')).send({
      visitorId: 'lead-visitor-123456',
      profile: { name: 'Kunle', email: 'kunle@mail.example', phone: '+234 803 555 0100' },
    });
    const conv = await db('conversations').where({ public_id: s.body.conversationId }).first();
    const contact = await db('contacts').where({ id: conv.contact_id }).first();
    expect(contact).toMatchObject({
      name: 'Kunle',
      email: 'kunle@mail.example',
      phone_e164: '+2348035550100',
      lifecycle: 'lead',
      source: 'widget',
    });
    // The visitor is thanked by first name.
    expect(s.body.messages.at(-1)).toMatchObject({
      from: 'bot',
      text: 'Thanks Kunle! We’ve got your details. How can we help you today?',
    });
    const p = await pub
      .post(W('/profile'))
      .set('x-widget-token', s.body.token)
      .send({ email: 'not-an-email' });
    expect(p.status).toBe(422);
  });

  it('“talk to a person” pauses the bot and alerts the team', async () => {
    const s = await session();
    const h = await pub.post(W('/handoff')).set('x-widget-token', s.body.token).send({});
    expect(h.status).toBe(200);
    expect(h.body.message.from).toBe('system');
    const conv = await db('conversations').where({ public_id: s.body.conversationId }).first();
    expect(conv).toMatchObject({ bot_paused: 1, handoff_reason: 'manual' });
    const note = await db('notifications')
      .where({ user_id: owner.user.id, type: 'handoff' })
      .orderBy('id', 'desc')
      .first();
    expect(note.link).toContain(s.body.conversationId);
    // A second click doesn't duplicate the system message.
    expect(
      (await pub.post(W('/handoff')).set('x-widget-token', s.body.token).send({})).body.message,
    ).toBeNull();
    // With the bot paused, messages wait for a person.
    const r = await say(s.body.token, 'Hello, anyone there?');
    expect(r.events.map((e) => e.event)).toEqual(['ack', 'queued']);
  });

  it('asking for a human in chat hands off too', async () => {
    const s = await session();
    const r = await say(s.body.token, 'I want to speak to a human please');
    const done = r.events.find((e) => e.event === 'done').data;
    expect(done.handoff).toBe('asked');
    expect(await db('handoffs').where({ reason: 'asked' }).first()).toBeTruthy();
  });

  it('uploads a photo and attaches it to a message; other conversations’ files are refused', async () => {
    const s = await session();
    const up = await pub
      .post(W('/upload'))
      .set('x-widget-token', s.body.token)
      .set('content-type', 'image/png')
      .set('x-filename', 'cake.png')
      .send(PNG);
    expect(up.status, JSON.stringify(up.body)).toBe(201);
    const r = await say(s.body.token, '', [up.body.file.id]);
    expect(r.events[0].data.message.files[0]).toMatchObject({
      name: 'cake.png',
      mime: 'image/png',
    });
    expect(r.events.map((e) => e.event)).toEqual(['ack', 'queued']);
    const other = await pub.post(W('/session')).send({ visitorId: 'another-visitor-9999' });
    const steal = await say(other.body.token, 'look', [up.body.file.id]);
    expect(steal.status).toBe(404);
    const exe = await pub
      .post(W('/upload'))
      .set('x-widget-token', s.body.token)
      .set('content-type', 'application/octet-stream')
      .send(Buffer.from('MZ fake exe'));
    expect(exe.status).toBe(415);
  });

  it('transcribes voice notes (Demo Mode), rates and emails transcripts', async () => {
    const s = await session();
    await say(s.body.token, 'What time do you open?');
    const stt = await pub
      .post(W('/stt'))
      .set('x-widget-token', s.body.token)
      .set('content-type', 'audio/webm')
      .set('x-voice-seconds', '4')
      .send(Buffer.from('fake-webm-audio'));
    expect(stt.status).toBe(200);
    expect(stt.body.text).toBeTruthy();
    expect(
      await db('usage_events').where({ workspace_id: owner.ws.id, kind: 'stt' }).first(),
    ).toBeTruthy();
    // WhatsApp-style voice note (D-218): stored, transcribed, answered, and playable in the inbox.
    const note = await pub
      .post(W('/voice-note'))
      .set('x-widget-token', s.body.token)
      .set('content-type', 'audio/webm;codecs=opus')
      .set('x-voice-seconds', '6')
      .send(Buffer.alloc(2048, 7));
    expect(note.status).toBe(201);
    expect(note.body.file.mime).toBe('audio/webm');
    expect(note.body.text).toBeTruthy();
    const vres = await pub
      .post(W('/messages'))
      .set('x-widget-token', s.body.token)
      .send({ text: note.body.text, files: [note.body.file.id], voiceSeconds: 6 });
    const vev = parseSse(vres.text);
    const ack = vev.find((e) => e.event === 'ack').data.message;
    expect(ack).toMatchObject({ type: 'audio', seconds: 6, text: note.body.text });
    expect(ack.files[0].mime).toBe('audio/webm');
    // The assistant answers a voice note with a voice note (D-219), words underneath.
    const reply = vev.find((e) => e.event === 'done').data.message;
    expect(reply.files[0].mime).toMatch(/^audio\//);
    expect(reply.seconds).toBeGreaterThan(0);
    expect(reply.text).toBeTruthy();
    expect(
      await db('usage_events').where({ workspace_id: owner.ws.id, kind: 'tts' }).first(),
    ).toBeTruthy();
    // A typed question gets a typed answer unless the business asks for voice always.
    const typed = (await say(s.body.token, 'Do you deliver?')).events.find(
      (e) => e.event === 'done',
    ).data.message;
    expect(typed.files).toHaveLength(0);
    const thread = await a.get(`/api/w/${ws}/inbox/conversations/${s.body.conversationId}`);
    const inInbox = thread.body.messages.find((m) => m.id === ack.id);
    expect(inInbox).toMatchObject({ type: 'audio', seconds: 6, meta: { transcribed: true } });
    expect(inInbox.files[0].url).toContain('/files/');
    expect(
      (
        await pub
          .post(W('/voice-note'))
          .set('x-widget-token', s.body.token)
          .set('content-type', 'image/png')
          .send(Buffer.alloc(2048, 7))
      ).status,
    ).toBe(415);
    const bad = await pub
      .post(W('/stt'))
      .set('x-widget-token', s.body.token)
      .set('content-type', 'text/plain')
      .send('hi');
    expect(bad.status).toBe(415);

    expect(
      (await pub.post(W('/rating')).set('x-widget-token', s.body.token).send({ rating: 6 })).status,
    ).toBe(422);
    await pub
      .post(W('/rating'))
      .set('x-widget-token', s.body.token)
      .send({ rating: 5, comment: 'Fast!' });
    expect(
      (await db('conversations').where({ public_id: s.body.conversationId }).first()).rating,
    ).toBe(5);

    const t = await pub
      .post(W('/transcript'))
      .set('x-widget-token', s.body.token)
      .send({ email: 'guest@mail.example' });
    expect(t.status).toBe(200);
    const job = await db('jobs').where({ name: 'mail.send' }).orderBy('id', 'desc').first();
    const payload = jobPayload(job);
    expect(payload).toMatchObject({ template: 'chat_transcript', to: 'guest@mail.example' });
    expect(payload.vars.transcript).toContain('What time do you open?');
    expect(payload.vars.transcript).not.toContain('<script');
  });

  it('escapes visitor text in transcripts', async () => {
    const s = await session();
    await pub.post(W('/handoff')).set('x-widget-token', s.body.token).send({});
    await say(s.body.token, '<script>alert(1)</script>');
    await pub
      .post(W('/transcript'))
      .set('x-widget-token', s.body.token)
      .send({ email: 'x@mail.example' });
    const job = await db('jobs').where({ name: 'mail.send' }).orderBy('id', 'desc').first();
    expect(jobPayload(job).vars.transcript).toContain('&lt;script&gt;');
  });

  it('a paused bot queues messages instead of replying', async () => {
    await a.patch(`/api/w/${ws}/bots/${bot.id}`).send({ status: 'paused' });
    const s = await session();
    const r = await say(s.body.token, 'Hello?');
    expect(r.events.map((e) => e.event)).toEqual(['ack', 'queued']);
    await a.patch(`/api/w/${ws}/bots/${bot.id}`).send({ status: 'active' });
  });
});

describe('widget settings, install tools and channels', () => {
  let free;
  let fa;
  let fbot;
  let owner;
  let a;
  let bot;
  const original = getFetcher();

  beforeAll(async () => {
    free = await makeUser({ name: 'Free Biz', plan: 'free' });
    fa = await loginAs(free);
    fbot = (await fa.post(`/api/w/${free.ws.public_id}/bots`).send({ name: 'Free Bot' })).body.bot;
    owner = await makeUser({ name: 'Pro Biz', plan: 'pro' });
    a = await loginAs(owner);
    bot = (await a.post(`/api/w/${owner.ws.public_id}/bots`).send({ name: 'Pro Bot' })).body.bot;
  });
  beforeEach(resetState);
  afterEach(() => setFetcher(original));

  it('reads and saves the widget config with validation', async () => {
    const base = `/api/w/${owner.ws.public_id}/bots/${bot.id}/widget`;
    const g = await a.get(base);
    expect(g.body.embed.snippet).toContain(`data-bot="${bot.id}"`);
    expect(g.body.gates).toMatchObject({ canRemoveBranding: true, canCustomCss: true });
    const bad = await a
      .patch(base)
      .send({ color: 'red', whatsappNumber: 'call me', allowedDomains: ['not a domain'] });
    expect(bad.status).toBe(422);
    expect(Object.keys(bad.body.error.details.fields)).toEqual(
      expect.arrayContaining(['color', 'whatsappNumber']),
    );
    const ok = await a.patch(base).send({
      color: '#123456',
      quickReplies: ['Menu', 'Hours'],
      businessHours: { enabled: true, days: { sun: [] } },
      removeBranding: true,
      customCss: '.head{font-weight:700}',
    });
    expect(ok.status).toBe(200);
    expect(ok.body.config).toMatchObject({
      color: '#123456',
      quickReplies: ['Menu', 'Hours'],
      removeBranding: true,
    });
    expect(ok.body.config.businessHours.days.mon).toEqual([['09:00', '17:00']]);
    const cfg = await request(await getApp()).get(`/api/widget/${bot.id}/config`);
    expect(cfg.body.config.poweredBy).toBeNull();
    expect(cfg.body.config.customCss).toBe('.head{font-weight:700}');
    const evil = await a
      .patch(base)
      .send({ customCss: '@import url(https://evil.example/x.css);' });
    expect(evil.status).toBe(422);
  });

  it('gates branding removal and custom CSS by plan', async () => {
    const base = `/api/w/${free.ws.public_id}/bots/${fbot.id}/widget`;
    const r = await fa.patch(base).send({ removeBranding: true });
    expect(r.status).toBe(402);
    expect(r.body.error.cta).toContain('upgrade');
    expect((await fa.patch(base).send({ customCss: 'a{}' })).status).toBe(402);
    expect((await fa.patch(base).send({ removeBranding: false, color: '#222222' })).status).toBe(
      200,
    );
  });

  it('checks a site for the snippet', async () => {
    setFetcher(
      fakeSite({
        '/': `<html><body>Hi<script src="http://localhost:3000/widget.js" data-bot="${bot.id}" async></script></body></html>`,
        '/other': '<html><body>no chat here</body></html>',
      }),
    );
    const base = `/api/w/${owner.ws.public_id}/bots/${bot.id}/widget/check`;
    const found = await a.post(base).send({ url: 'probizshop.example' });
    expect(found.body.result).toMatchObject({ status: 'found', snippetFound: true });
    const missing = await a.post(base).send({ url: 'https://probizshop.example/other' });
    expect(missing.body.result.status).toBe('not_found');
    await db('widget_installs').insert({
      workspace_id: owner.ws.id,
      bot_id: (await db('bots').where({ public_id: bot.id }).first()).id,
      host: 'probizshop.example',
      hits: 1,
      first_seen_at: new Date(),
      last_seen_at: new Date(),
    });
    const live = await a.post(base).send({ url: 'https://www.probizshop.example/other' });
    expect(live.body.result.status).toBe('installed');
    const ssrf = await a.post(base).send({ url: 'http://127.0.0.1/admin' });
    expect(ssrf.status).toBeGreaterThanOrEqual(400);
  });

  it('emails install instructions and builds a WordPress plugin', async () => {
    const base = `/api/w/${owner.ws.public_id}/bots/${bot.id}/widget`;
    const e = await a.post(`${base}/email`).send({ email: 'dev@agency.example', note: 'Thanks!' });
    expect(e.status).toBe(200);
    const job = await db('jobs').where({ name: 'mail.send' }).orderBy('id', 'desc').first();
    const payload = jobPayload(job);
    expect(payload).toMatchObject({ template: 'widget_install', to: 'dev@agency.example' });
    expect(payload.vars.snippet).toContain(`data-bot=&quot;${bot.id}&quot;`);

    const z = await a
      .get(`${base}/wordpress.zip`)
      .buffer(true)
      .parse((res, cb) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      });
    expect(z.headers['content-type']).toBe('application/zip');
    const zip = await JSZip.loadAsync(z.body);
    const php = Object.entries(zip.files).find(([n]) => n.endsWith('.php'));
    const code = await php[1].async('string');
    expect(code).toContain(bot.id);
    expect(code).toContain("'strategy' => 'async'");
    expect(code).toMatch(/Plugin Name: .+ Chat/);
  });

  it('lists channels with install status and upcoming channels', async () => {
    const r = await a.get(`/api/w/${owner.ws.public_id}/channels`);
    expect(r.status).toBe(200);
    const web = r.body.channels.find((c) => c.bot?.id === bot.id);
    expect(web).toMatchObject({ type: 'web', installedOn: 1 });
    // Phone calls are live under AI Receptionist; only the email inbox is still to come.
    expect(r.body.upcoming).toEqual([]); // business email shipped (9B)
    expect(r.body.emailAddresses).toBe(0);
    expect(r.body.phoneLines).toEqual([]);
  });

  it('viewers can read but not change the widget', async () => {
    const viewer = await makeUser({ name: 'Viewer', workspace: false });
    await db('workspace_members').insert({
      workspace_id: owner.ws.id,
      user_id: viewer.user.id,
      role: 'viewer',
    });
    const v = await loginAs(viewer);
    const base = `/api/w/${owner.ws.public_id}/bots/${bot.id}/widget`;
    expect((await v.get(base)).status).toBe(200);
    expect((await v.patch(base).send({ color: '#000000' })).status).toBe(403);
    expect((await v.post(`${base}/email`).send({ email: 'x@y.example' })).status).toBe(403);
    expect(
      (await v.patch(`/api/w/${owner.ws.public_id}/onboarding`).send({ step: 'done' })).status,
    ).toBe(403);
  });
});

describe('onboarding wizard', () => {
  const original = getFetcher();
  afterEach(() => setFetcher(original));
  beforeEach(resetState);

  it('learns a website, creates the assistant and walks the steps', async () => {
    const u = await makeUser({ name: 'Mama Put', plan: 'starter' });
    const a = await loginAs(u);
    const base = `/api/w/${u.ws.public_id}/onboarding`;
    const s0 = await a.get(base);
    expect(s0.body).toMatchObject({ step: 'business', bot: null });

    const s1 = await a.patch(base).send({
      business: { name: 'Mama Put Lagos', industry: 'restaurant', description: '' },
      step: 'website',
    });
    expect(s1.body).toMatchObject({
      step: 'website',
      business: { name: 'Mama Put Lagos', industry: 'restaurant' },
    });

    setFetcher(
      fakeSite({
        '/': HOME,
        '/menu': HOME.replace('Home', 'Menu'),
        '/robots.txt': 'User-agent: *\nAllow: /',
      }),
    );
    const bad = await a.post(`${base}/learn`).send({ url: 'http://10.0.0.1' });
    expect(bad.status).toBeGreaterThanOrEqual(400);
    const l = await a.post(`${base}/learn`).send({ url: 'mamaput.example' });
    expect(l.status).toBe(200);
    expect(l.body.profile).toMatchObject({
      name: 'Mama Put Lagos',
      color: '#b45309',
      phone: '+2348035550199',
      whatsapp: '2348035550199',
    });
    expect(l.body.suggestions.greeting).toContain('Mama Put Lagos');
    expect(l.body.suggestions.quickReplies).toContain('Can I order for delivery?');
    expect(l.body.step).toBe('brand');
    expect(l.body.source).toMatchObject({ type: 'crawl' });
    expect(l.body.bot.id).toBeTruthy();
    await drainJobs();
    const after = await a.get(base);
    expect(after.body.source.status).toBe('ready');
    expect(after.body.business.websiteUrl).toBe('https://mamaput.example/');

    const b = await a.patch(base).send({
      brand: {
        color: '#b45309',
        greeting: 'Welcome to Mama Put! What would you like today?',
        quickReplies: ['Menu'],
        whatsappNumber: '+234 803 555 0199',
      },
      step: 'preview',
    });
    expect(b.body.bot.widget).toMatchObject({ color: '#b45309', quickReplies: ['Menu'] });
    expect(b.body.bot.persona.greeting).toMatch(/^Welcome to Mama Put/);
    await a.patch(base).send({ step: 'done' });
    const ov = await a.get(`/api/w/${u.ws.public_id}/overview`);
    expect(ov.body.setup).toMatchObject({ finished: true });
    expect(ov.body.checklist.find((c) => c.key === 'website').done).toBe(true);
  });
});

describe('public pages: hosted chat, QR, demo site and website trials', () => {
  const original = getFetcher();
  afterEach(() => setFetcher(original));
  beforeEach(resetState);

  it('serves the hosted chat page and QR codes', async () => {
    const u = await makeUser({ name: 'Hosted', plan: 'growth' });
    const a = await loginAs(u);
    const bot = (await a.post(`/api/w/${u.ws.public_id}/bots`).send({ name: 'Hosted Bot' })).body
      .bot;
    const pub = request(await getApp());
    const page = await pub.get(`/c/${bot.slug}`);
    expect(page.status).toBe(200);
    expect(page.text).toContain(`data-bot="${bot.id}"`);
    expect(page.text).toContain('data-mode="fullpage"');
    expect(page.text).toMatch(/<script[^>]+nonce="[^"]+"[^>]*widget\.js|widget\.js[^>]+nonce=/);
    const svg = await pub.get(`/c/${bot.slug}/qr.svg`);
    expect(svg.headers['content-type']).toContain('image/svg+xml');
    const png = await pub.get(`/c/${bot.slug}/qr.png`);
    expect(png.headers['content-type']).toBe('image/png');
    expect((await pub.get('/c/no-such-bot-here')).status).toBe(404);
    const prev = await pub.get(`/demo-site?bot=${bot.id}&preview=1`);
    expect(prev.status).toBe(200);
    expect(prev.headers['content-security-policy']).toContain("frame-ancestors 'self'");
    expect(prev.text).toContain('data-mode="preview"');
  });

  it('builds a trial assistant from a website and caps its messages', async () => {
    setFetcher(fakeSite({ '/': HOME, '/robots.txt': 'User-agent: *\nAllow: /' }));
    const pub = request(await getApp());
    const r = await pub.post('/try').type('form').send({ url: 'mamaput.example' });
    expect(r.status).toBe(303);
    const id = r.headers.location.split('/').pop();
    expect((await pub.get(`/try/${id}`)).status).toBe(200);
    await drainJobs();
    const st = await pub.get(`/try/${id}/status`);
    expect(st.body).toMatchObject({ status: 'ready', name: 'Mama Put Lagos', color: '#b45309' });
    const demo = await pub.get(`/demo-site?trial=${id}`);
    expect(demo.text).toContain(`data-bot="${st.body.botKey}"`);

    const W = (p) => `/api/widget/${st.body.botKey}${p}`;
    const s = await pub
      .post(W('/session'))
      .send({ visitorId: 'trial-visitor-12345', mode: 'trial' });
    const chat = await pub
      .post(W('/messages'))
      .set('x-widget-token', s.body.token)
      .send({ text: 'How much is jollof rice?' });
    expect(parseSse(chat.text).find((e) => e.event === 'done').data.message.text).toMatch(/3,000/);

    // The trial workspace is hidden: its bots don't get a hosted page.
    const trialBot = await db('bots').where({ public_id: st.body.botKey }).first();
    expect((await pub.get(`/c/${trialBot.slug}`)).status).toBe(404);

    const { TRIAL_MESSAGES } = await import('../../src/modules/onboarding/trial.js');
    const conv = await db('conversations').where({ bot_id: trialBot.id }).first();
    const rows = Array.from({ length: TRIAL_MESSAGES }, (_, i) => ({
      public_id: `01J0000000000000000000${String(i).padStart(4, '0')}`.slice(0, 26),
      workspace_id: trialBot.workspace_id,
      conversation_id: conv.id,
      direction: 'in',
      sender: 'contact',
      body: 'filler',
    }));
    await db('messages').insert(rows);
    const capped = await pub
      .post(W('/messages'))
      .set('x-widget-token', s.body.token)
      .send({ text: 'One more?' });
    expect(capped.status).toBe(429);
    expect(capped.body.error.code).toBe('TRIAL_LIMIT');

    // Expired trials are cleaned up.
    await db('trial_sessions')
      .where({ public_id: id })
      .update({ expires_at: new Date(Date.now() - 1000) });
    const { enqueue } = await import('../../src/jobs/queue.js');
    await enqueue('trial.cleanup', {});
    await drainJobs();
    expect(await db('bots').where({ id: trialBot.id }).first()).toBeUndefined();
    expect((await pub.get(`/try/${id}/status`)).status).toBe(404);
  });

  it('reports unreadable trial sites and validates the address', async () => {
    setFetcher(fakeSite({}));
    const pub = request(await getApp());
    const r = await pub.post('/try').type('form').send({ url: 'broken.example' });
    const id = r.headers.location.split('/').pop();
    await drainJobs();
    const st = await pub.get(`/try/${id}/status`);
    expect(st.body.status).toBe('failed');
    expect(st.body.error).toMatch(/error|reach/i);
    const bad = await pub.post('/try').type('form').send({ url: 'http://localhost:22' });
    expect(bad.status).toBe(303);
    expect(bad.headers.location).toMatch(/try_error=/);
  });
});
