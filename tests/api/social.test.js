/** D-124: Facebook & Instagram: one login connects a Page, posts, and AI comment replies. */
import crypto from 'node:crypto';
import request from 'supertest';
import sharp from 'sharp';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { makeUser, loginAs, db, drainJobs, getApp } from '../helpers/index.js';
import { setProviderFetch } from '../../src/adapters/http.js';
import { setSecret, setSetting } from '../../src/modules/platform/settings.service.js';
import { storeUpload } from '../../src/modules/system/files.service.js';
import { newPublicId } from '../../src/lib/ids.js';
import { tick } from '../../src/modules/social/service.js';

const ok = (body) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
const fail = (status, error) =>
  new Response(JSON.stringify({ error }), {
    status,
    headers: { 'content-type': 'application/json' },
  });

function fakeGraph(handlers) {
  const calls = [];
  setProviderFetch(async (url, init = {}) => {
    const u = String(url);
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ url: u, method: init.method ?? 'GET', body });
    for (const [match, fn] of handlers) if (u.includes(match)) return fn(u, body);
    return fail(500, { message: `unexpected ${u}` });
  });
  return calls;
}

async function runJobs(rounds = 3) {
  for (let i = 0; i < rounds; i++) {
    await db('jobs')
      .where({ status: 'pending' })
      .update({ run_at: new Date(Date.now() - 1000) });
    await drainJobs();
  }
}

async function imageItem(ws) {
  const png = await sharp({
    create: { width: 64, height: 64, channels: 3, background: '#3355ff' },
  })
    .png()
    .toBuffer();
  const f = await storeUpload({
    buffer: png,
    filename: 'flyer.png',
    allowed: ['image/png'],
    maxBytes: 1e6,
    workspaceId: ws.id,
    purpose: 'content',
  });
  const file = await db('files').where({ public_id: f.id }).first();
  const publicId = newPublicId();
  await db('content_items').insert({
    public_id: publicId,
    workspace_id: ws.id,
    kind: 'image',
    prompt: 'A flyer',
    file_id: file.id,
  });
  return publicId;
}

const sign = (body) =>
  `sha256=${crypto.createHmac('sha256', 'meta-secret').update(body).digest('hex')}`;

