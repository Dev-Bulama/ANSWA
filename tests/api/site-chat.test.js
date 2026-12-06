import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { getApp, makeUser, loginAs, resetState, freshTotpWindow } from '../helpers/index.js';
import { cspSources, hostsIn, withNonce } from '../../src/modules/marketing/site-chat.js';

describe('site chat (D-083)', () => {
  let admin;
  beforeEach(async () => {
    await resetState();
    await freshTotpWindow(3);
  });
  afterAll(async () => {
    if (admin) await admin.put('/api/admin/settings/marketing').send({ siteChat: { mode: 'off' } });
  });

  it('finds hosts and adds nonces to pasted code', () => {
    const code = `<script>var s=document.createElement('script');s.src='https://embed.tawk.to/abc/default';</script>
<script src="//widget.example-chat.com/x.js" async></script><style>.x{}</style>`;
    expect(hostsIn(code).sort()).toEqual(['embed.tawk.to', 'widget.example-chat.com']);
    const src = cspSources(code, ['*.tawk.to']);
    expect(src.web).toContain('https://*.tawk.to');
    expect(src.socket).toContain('wss://embed.tawk.to');
    const out = withNonce(code, 'N1');
    expect(out.match(/nonce="N1"/g)).toHaveLength(3);
    expect(withNonce('<script nonce="x"></script>', 'N1')).toBe('<script nonce="x"></script>');
  });

  it('shows the chosen bot or the pasted script on platform pages only', async () => {
    const staff = await makeUser({ platformRole: 'owner', workspace: false, twoFactor: true });
    admin = await loginAs(staff);
    const owner = await makeUser({ name: 'Own Company', plan: 'agency' });
    const o = await loginAs(owner);
    const bot = (await o.post(`/api/w/${owner.ws.public_id}/bots`).send({ name: 'Sales helper' }))
      .body.bot;

    const found = await admin.get('/api/admin/bots?q=Sales');
    expect(found.body.bots.some((b) => b.id === bot.id)).toBe(true);

    const bad = await admin
      .put('/api/admin/settings/marketing')
      .send({ siteChat: { mode: 'bot', botId: '01ARZ3NDEKTSV4RRFFQ69G5FAV' } });
    expect(bad.status).toBe(422);
    expect(bad.body.error.details.fields['siteChat.botId']).toBeTruthy();

    const ok = await admin
      .put('/api/admin/settings/marketing')
      .send({ siteChat: { mode: 'bot', botId: bot.id } });
    expect(ok.status).toBe(200);
    const app = await getApp();
    const page = await request(app).get('/pricing');
    expect(page.text).toContain(`data-bot="${bot.id}"`);

    await admin.put('/api/admin/settings/marketing').send({
      siteChat: {
        mode: 'script',
        script: '<script src="https://embed.chat-vendor.example/w.js" async></script>',
        domains: ['*.chat-vendor.example'],
      },
    });
    const p2 = await request(app).get('/features');
    expect(p2.text).toMatch(
      /<script nonce="[^"]+" src="https:\/\/embed\.chat-vendor\.example\/w\.js"/,
    );
    const csp = p2.headers['content-security-policy'];
    expect(csp).toMatch(/script-src [^;]*https:\/\/embed\.chat-vendor\.example/);
    expect(csp).toMatch(/connect-src [^;]*wss:\/\/\*\.chat-vendor\.example/);

    // Business pages (hosted chat, shops…) don't get it.
    const biz = await request(app).get('/demo-site');
    expect(biz.text).not.toContain('chat-vendor');
    expect(biz.headers['content-security-policy']).not.toContain('chat-vendor');

    const badDomain = await admin
      .put('/api/admin/settings/marketing')
      .send({ siteChat: { domains: ['https://bad/path'] } });
    expect(badDomain.status).toBe(422);
  });
});
