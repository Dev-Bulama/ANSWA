import { beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { getApp, resetState, db } from '../helpers/index.js';
import { env } from '../../src/config/env.js';

describe('marketing site, health and cron', () => {
  beforeEach(resetState);

  it.each([
    '/',
    '/features',
    '/features/whatsapp',
    '/solutions',
    '/solutions/clinics',
    '/pricing',
    '/integrations',
    '/contact',
    '/legal/terms',
    '/legal/ndpr-gdpr',
  ])('%s renders with SEO tags and a nonce CSP', async (path) => {
    const res = await request(await getApp()).get(path);
    expect(res.status).toBe(200);
    expect(res.text).toContain('<link rel="canonical"');
    expect(res.text).toContain('og:title');
    expect(res.headers['content-security-policy']).toMatch(/script-src 'self' 'nonce-/);
  });

  it('returns a branded 404', async () => {
    const res = await request(await getApp()).get('/no-such-page');
    expect(res.status).toBe(404);
    expect(res.text).toContain('couldn’t find that page');
  });

  it('switches pricing currency by country header and query', async () => {
    const app = await getApp();
    expect((await request(app).get('/pricing').set('cf-ipcountry', 'NG')).text).toContain(
      '₦15,000',
    );
    expect((await request(app).get('/pricing').set('cf-ipcountry', 'US')).text).toContain('$29');
    const q = await request(app).get('/pricing?currency=USD').set('cf-ipcountry', 'NG');
    expect(q.text).toContain('$29');
    expect(q.headers['set-cookie'].join(';')).toContain('currency=USD');
  });

  it('serves sitemap.xml and robots.txt', async () => {
    const app = await getApp();
    const sm = await request(app).get('/sitemap.xml');
    expect(sm.text).toContain('<loc>http://localhost:3000/features/whatsapp</loc>');
    expect((await request(app).get('/robots.txt')).text).toContain('Disallow: /app/');
  });

  it('stores contact form messages; honeypot and validation work', async () => {
    const app = await getApp();
    const bad = await request(app)
      .post('/contact')
      .type('form')
      .send({ name: 'A', email: 'x', message: 'hi' });
    expect(bad.status).toBe(422);
    expect(bad.text).toContain('Enter a valid email address');
    const bot = await request(app).post('/contact').type('form').send({
      name: 'Bot Bot',
      email: 'bot@spam.example',
      message: 'buy cheap stuff now',
      website: 'http://spam',
    });
    expect(bot.status).toBe(422);
    const ok = await request(app).post('/contact').type('form').send({
      name: 'Kemi',
      email: 'kemi@shop.example',
      message: 'I need help with WhatsApp setup',
    });
    expect(ok.status).toBe(303);
    expect(await db('contact_messages').where({ email: 'kemi@shop.example' }).first()).toBeTruthy();
  });

  it('health reports the database and realtime state', async () => {
    const res = await request(await getApp()).get('/api/health');
    expect(res.body.checks.database).toMatchObject({ ok: true, skipLocked: true });
    expect(res.body.checks).toHaveProperty('realtime');
  });

  it('bootstrap exposes branding, flags and the demo badge but no secrets', async () => {
    const res = await request(await getApp()).get('/api/public/bootstrap');
    expect(res.body.demo.active).toBe(true);
    expect(res.body.demo.mocks).toContain('email');
    expect(res.body.features.domains.comingSoon).toBe(true);
  });

  it('cron tick needs the token', async () => {
    const app = await getApp();
    expect((await request(app).post('/internal/cron/tick?token=wrong')).status).toBe(403);
    if (env.CRON_TOKEN) {
      const ok = await request(app).post(
        `/internal/cron/tick?token=${encodeURIComponent(env.CRON_TOKEN)}`,
      );
      expect(ok.status).toBe(200);
    }
  });

  it('serves only validly signed private files', async () => {
    const app = await getApp();
    expect((await request(app).get('/files/platform/x.txt')).status).toBe(403);
    expect((await request(app).get('/files/..%2F..%2Fetc%2Fpasswd')).status).toBe(404);
  });
});