describe('facebook & instagram', () => {
  let owner;
  let a;
  let pub;
  const W = (p) => `/api/w/${owner.ws.public_id}${p}`;

  beforeAll(async () => {
    owner = await makeUser({ name: 'Social Shop', plan: 'pro' });
    a = await loginAs(owner);
    const bot = (await a.post(W('/bots')).send({ name: 'Shop Bot' })).body.bot.id;
    await a.post(W(`/bots/${bot}/sources`)).send({
      type: 'text',
      title: 'FAQ',
      text: 'Delivery to Yaba costs ₦1,500. We are open 9am to 9pm daily.',
    });
    await drainJobs();
    pub = request(await getApp());
  });
  afterEach(() => setProviderFetch(null));
  afterAll(async () => {
    await setSetting('messaging', { meta: { appId: '' } });
    await setSecret('messaging.meta.appSecret', '');
  });

  it('connects a demo Page with Messenger + Instagram and answers a test comment', async () => {
    let r = await a.get(W('/social'));
    expect(r.status).toBe(200);
    expect(r.body.options).toMatchObject({ available: false, demo: true });
    expect(r.body.accounts).toEqual([]);

    r = await a.post(W('/social/connect/start')).send({ demo: true });
    expect(r.status).toBe(200);
    expect(r.body.pages[0]).toMatchObject({
      name: 'Demo Page',
      instagram: { username: 'demo.business' },
    });

    r = await a.post(W('/social/connect/page')).send({ pageId: r.body.pages[0].id });
    expect(r.status).toBe(201);
    expect(r.body.account).toMatchObject({
      pageName: 'Demo Page',
      demo: true,
      commentMode: 'public',
    });
    expect(r.body.account.channels.map((c) => c.type).sort()).toEqual(['instagram', 'messenger']);
    const acc = r.body.account.id;

    r = await a
      .post(W(`/social/accounts/${acc}/test-comment`))
      .send({ text: 'How much is delivery to Yaba?' });
    expect(r.body.queued).toBe(1);
    await runJobs(1);
    const comments = (await a.get(W('/social/comments'))).body.comments;
    expect(comments[0]).toMatchObject({
      status: 'replied',
      network: 'facebook',
      replyMode: 'public',
    });
    expect(comments[0].reply).toBeTruthy();

    // Turning replies off records new comments without answering.
    await a.patch(W(`/social/accounts/${acc}`)).send({ commentMode: 'off' });
    r = await a.post(W(`/social/accounts/${acc}/test-comment`)).send({ text: 'Hello?' });
    expect(r.body.queued).toBe(0);

    // Demo posts publish straight away.
    const item = await imageItem(owner.ws);
    r = await a.post(W('/social/posts')).send({
      accountId: acc,
      caption: 'New stock!',
      contentItemId: item,
      targets: ['facebook', 'instagram'],
    });
    expect(r.status).toBe(201);
    await runJobs(1);
    const posts = (await a.get(W('/social/posts'))).body.posts;
    expect(posts[0]).toMatchObject({ status: 'published' });

    // Disconnecting removes the DM channels too.
    expect((await a.delete(W(`/social/accounts/${acc}`))).status).toBe(200);
    expect((await a.get(W('/social'))).body.accounts).toEqual([]);
  });

  it('connects a real Page through Facebook Login and subscribes it to webhooks', async () => {
    await setSetting('messaging', { meta: { appId: 'APP1' } });
    await setSecret('messaging.meta.appSecret', 'meta-secret');
    let r = await a.get(W('/social'));
    expect(r.body.options).toMatchObject({ available: true, login: { appId: 'APP1' } });
    expect(r.body.options.login.scopes).toContain('pages_manage_posts');

    const calls = fakeGraph([
      [
        'oauth/access_token',
        (u) => ok({ access_token: u.includes('fb_exchange_token') ? 'LONG' : 'SHORT' }),
      ],
      [
        'me/accounts',
        () =>
          ok({
            data: [
              {
                id: '5551',
                name: 'Ngozi Bakes',
                access_token: 'PAGE-TOKEN',
                instagram_business_account: { id: '17841', username: 'ngozibakes' },
              },
            ],
          }),
      ],
      ['/5551/subscribed_apps', () => ok({ success: true })],
      ['/me?fields=id,name', () => ok({ id: '5551', name: 'Ngozi Bakes' })],
    ]);
    r = await a.post(W('/social/connect/start')).send({ code: 'CODE' });
    expect(r.status).toBe(200);
    expect(r.body.pages).toEqual([
      expect.objectContaining({ id: '5551', instagram: { id: '17841', username: 'ngozibakes' } }),
    ]);
    expect(JSON.stringify(r.body)).not.toContain('PAGE-TOKEN');
    expect(calls.some((c) => c.url.includes('fb_exchange_token=SHORT'))).toBe(true);

    r = await a.post(W('/social/connect/page')).send({ pageId: '5551', commentMode: 'both' });
    expect(r.status).toBe(201);
    expect(r.body.notes).toEqual([]);
    const sub = calls.find((c) => c.url.includes('/5551/subscribed_apps'));
    expect(sub.url).toContain('subscribed_fields=messages%2Cmessaging_postbacks%2Cfeed%2Cleadgen');
    const channels = await db('channels')
      .where({ workspace_id: owner.ws.id, provider: 'meta' })
      .whereNot('status', 'disconnected');
    expect(channels.map((c) => [c.type, c.external_id]).sort()).toEqual([
      ['instagram', '17841'],
      ['messenger', '5551'],
    ]);

    // Another workspace can see the Page in its list but can't connect it.
    const other = await makeUser({ name: 'Other Shop', plan: 'pro' });
    const b = await loginAs(other);
    const OW = (p) => `/api/w/${other.ws.public_id}${p}`;
    r = await b.post(OW('/social/connect/start')).send({ code: 'CODE2' });
    expect(r.body.pages[0].connectedElsewhere).toBe(true);
    r = await b.post(OW('/social/connect/page')).send({ pageId: '5551' });
    expect(r.status).toBe(409);
    // ...and can't see or change this workspace's account.
    const acc = (await a.get(W('/social'))).body.accounts[0].id;
    expect((await b.patch(OW(`/social/accounts/${acc}`)).send({ commentMode: 'off' })).status).toBe(
      404,
    );
  });

  it('answers new Facebook and Instagram comments from the Meta webhook', async () => {
    const calls = fakeGraph([
      ['/messages', () => ok({ recipient_id: '1', message_id: 'm_1' })],
      ['/comments', () => ok({ id: 'reply_fb' })],
      ['/replies', () => ok({ id: 'reply_ig' })],
    ]);
    const body = JSON.stringify({
      object: 'page',
      entry: [
        {
          id: '5551',
          changes: [
            {
              field: 'feed',
              value: {
                item: 'comment',
                verb: 'add',
                comment_id: '5551_9_1001',
                post_id: '5551_9',
                from: { id: '777', name: 'Tunde' },
                message: 'How much is delivery to Yaba?',
              },
            },
            {
              field: 'feed',
              value: {
                item: 'comment',
                verb: 'add',
                comment_id: '5551_9_1002',
                post_id: '5551_9',
                from: { id: '5551', name: 'Ngozi Bakes' }, // our own reply
                message: 'Thanks!',
              },
            },
          ],
        },
      ],
    });
    const post = (b) =>
      pub
        .post('/webhooks/meta')
        .set('content-type', 'application/json')
        .set('x-hub-signature-256', sign(b))
        .send(b);
    expect((await post(body)).status).toBe(200);
    expect((await post(body)).status).toBe(200); // Meta retries: stored once
    expect(await db('social_comments').where({ comment_id: '5551_9_1001' })).toHaveLength(1);
    expect(
      await db('social_comments').where({ comment_id: '5551_9_1002' }).first(),
    ).toBeUndefined();

    const ig = JSON.stringify({
      object: 'instagram',
      entry: [
        {
          id: '17841',
          changes: [
            {
              field: 'comments',
              value: {
                id: '18000001',
                text: 'Are you open on Sunday?',
                from: { id: '9001', username: 'ada' },
                media: { id: '1799' },
              },
            },
          ],
        },
      ],
    });
    expect((await post(ig)).status).toBe(200);
    await runJobs(1);

    const rows = await db('social_comments')
      .whereIn('comment_id', ['5551_9_1001', '18000001'])
      .orderBy('id');
    expect(rows.map((c) => c.status)).toEqual(['replied', 'replied']);
    // Mode "both": a private message with the answer, then a short public reply.
    const priv = calls.filter((c) => c.url.includes('/5551/messages'));
    expect(priv.map((c) => c.body.recipient.comment_id).sort()).toEqual([
      '18000001',
      '5551_9_1001',
    ]);
    expect(calls.some((c) => c.url.includes('/5551_9_1001/comments'))).toBe(true);
    expect(calls.some((c) => c.url.includes('/18000001/replies'))).toBe(true);
  });

  it('publishes to the Page and Instagram, serves the JPEG and schedules for later', async () => {
    const acc = (await a.get(W('/social'))).body.accounts[0].id;
    const item = await imageItem(owner.ws);
    // Instagram needs an image.
    let r = await a
      .post(W('/social/posts'))
      .send({ accountId: acc, caption: 'Hi', targets: ['instagram'] });
    expect(r.status).toBe(422);
    expect(r.body.error.code).toBe('IMAGE_REQUIRED');

    let status = 'IN_PROGRESS';
    const calls = fakeGraph([
      ['/5551/photos', () => ok({ id: 'photo1', post_id: '5551_42' })],
      ['/17841/media_publish', () => ok({ id: 'igmedia1' })],
      ['/17841/media', () => ok({ id: 'container1' })],
      ['/container1?fields=status_code', () => ok({ status_code: status })],
      ['/igmedia1?fields=permalink', () => ok({ permalink: 'https://www.instagram.com/p/abc/' })],
    ]);
    r = await a.post(W('/social/posts')).send({
      accountId: acc,
      caption: 'Fresh bread today',
      contentItemId: item,
      targets: ['facebook', 'instagram'],
    });
    expect(r.status).toBe(201);
    const imageUrl = r.body.post.imageUrl;
    expect(imageUrl).toMatch(/\/sm\/[A-Za-z0-9_-]+\.jpg$/);
    const img = await pub.get(new URL(imageUrl).pathname);
    expect(img.status).toBe(200);
    expect(img.headers['content-type']).toBe('image/jpeg');

    await drainJobs(); // first pass: Facebook done, Instagram still processing
    let p = (await a.get(W('/social/posts'))).body.posts[0];
    expect(p.status).toBe('publishing');
    expect(p.results.facebook).toMatchObject({
      status: 'published',
      url: 'https://www.facebook.com/5551_42',
    });
    expect(p.results.instagram).toMatchObject({ status: 'processing' });
    status = 'FINISHED';
    await runJobs(1);
    p = (await a.get(W('/social/posts'))).body.posts[0];
    expect(p.status).toBe('published');
    expect(p.results.instagram).toMatchObject({ url: 'https://www.instagram.com/p/abc/' });
    const media = calls.find((c) => c.url.endsWith('/17841/media'));
    expect(media.body).toMatchObject({ image_url: imageUrl, caption: 'Fresh bread today' });
    expect(calls.filter((c) => c.url.endsWith('/17841/media'))).toHaveLength(1); // container reused

    // Scheduled for later: nothing until the time comes.
    const later = new Date(Date.now() + 3600_000).toISOString();
    r = await a.post(W('/social/posts')).send({
      accountId: acc,
      caption: 'Weekend promo',
      targets: ['facebook'],
      scheduledAt: later,
    });
    expect(r.body.post.status).toBe('scheduled');
    expect(await tick()).toBe(0);
    await db('social_posts')
      .where({ public_id: r.body.post.id })
      .update({ scheduled_at: new Date(Date.now() - 1000) });
    fakeGraph([['/5551/feed', () => ok({ id: '5551_43' })]]);
    expect(await tick()).toBe(1);
    await drainJobs();
    p = (await a.get(W('/social/posts'))).body.posts.find((x) => x.id === r.body.post.id);
    expect(p.status).toBe('published');
  });

  it('marks the Page for reconnection when Facebook rejects the token', async () => {
    const acc = (await a.get(W('/social'))).body.accounts[0].id;
    fakeGraph([
      [
        '/5551/feed',
        () =>
          fail(400, {
            message: 'Error validating access token',
            type: 'OAuthException',
            code: 190,
          }),
      ],
    ]);
    const r = await a
      .post(W('/social/posts'))
      .send({ accountId: acc, caption: 'Hello', targets: ['facebook'] });
    await drainJobs();
    const p = (await a.get(W('/social/posts'))).body.posts.find((x) => x.id === r.body.post.id);
    expect(p.status).toBe('failed');
    expect(p.results.facebook.error).toContain('access token');
    const account = (await a.get(W('/social'))).body.accounts[0];
    expect(account.status).toBe('error');
    expect(account.lastError).toContain('Reconnect');
    // Retry is offered for failed posts only.
    expect((await a.post(W(`/social/posts/${p.id}/cancel`))).status).toBe(409);
  });
});
