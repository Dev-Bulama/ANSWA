import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import sharp from 'sharp';
import { makeUser, loginAs, getApp, db, drainJobs } from '../helpers/index.js';
import { setProviderFetch } from '../../src/adapters/http.js';
import { setSecret } from '../../src/modules/platform/settings.service.js';
import { resolveStorage } from '../../src/adapters/storage/index.js';

const png = (w, h, color = '#ff0000') =>
  sharp({ create: { width: w, height: h, channels: 4, background: color } })
    .png()
    .toBuffer();
async function fileOf(publicItemId) {
  const it = await db('content_items').where({ public_id: publicItemId }).first();
  const f = await db('files').where({ id: it.file_id }).first();
  return { it, buf: await (await resolveStorage()).get(f.storage_key) };
}

describe('content studio', () => {
  let owner;
  let a;
  let pub;
  const W = (p) => `/api/w/${owner.ws.public_id}${p}`;

  beforeAll(async () => {
    owner = await makeUser({ name: 'Studio Shop', plan: 'growth' });
    a = await loginAs(owner);
    pub = request(await getApp());
  });
  afterAll(async () => {
    setProviderFetch(null);
    await setSecret('ai.openai.apiKey', '');
  });

  it('generates demo images with the brand kit, exact format and a text overlay', async () => {
    const meta = (await a.get(W('/content/meta'))).body;
    expect(meta.imageSource).toBe('mock');
    expect(meta.languages.map((l) => l.key)).toEqual(['en', 'pcm', 'yo', 'ha', 'ig', 'fr', 'es']);
    expect(meta.credits).toMatchObject({ used: 0, limit: 150 });
    await a
      .put(W('/content/brand-kit'))
      .send({ colors: ['#16a34a', '#14532d'], tone: 'playful', logoPosition: 'top-left' });
    const logo = await png(200, 100, '#ffffff');
    expect(
      (await a.post(W('/content/brand-kit/logo')).set('content-type', 'image/png').send(logo)).body
        .brandKit.logoUrl,
    ).toBeTruthy();
    const r = await a.post(W('/content/images')).send({
      prompt: 'Plate of smoky jollof rice with plantain',
      preset: 'social_post',
      style: 'photo',
      format: '4:5',
      n: 2,
      overlay: {
        headline: 'Weekend Jollof Special',
        sub: 'Order on WhatsApp',
        position: 'bottom',
      },
    });
    expect(r.status).toBe(201);
    expect(r.body.items).toHaveLength(2);
    expect(r.body.credits.used).toBe(2);
    const { it, buf } = await fileOf(r.body.items[0].id);
    const m = await sharp(buf).metadata();
    expect(m.width / m.height).toBeCloseTo(4 / 5, 2);
    expect(it.prompt).toBe('Plate of smoky jollof rice with plantain');
    expect(r.body.items[0].overlay).toMatchObject({ headline: 'Weekend Jollof Special' });
    // The overlay is drawn on a copy: the base image is kept for re-editing the text for free.
    const base = await db('files')
      .where({
        id: (typeof it.overlay === 'string' ? JSON.parse(it.overlay) : it.overlay).baseFileId,
      })
      .first();
    expect(base).toBeTruthy();
    const re = await a
      .put(W(`/content/images/${r.body.items[0].id}/overlay`))
      .send({ overlay: { headline: 'Now 10% off', position: 'center' } });
    expect(re.body.item.overlay).toMatchObject({ headline: 'Now 10% off', position: 'center' });
    expect((await a.get(W('/content/meta'))).body.credits.used).toBe(2);
    const v = await a.post(W(`/content/images/${r.body.items[0].id}/variations`)).send({ n: 1 });
    expect(v.status).toBe(201);
    const e = await a
      .post(W(`/content/images/${r.body.items[0].id}/edit`))
      .send({ prompt: 'make the background warmer' });
    expect(e.status).toBe(201);
    expect((await a.get(W('/content/items?kind=image'))).body.total).toBe(4);
  });

  it('refuses prohibited content and logs it', async () => {
    const r = await a
      .post(W('/content/images'))
      .send({ prompt: 'fake passport documents for sale' });
    expect(r.status).toBe(422);
    expect(r.body.error.code).toBe('CONTENT_REFUSED');
    expect(
      await db('content_safety_log').where({ workspace_id: owner.ws.id }).first(),
    ).toMatchObject({ kind: 'image' });
    expect(
      (await a.post(W('/content/copy')).send({ kind: 'caption', topic: 'cocaine delivery' }))
        .status,
    ).toBe(422);
  });

  it('stops at the plan’s image credits', async () => {
    const free = await makeUser({ name: 'Free Studio', plan: 'free' });
    const f = await loginAs(free);
    const FW = (p) => `/api/w/${free.ws.public_id}${p}`;
    expect((await f.post(FW('/content/images')).send({ prompt: 'a cake', n: 4 })).status).toBe(201);
    const over = await f.post(FW('/content/images')).send({ prompt: 'a cake', n: 2 });
    expect(over.status).toBe(402);
    expect(over.body.error).toMatchObject({ code: 'PLAN_LIMIT', cta: ['upgrade'] });
    expect((await f.get(FW('/content/meta'))).body.credits).toMatchObject({ used: 4, left: 1 });
  });

  it('uses OpenAI when a key is available (model, size, crop)', async () => {
    await setSecret('ai.openai.apiKey', 'sk-test-openai-images-0000000000');
    const calls = [];
    const big = await png(1024, 1536, '#123456');
    setProviderFetch(async (url, init) => {
      calls.push({ url: String(url), body: init.body });
      if (String(url).endsWith('/moderations'))
        return new Response(JSON.stringify({ results: [{ flagged: false, categories: {} }] }), {
          status: 200,
        });
      return new Response(
        JSON.stringify({
          data: [{ b64_json: big.toString('base64') }],
          usage: { total_tokens: 10 },
        }),
        { status: 200 },
      );
    });
    const r = await a.post(W('/content/images')).send({
      prompt: 'Ankara print dress on a mannequin',
      preset: 'whatsapp_status',
      format: '9:16',
    });
    expect(r.status).toBe(201);
    const gen = calls.find((c) => c.url.endsWith('/images/generations'));
    expect(JSON.parse(gen.body)).toMatchObject({
      model: 'gpt-image-2',
      size: '1024x1536',
      n: 1,
      // Statuses are typeset by the model: the sharper design quality (D-121).
      quality: 'high',
    });
    const statusPrompt = JSON.parse(gen.body).prompt;
    expect(statusPrompt).toMatch(/Typography: print exactly this text/);
    expect(statusPrompt).toContain(`"${owner.ws.name}"`);
    const { buf } = await fileOf(r.body.items[0].id);
    const m = await sharp(buf).metadata();
    // A typeset status design is extended to 9:16, never cropped (D-166).
    expect([m.width, m.height]).toEqual([1024, 1820]);
    expect(
      await db('usage_events').where({ workspace_id: owner.ws.id, kind: 'image' }).first(),
    ).toBeTruthy();
    setProviderFetch(null);
    await setSecret('ai.openai.apiKey', '');
  });

  it('writes copy in 7 languages (demo templates without a key)', async () => {
    const r = await a
      .post(W('/content/copy'))
      .send({ kind: 'caption', language: 'pcm', topic: 'Fresh zobo drinks' });
    expect(r.status).toBe(201);
    expect(r.body.items[0].body).toMatch(/sharp sharp/);
    const h = await a
      .post(W('/content/copy'))
      .send({ kind: 'hashtags', language: 'en', topic: 'Fresh zobo drinks Lagos' });
    expect(h.body.items[0].body.split(' ').every((t) => t.startsWith('#'))).toBe(true);
    for (const language of ['yo', 'ha', 'ig', 'fr', 'es'])
      expect(
        (
          await a
            .post(W('/content/copy'))
            .send({ kind: 'promo_message', language, topic: 'Weekend sale' })
        ).status,
      ).toBe(201);
  });

  it('plans a month of posts and exports it', async () => {
    const r = await a
      .post(W('/content/posts/generate-month'))
      .send({ month: '2027-01', platforms: ['instagram', 'facebook'], weekdays: [1, 3, 5] });
    expect(r.status).toBe(201);
    expect(r.body.posts.length).toBe(13); // Mon/Wed/Fri in January 2027
    expect(r.body.posts[0]).toMatchObject({
      date: '2027-01-01',
      platform: 'instagram',
      status: 'draft',
    });
    const img = (await a.get(W('/content/items?kind=image'))).body.items[0];
    const p = await a.put(W(`/content/posts/${r.body.posts[0].id}`)).send({
      date: '2027-01-02',
      platform: 'whatsapp_status',
      caption: 'Hi',
      imageId: img.id,
      status: 'ready',
    });
    expect(p.body.post.image.url).toBeTruthy();
    const list = (await a.get(W('/content/posts?month=2027-01'))).body.posts;
    expect(list).toHaveLength(13);
    const csv = await a.get(W('/content/posts/export?month=2027-01&format=csv'));
    expect(csv.headers['content-type']).toMatch(/text\/csv/);
    expect(csv.text.split('\r\n')).toHaveLength(14);
    const ics = await a.get(W('/content/posts/export?month=2027-01&format=ics'));
    expect(ics.text).toMatch(/BEGIN:VCALENDAR[\s\S]*DTSTART;VALUE=DATE:20270102/);
  });

  it('publishes a link-in-bio page with tracked links and a QR code', async () => {
    const r = await a.put(W('/content/bio')).send({
      slug: 'studio-shop',
      title: 'Studio Shop',
      bio: 'Fresh drinks in Yaba',
      theme: { color: '#16a34a', style: 'soft' },
      actions: { chat: true, whatsapp: true },
      links: [{ id: 'menu01', label: 'Our menu', url: 'https://example.com/menu' }],
    });
    expect(r.status).toBe(200);
    expect(r.body.page.url).toMatch(/\/l\/studio-shop$/);
    const other = await makeUser({ name: 'Other' });
    const o = await loginAs(other);
    const taken = await o
      .put(`/api/w/${other.ws.public_id}/content/bio`)
      .send({ slug: 'studio-shop', title: 'X' });
    expect(taken.status).toBe(422);
    const page = await pub.get('/l/studio-shop');
    expect(page.status).toBe(200);
    expect(page.text).toContain('Our menu');
    expect(page.text).not.toContain('WhatsApp us'); // no WhatsApp channel connected: the button is hidden
    const go = await pub.get('/l/studio-shop/go/menu01');
    expect(go.headers.location).toBe('https://example.com/menu');
    const qr = await pub.get('/l/studio-shop/qr.png');
    expect(qr.headers['content-type']).toBe('image/png');
    const saved = (await a.get(W('/content/bio'))).body.page;
    expect(saved).toMatchObject({ views: 1, clicks: { menu01: 1 } });
  });
});

