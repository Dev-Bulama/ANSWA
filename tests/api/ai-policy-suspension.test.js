/**
 * D-203: AI crawler rules, the AI & Automated Access Policy, and what suspended people see.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { makeUser, loginAs, agent, getApp, db, PASSWORD } from '../helpers/index.js';
import { getSetting, setSetting } from '../../src/modules/platform/settings.service.js';

describe('AI policy and suspensions', () => {
  let app;
  let oldEmail;
  beforeAll(async () => {
    app = await getApp();
    oldEmail = (await getSetting('branding'))?.supportEmail ?? '';
    await setSetting('branding', { supportEmail: 'help@example.test' });
  });
  afterAll(async () => {
    await setSetting('branding', { supportEmail: oldEmail });
  });

  it('lets AI search crawlers in, keeps AI training crawlers out, and states the rules', async () => {
    const robots = (await request(app).get('/robots.txt')).text;
    const block = (bot) => {
      const i = robots.indexOf(`User-agent: ${bot}\n`);
      return robots.slice(i, robots.indexOf('\n\n', i));
    };
    expect(block('GPTBot')).toContain('Disallow: /');
    expect(block('GPTBot')).not.toContain('Allow: /\n');
    expect(block('CCBot')).toContain('Disallow: /');
    expect(block('OAI-SearchBot')).toContain('Allow: /');
    expect(block('OAI-SearchBot')).toContain('Disallow: /app/');
    expect(robots).toContain('Sitemap: ');
    expect(robots).toContain('/legal/ai-use');

    for (const path of ['/llms.txt', '/ai.txt']) {
      const r = await request(app).get(path);
      expect(r.status).toBe(200);
      expect(r.type).toBe('text/plain');
      expect(r.text).toMatch(/decline/i);
      expect(r.text).toContain('/legal/ai-use');
    }

    const policy = await request(app).get('/legal/ai-use');
    expect(policy.status).toBe(200);
    expect(policy.text).toContain('AI &amp; Automated Access Policy');
    expect(policy.text).toContain('Notice to AI agents');
    const terms = await request(app).get('/legal/terms');
    expect(terms.text).toContain('No copying, cloning or automated extraction');
    expect((await request(app).get('/')).text).toContain('noai, noimageai');
  });

  it('tells suspended and banned people why, with the support email', async () => {
    const admin = await makeUser({ platformRole: 'admin', workspace: false, twoFactor: true });
    const staff = await loginAs(admin);
    const person = await makeUser({ name: 'Spammy Sam' });
    const signedIn = await loginAs(person);

    const r = await staff
      .patch(`/api/admin/users/${person.user.public_id}`)
      .send({ status: 'suspended', reason: 'Messages reported as spam' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((await signedIn.get('/api/auth/me')).body.user ?? null).toBeNull();

    const fresh = await agent();
    let login = await fresh
      .post('/api/auth/login')
      .send({ email: person.email, password: PASSWORD });
    expect(login.status).toBe(403);
    expect(login.body.error.code).toBe('ACCOUNT_SUSPENDED');
    expect(login.body.error.message).toContain('Reason: Messages reported as spam.');
    expect(login.body.error.message).toContain('help@example.test');
    // A wrong password still says nothing about the account.
    login = await fresh
      .post('/api/auth/login')
      .send({ email: person.email, password: 'nope-nope-nope' });
    expect(login.body.error.code).toBe('INVALID_CREDENTIALS');

    const detail = await staff.get(`/api/admin/users/${person.user.public_id}`);
    expect(detail.body.user.suspensionReason).toBe('Messages reported as spam');

    await staff.patch(`/api/admin/users/${person.user.public_id}`).send({ status: 'banned' });
    login = await fresh.post('/api/auth/login').send({ email: person.email, password: PASSWORD });
    expect(login.body.error.code).toBe('ACCOUNT_BANNED');
    expect(login.body.error.message).toContain('closed');

    await staff.patch(`/api/admin/users/${person.user.public_id}`).send({ status: 'active' });
    expect((await db('users').where({ id: person.user.id }).first()).suspension_reason).toBeNull();
    expect(
      (await fresh.post('/api/auth/login').send({ email: person.email, password: PASSWORD }))
        .status,
    ).toBe(200);
  });

  it('shows a suspended business the reason in the dashboard and on blocked changes', async () => {
    const admin = await makeUser({ platformRole: 'admin', workspace: false, twoFactor: true });
    const staff = await loginAs(admin);
    const owner = await makeUser({ name: 'Paused Shop' });
    const a = await loginAs(owner);
    await staff
      .patch(`/api/admin/workspaces/${owner.ws.public_id}`)
      .send({ status: 'suspended', reason: 'Invoice overdue' });

    const me = await a.get('/api/auth/me');
    const ws = me.body.workspaces.find((w) => w.id === owner.ws.public_id);
    expect(ws).toMatchObject({ status: 'suspended', suspensionReason: 'Invoice overdue' });

    const blocked = await a
      .post(`/api/w/${owner.ws.public_id}/products`)
      .send({ name: 'X', price: 100 });
    expect(blocked.status).toBe(403);
    expect(blocked.body.error.code).toBe('WORKSPACE_SUSPENDED');
    expect(blocked.body.error.message).toContain('Reason: Invoice overdue.');
    expect(blocked.body.error.message).toContain('help@example.test');

    await staff.patch(`/api/admin/workspaces/${owner.ws.public_id}`).send({ status: 'active' });
    const after = (await a.get('/api/auth/me')).body.workspaces.find(
      (w) => w.id === owner.ws.public_id,
    );
    expect(after.suspensionReason).toBeNull();
  });
});
