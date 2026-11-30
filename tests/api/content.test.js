import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import sharp from 'sharp';
import { makeUser, loginAs, getApp, db } from '../helpers/index.js';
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
    expect(meta.credits).toMatchObject({ used: 0, limit: 200 });
    await a
      .put(W('/content/brand-kit'))
      .send({ colors: ['#16a34a', '#14532d'], tone: 'playful', logoPosition: 'top-left' });
    const logo = await png(200, 100, '#ffffff');
    expect(
      (await a.post(W('/content/brand-kit/logo')).set('content-type', 'image/png').send(logo)).body
        .brandKit.logoUrl,
    ).toBeTruthy();
    const r = await a
      .post(W('/content/images'))
      .send({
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
      .where({ id: (typeof it.overlay === 'string' ? JSON.parse(it.overlay) : it.overlay).baseFileId })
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
    const r = await a
      .post(W('/content/images'))
      .send({
        prompt: 'Ankara print dress on a mannequin',
        preset: 'whatsapp_status',
        format: '9:16',
      });
    expect(r.status).toBe(201);
    const gen = calls.find((c) => c.url.endsWith('/images/generations'));
    expect(JSON.parse(gen.body)).toMatchObject({
      model: 'gpt-image-1',
      size: '1024x1536',
      n: 1,
      quality: 'medium',
    });
    expect(JSON.parse(gen.body).prompt).toMatch(/Do not include any text/);
    const { buf } = await fileOf(r.body.items[0].id);
    const m = await sharp(buf).metadata();
    expect([m.width, m.height]).toEqual([864, 1536]);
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
    const p = await a
      .put(W(`/content/posts/${r.body.posts[0].id}`))
      .send({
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
    const r = await a
      .put(W('/content/bio'))
      .send({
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
