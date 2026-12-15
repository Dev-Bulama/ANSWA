import { beforeAll, describe, expect, it } from 'vitest';
import sharp from 'sharp';
import request from 'supertest';
import { makeUser, loginAs, db, getApp, drainJobs } from '../helpers/index.js';

describe('profile picture', () => {
  let user;
  let a;
  beforeAll(async () => {
    user = await makeUser({ name: 'Photo Person' });
    a = await loginAs(user);
  });

  it('uploads a photo, squares it, strips metadata and shows it to the team', async () => {
    const photo = await sharp({
      create: { width: 900, height: 600, channels: 3, background: '#3366cc' },
    })
      .withMetadata({ exif: { IFD0: { Copyright: 'secret-location' } } })
      .jpeg()
      .toBuffer();
    const r = await a.post('/api/auth/avatar').set('content-type', 'image/jpeg').send(photo);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const url = r.body.user.avatarUrl;
    expect(url).toMatch(/^\/files\/public\/platform\/avatar\/.+\.webp$/);
    // Public link: no signature, never expires.
    const img = await a.get(url);
    expect(img.status).toBe(200);
    const meta = await sharp(img.body).metadata();
    expect([meta.width, meta.height, meta.format]).toEqual([256, 256, 'webp']);
    expect(meta.exif).toBeUndefined();
    expect((await a.get('/api/auth/me')).body.user.avatarUrl).toBe(url);
    const members = await a.get(`/api/w/${user.ws.public_id}/members`);
    expect(members.body.members[0].avatarUrl).toBe(url);
  });

  it('refuses files that are not pictures and can remove the photo', async () => {
    const bad = await a
      .post('/api/auth/avatar')
      .set('content-type', 'application/octet-stream')
      .send(Buffer.from('not an image at all'));
    expect(bad.status).toBe(415);
    const del = await a.delete('/api/auth/avatar');
    expect(del.status).toBe(200);
    expect(del.body.user.avatarUrl).toBeNull();
    expect((await db('users').where({ id: user.user.id }).first()).avatar_url).toBeNull();
  });

  it('lets owners set a teammate’s photo, which the chat widget shows on their replies', async () => {
    const photo = await sharp({
      create: { width: 400, height: 400, channels: 3, background: '#cc6633' },
    })
      .png()
      .toBuffer();
    const ws = user.ws;
    const agentUser = await makeUser({ name: 'Bisi Agent' });
    const adminUser = await makeUser({ name: 'Ade Admin' });
    await db('workspace_members').insert([
      { workspace_id: ws.id, user_id: agentUser.user.id, role: 'agent' },
      { workspace_id: ws.id, user_id: adminUser.user.id, role: 'admin' },
    ]);
    const agentId = agentUser.user.public_id;
    const W = (p) => `/api/w/${ws.public_id}${p}`;

    // The owner adds Bisi's photo.
    const up = await a
      .post(W(`/members/${agentId}/avatar`))
      .set('content-type', 'image/png')
      .send(photo);
    expect(up.status, JSON.stringify(up.body)).toBe(200);
    expect(up.body.avatarUrl).toMatch(/^\/files\/public\/.+\.webp$/);
    const members = (await a.get(W('/members'))).body.members;
    expect(members.find((m) => m.id === agentId).avatarUrl).toBe(up.body.avatarUrl);

    // An admin can't change the owner's photo; an agent can't change anyone's.
    const admin = await loginAs(adminUser);
    const own = await admin
      .post(W(`/members/${user.user.public_id}/avatar`))
      .set('content-type', 'image/png')
      .send(photo);
    expect(own.status).toBe(403);
    const ag = await loginAs(agentUser);
    expect(
      (
        await ag
          .post(W(`/members/${agentId}/avatar`))
          .set('content-type', 'image/png')
          .send(photo)
      ).status,
    ).toBe(403);

    // The assistant's photo, uploaded from the widget editor.
    const bot = (await a.post(W('/bots')).send({ name: 'Photo Bot' })).body.bot;
    const bp = await a
      .post(W(`/bots/${bot.id}/widget/avatar`))
      .set('content-type', 'image/png')
      .send(photo);
    expect(bp.status, JSON.stringify(bp.body)).toBe(200);
    expect(bp.body.config.avatarUrl).toMatch(/^\/files\/public\/.+\.webp$/);
    const pub = request(await getApp());
    const cfg = (await pub.get(`/api/widget/${bot.id}/config`)).body.config;
    expect(cfg.avatarUrl).toMatch(/^https?:\/\/.+\/files\/public\/.+\.webp$/);
    // Saving the editor keeps the uploaded photo (a /files/public/ path is allowed).
    expect(
      (await a.patch(W(`/bots/${bot.id}/widget`)).send({ avatarUrl: bp.body.config.avatarUrl }))
        .status,
    ).toBe(200);

    // Bisi replies to a website visitor: the widget gets her name and photo.
    const s = await pub
      .post(`/api/widget/${bot.id}/session`)
      .send({ visitorId: 'visitor-photo-00001' });
    await pub
      .post(`/api/widget/${bot.id}/messages`)
      .set('x-widget-token', s.body.token)
      .send({ text: 'Can I speak to someone?' });
    await drainJobs();
    const r = await ag
      .post(W(`/inbox/conversations/${s.body.conversationId}/messages`))
      .send({ body: 'Hi, Bisi here. How can I help?' });
    expect(r.status, JSON.stringify(r.body)).toBeLessThan(300);
    const msgs = (
      await pub.get(`/api/widget/${bot.id}/messages`).set('x-widget-token', s.body.token)
    ).body.messages;
    const reply = msgs.find((m) => m.from === 'agent');
    expect(reply.agentName).toBe('Bisi');
    expect(reply.agentAvatar).toMatch(/^https?:\/\/.+\/files\/public\/.+\.webp$/);

    // Removing the assistant photo.
    const rm = await a.delete(W(`/bots/${bot.id}/widget/avatar`));
    expect(rm.body.config.avatarUrl).toBe('');
  });
});