describe('content studio: references, sharing and art direction (D-120)', () => {
  let owner;
  let a;
  let pub;
  const W = (p) => `/api/w/${owner.ws.public_id}${p}`;
  const upload = (agent, ws, buf, name = 'photo.png') =>
    agent
      .post(`/api/w/${ws.public_id}/content/references`)
      .set('content-type', 'image/png')
      .set('x-filename', name)
      .send(buf);

  beforeAll(async () => {
    owner = await makeUser({ name: 'Ref Shop', plan: 'growth' });
    a = await loginAs(owner);
    pub = request(await getApp());
  });
  afterAll(async () => {
    setProviderFetch(null);
    await setSecret('ai.openai.apiKey', '');
  });

  it('designs around uploaded photos and the brand logo, and variations keep them', async () => {
    await a
      .post(W('/content/brand-kit/logo'))
      .set('content-type', 'image/png')
      .send(await png(200, 100, '#ffffff'));
    const up = await upload(a, owner.ws, await png(300, 300, '#0000ff'));
    expect(up.status, JSON.stringify(up.body)).toBe(201);
    expect(up.body.file).toMatchObject({ name: 'photo.png' });
    const r = await a.post(W('/content/images')).send({
      prompt: 'Flyer for our weekend sale',
      preset: 'flyer',
      references: [{ id: up.body.file.id, kind: 'product' }],
      useLogo: true,
    });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body.items[0].references).toBe(2);
    const v = await a.post(W(`/content/images/${r.body.items[0].id}/variations`)).send({ n: 1 });
    expect(v.status).toBe(201);
    const ov = (await db('content_items').where({ public_id: v.body.items[0].id }).first()).overlay;
    const meta = typeof ov === 'string' ? JSON.parse(ov) : ov;
    expect(meta).toMatchObject({
      useLogo: true,
      references: [{ id: up.body.file.id, kind: 'product' }],
    });

    // Another business can't use these files.
    const other = await makeUser({ name: 'Other Shop', plan: 'growth' });
    const b = await loginAs(other);
    const bad = await b.post(`/api/w/${other.ws.public_id}/content/images`).send({
      prompt: 'Flyer for our weekend sale',
      references: [{ id: up.body.file.id }],
    });
    expect(bad.status).toBe(404);
  });

  it('sends references to the OpenAI edits endpoint with the art-directed prompt', async () => {
    await setSecret('ai.openai.apiKey', 'sk-test');
    const calls = [];
    const big = await png(1024, 1024);
    setProviderFetch(async (url, init) => {
      calls.push({ url: String(url), body: init.body });
      if (String(url).endsWith('/moderations'))
        return new Response(JSON.stringify({ results: [{ flagged: false, categories: {} }] }), {
          status: 200,
        });
      if (String(url).includes('/images/'))
        return new Response(JSON.stringify({ data: [{ b64_json: big.toString('base64') }] }), {
          status: 200,
        });
      return new Response('{}', { status: 500 });
    });
    const one = await upload(a, owner.ws, await png(200, 200, '#00ff00'));
    const two = await upload(a, owner.ws, await png(200, 200, '#ff00ff'), 'shoe.png');
    const r = await a.post(W('/content/images')).send({
      prompt: 'Sale flyer saying "50% OFF"',
      preset: 'flyer',
      references: [
        { id: one.body.file.id, kind: 'product' },
        { id: two.body.file.id, kind: 'style' },
      ],
    });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const edit = calls.find((c) => c.url.endsWith('/images/edits'));
    expect(edit).toBeTruthy();
    expect(edit.body.getAll('image[]')).toHaveLength(2);
    const prompt = edit.body.get('prompt');
    expect(prompt).toMatch(/Reference images supplied: image 1 is the business’s own product/);
    expect(prompt).toMatch(/image 2 is a style and mood reference/);
    expect(prompt).toMatch(/Quality bar/);
    expect(prompt).toMatch(/Typography: print exactly this text.*"50% OFF"/);
    setProviderFetch(null);
    await setSecret('ai.openai.apiKey', '');
  });

  it('fits typeset designs to the format without cutting anything off (D-166)', async () => {
    const { extendToRatio, compose } = await import('../../src/modules/content/images.js');
    // A 2:3 design with marks touching the left and right edges.
    const design = await sharp({
      create: { width: 400, height: 600, channels: 3, background: '#f4f0fa' },
    })
      .composite([
        { input: await png(20, 20, '#ff0000'), top: 290, left: 0 },
        { input: await png(20, 20, '#0000ff'), top: 290, left: 380 },
      ])
      .png()
      .toBuffer();
    const tall = await extendToRatio(design, 9, 16);
    expect([tall.width, tall.height]).toEqual([400, 711]);
    const wide = await extendToRatio(design, 4, 5);
    expect([wide.width, wide.height]).toEqual([480, 600]);
    // Both edge marks survive in the 9:16 version; a photo crop would have cut them.
    const kit = { applyLogo: false };
    const kept = await compose(design, { format: '9:16', kit, keepAll: true });
    const px = async (buf, x, y) => [
      ...(await sharp(buf).extract({ left: x, top: y, width: 1, height: 1 }).raw().toBuffer()),
    ];
    expect((await px(kept, 5, 345)).slice(0, 3)).toEqual([255, 0, 0]);
    expect((await px(kept, 395, 345)).slice(0, 3)).toEqual([0, 0, 255]);
    const cropped = await compose(design, { format: '9:16', kit });
    expect((await sharp(cropped).metadata()).width).toBeLessThan(400);
  });

  it('designs flyers around the logo: palette from the logo, logo pre-selected, AI copy (D-121)', async () => {
    await setSecret('ai.openai.apiKey', 'sk-test');
    // A transparent logo in a deep brown and cream: the design must use those colours.
    const logo = await sharp({
      create: { width: 200, height: 200, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
    })
      .composite([
        { input: await png(120, 120, '#5a3a22'), top: 10, left: 10 },
        { input: await png(60, 60, '#e8c9a0'), top: 130, left: 130 },
      ])
      .png()
      .toBuffer();
    const up = await upload(a, owner.ws, logo, 'mark.png');
    expect(up.body.file.kind).toBe('logo');
    const calls = [];
    const big = await png(1024, 1536);
    setProviderFetch(async (url, init) => {
      calls.push({ url: String(url), body: init.body });
      if (String(url).endsWith('/moderations'))
        return new Response(JSON.stringify({ results: [{ flagged: false, categories: {} }] }), {
          status: 200,
        });
      if (String(url).includes('/images/'))
        return new Response(JSON.stringify({ data: [{ b64_json: big.toString('base64') }] }), {
          status: 200,
        });
      // The art director (chat model, streamed) writes the brief and the copy.
      const reply =
        'BRIEF: A glowing bride in a warm brown studio.\nTEXT:\n- GLOW BRIDAL\n- Makeup\n- Gele styling\n- BOOK NOW';
      return new Response(
        `data: ${JSON.stringify({ choices: [{ delta: { content: reply } }] })}\n\ndata: [DONE]\n\n`,
        { status: 200, headers: { 'content-type': 'text/event-stream' } },
      );
    });
    await a
      .put(W('/content/brand-kit'))
      .send({ phone: '0803 111 2222', location: 'Wuse 2, Abuja' });
    const creditsBefore = (await a.get(W('/content/meta'))).body.credits.used;
    const r = await a.post(W('/content/images')).send({
      prompt: 'Bridal makeup flyer',
      preset: 'flyer',
      format: '4:5',
      references: [{ id: up.body.file.id, kind: 'logo' }],
    });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body.items[0].designed).toBe(true);
    // High-quality typeset designs cost 4 credits (D-162).
    expect((await a.get(W('/content/meta'))).body.credits.used - creditsBefore).toBe(4);
    const edit = calls.find((c) => c.url.endsWith('/images/edits'));
    const prompt = edit.body.get('prompt');
    expect(edit.body.get('quality')).toBe('high');
    expect(prompt).toMatch(/Colour palette taken from the logo: #5[0-9a-f]{5}/i);
    expect(prompt).toMatch(/#e[0-9a-f]{5}/i);
    expect(prompt).toMatch(/image 1 is the business logo.*Build the whole design around it/);
    expect(prompt).toMatch(/Typography: print exactly this text.*"GLOW BRIDAL"/);
    // Nothing may run off the edge, and a logo that looks amateur may be left out (D-166).
    expect(prompt).toMatch(/complete and fully visible inside the frame/);
    expect(prompt).toMatch(/leave it out entirely/);
    // The art director was told the real contact details, never asked to invent them.
    const chat = calls.find((c) => !c.url.includes('/images/') && !c.url.endsWith('/moderations'));
    const chatBody = typeof chat?.body === 'string' ? chat.body : '';
    if (chat) expect(chatBody).toContain('0803 111 2222 · Wuse 2, Abuja');
    // The typeset design gets no second text layer from us.
    const meta = await a.get(W('/content/meta'));
    expect(meta.body.contactLine).toContain('0803 111 2222');
    expect(meta.body.presets.find((p) => p.key === 'flyer').designed).toBe(true);
    await a.put(W('/content/brand-kit')).send({ phone: '', location: '' });
    setProviderFetch(null);
    await setSecret('ai.openai.apiKey', '');
  });

  it('creates images in the background and reports progress (D-122)', async () => {
    const start = await a
      .post(W('/content/images?background=1'))
      .send({ prompt: 'Ankara tote bag on a market stall', n: 2 });
    expect(start.status, JSON.stringify(start.body)).toBe(202);
    const id = start.body.generation.id;
    expect((await a.get(W(`/content/generations/${id}`))).body.generation.status).toBe('pending');
    await drainJobs();
    const done = await a.get(W(`/content/generations/${id}`));
    expect(done.body.generation.status).toBe('done');
    expect(done.body.generation.items).toHaveLength(2);
    expect(done.body.generation.items[0].url).toBeTruthy();
    // Variations and edits go the same way.
    const v = await a
      .post(W(`/content/images/${done.body.generation.items[0].id}/variations?background=1`))
      .send({ n: 1 });
    expect(v.status).toBe(202);
    await drainJobs();
    const vd = await a.get(W(`/content/generations/${v.body.generation.id}`));
    expect(vd.body.generation).toMatchObject({ kind: 'variations', status: 'done' });
    // A refused prompt answers at once, without queuing anything.
    const bad = await a
      .post(W('/content/images?background=1'))
      .send({ prompt: 'nude photo of a celebrity' });
    expect(bad.status).toBe(422);
  });

  it('turns failures in the background into a readable error', async () => {
    const free = await makeUser({ name: 'Bg Free', plan: 'free' });
    const f = await loginAs(free);
    const FW = (p) => `/api/w/${free.ws.public_id}${p}`;
    // Use up the credits after the job is queued: the job fails with PLAN_LIMIT.
    const start = await f.post(FW('/content/images?background=1')).send({ prompt: 'Fresh bread' });
    expect(start.status).toBe(202);
    const { bump, monthKey } = await import('../../src/modules/ai/metering.js');
    await bump(free.ws.id, monthKey(), 'image_credits', 1000);
    await drainJobs();
    const g = (await f.get(FW(`/content/generations/${start.body.generation.id}`))).body.generation;
    expect(g.status).toBe('failed');
    expect(g.error).toMatchObject({ code: 'PLAN_LIMIT', status: 402 });
    const now = await f.post(FW('/content/images?background=1')).send({ prompt: 'Fresh bread' });
    expect(now.status).toBe(402);
  });

  it('shares an image on a public page with social previews', async () => {
    const r = await a.post(W('/content/images')).send({ prompt: 'Fresh bread on a table' });
    const id = r.body.items[0].id;
    const s = await a.post(W(`/content/images/${id}/share`));
    expect(s.body.shareUrl).toMatch(/\/i\/[A-Za-z0-9_-]+$/);
    const path = new URL(s.body.shareUrl).pathname;
    const page = await pub.get(path);
    expect(page.status).toBe(200);
    expect(page.text).toContain(`og:image" content="${s.body.shareUrl}/image.png"`);
    expect(page.text).toContain('https://wa.me/?text=');
    const img = await pub.get(`${path}/image.png`);
    expect(img.status).toBe(200);
    expect(img.headers['content-type']).toBe('image/png');
    // Same link when shared again; gone once unshared.
    expect((await a.post(W(`/content/images/${id}/share`))).body.shareUrl).toBe(s.body.shareUrl);
    await a.delete(W(`/content/images/${id}/share`));
    expect((await pub.get(path)).status).toBe(404);
  });
});
