import { beforeAll, describe, expect, it } from 'vitest';
import sharp from 'sharp';
import { makeUser, loginAs, db } from '../helpers/index.js';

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
});
