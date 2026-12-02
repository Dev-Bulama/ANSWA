import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { makeUser, loginAs, getApp, db, agent, uniqueEmail, PASSWORD } from '../helpers/index.js';
import { setDnsResolver } from '../../src/modules/agency/service.js';
import { renderTemplate, deliver } from '../../src/modules/mail/mailer.js';
import { runRenewals } from '../../src/modules/billing/service.js';
import { releaseCommissions } from '../../src/modules/referrals/service.js';
import { env } from '../../src/config/env.js';

const json = (v) => (typeof v === 'string' ? JSON.parse(v) : v);

describe('agency', () => {
  let pub;
  beforeAll(async () => {
    pub = request(await getApp());
  });
  afterEach(() => setDnsResolver(null));

  it('is part of the Agency plan only', async () => {
    const owner = await makeUser({ name: 'Solo Shop', plan: 'pro' });
    const a = await loginAs(owner);
    const r = await a.get(`/api/w/${owner.ws.public_id}/agency`);
    expect(r.status).toBe(402);
    expect(r.body.error.code).toBe('PLAN_LIMIT');
  });

  it('creates clients, copies a setup, bills wholesale on renewal and shows per-client usage', async () => {
    const owner = await makeUser({ name: 'Bright Agency', plan: 'agency' });
    const a = await loginAs(owner);
    const W = (p) => `/api/w/${owner.ws.public_id}${p}`;
    const first = (await a.get(W('/agency'))).body;
    expect(first.agency.name).toBe('Bright Agency Co');
    expect(first.clients).toEqual([]);
    expect(first.plans.find((p) => p.code === 'growth').wholesale).toBe(2100000); // 60% of ₦35,000

    const c1 = await a
      .post(W('/agency/clients'))
      .send({ name: 'Mama Cass Kitchen', planCode: 'growth', clientPrice: 4500000 });
    expect(c1.status).toBe(201);
    const ws1 = await db('workspaces').where({ public_id: c1.body.client.id }).first();
    // The agency's team manages the client; it's billed through the agency.
    expect(
      await db('workspace_members').where({ workspace_id: ws1.id, user_id: owner.user.id }).first(),
    ).toMatchObject({ via_agency: 1 });
    expect((await db('subscriptions').where({ workspace_id: ws1.id }).first()).status).toBe(
      'agency',
    );
    const clientBilling = (await a.get(`/api/w/${ws1.public_id}/billing`)).body;
    expect(clientBilling.managedBy).toBe('Bright Agency Co');
    expect(
      (await a.post(`/api/w/${ws1.public_id}/billing/change`).send({ planCode: 'pro' })).status,
    ).toBe(409);

    // Template: copy the first client's assistant and Q&A to a new client.
    const bot = (
      await a.post(`/api/w/${ws1.public_id}/bots`).send({ name: 'Mama Cass Kitchen assistant' })
    ).body.bot;
    await a
      .post(`/api/w/${ws1.public_id}/bots/${bot.id}/qa`)
      .send({
        question: 'Do you deliver to Mama Cass Kitchen customers in Ikeja?',
        answer: 'Yes, Mama Cass Kitchen delivers to Ikeja.',
      });
    const c2 = await a
      .post(W('/agency/clients'))
      .send({ name: 'Iya Oge Foods', planCode: 'starter', templateClientId: c1.body.client.id });
    const ws2 = await db('workspaces').where({ public_id: c2.body.client.id }).first();
    const bots2 = await db('bots').where({ workspace_id: ws2.id });
    expect(bots2).toHaveLength(1);
    expect(bots2[0].name).toBe('Iya Oge Foods assistant');
    const qa = await db('kb_qa_pairs').where({ workspace_id: ws2.id }).first();
    expect(qa.answer).toBe('Yes, Iya Oge Foods delivers to Ikeja.');

    const view = (await a.get(W('/agency'))).body;
    expect(view.clients.map((c) => c.name)).toEqual(['Iya Oge Foods', 'Mama Cass Kitchen']);
    expect(view.clients.find((c) => c.name === 'Mama Cass Kitchen')).toMatchObject({
      wholesale: 2100000,
      clientPrice: 4500000,
      margin: 2400000,
    });

    // Suspend one client: only active clients are billed.
    await a.patch(W(`/agency/clients/${c2.body.client.id}`)).send({ status: 'suspended' });
    // The agency subscribes (demo checkout), then renews: one wholesale line per active client.
    const pay = await a.post(W('/billing/change')).send({ planCode: 'agency' });
    const path = new URL(pay.body.url).pathname;
    const post = await pub.post(path).type('form').send({ action: 'pay' });
    await pub.get(post.headers.location);
    await db('subscriptions')
      .where({ workspace_id: owner.ws.id })
      .update({ current_period_end: new Date(Date.now() - 1000) });
    await runRenewals();
    const renewal = await db('invoices')
      .where({ workspace_id: owner.ws.id, kind: 'renewal' })
      .first();
    const lines = json(renewal.lines);
    expect(lines.filter((l) => l.kind === 'client')).toEqual([
      expect.objectContaining({
        description: 'Client: Mama Cass Kitchen (Growth)',
        amount: 2100000,
      }),
    ]);
    expect(renewal.total).toBe(15000000 + 2100000);

    // A client of another agency can't be touched.
    const other = await makeUser({ name: 'Other Agency', plan: 'agency' });
    const b = await loginAs(other);
    expect(
      (
        await b
          .patch(`/api/w/${other.ws.public_id}/agency/clients/${c1.body.client.id}`)
          .send({ status: 'suspended' })
      ).status,
    ).toBe(404);
  });

  it('white-labels the dashboard on a verified domain, the widget and client emails', async () => {
    const owner = await makeUser({ name: 'Label Agency', plan: 'agency' });
    const a = await loginAs(owner);
    const W = (p) => `/api/w/${owner.ws.public_id}${p}`;
    await a.get(W('/agency'));
    await a
      .put(W('/agency/branding'))
      .send({ name: 'LabelDesk', primaryColor: '#0ea5e9', hidePlatformBranding: true });
    // Domain: our own host or someone else's domain is refused; CNAME must point to us.
    expect(
      (await a.put(W('/agency/domain')).send({ domain: new URL(env.APP_URL).hostname })).status,
    ).toBe(422);
    const set = await a.put(W('/agency/domain')).send({ domain: 'app.labeldesk.test' });
    expect(set.body.agency.domain).toMatchObject({ name: 'app.labeldesk.test', status: 'pending' });
    setDnsResolver({ resolveCname: async () => ['elsewhere.example.com'] });
    const bad = await a.post(W('/agency/domain/verify'));
    expect(bad.body.ok).toBe(false);
    setDnsResolver({ resolveCname: async () => [`${new URL(env.APP_URL).hostname}.`] });
    const ok = await a.post(W('/agency/domain/verify'));
    expect(ok.body).toMatchObject({ ok: true, agency: { domain: { status: 'verified' } } });
    // Requests on that host get the agency's branding.
    const boot = await pub.get('/api/public/bootstrap').set('host', 'app.labeldesk.test');
    expect(boot.body.branding).toMatchObject({ name: 'LabelDesk', primaryColor: '#0ea5e9' });
    const plain = await pub.get('/api/public/bootstrap');
    expect(plain.body.branding.name).not.toBe('LabelDesk');

    // A client's widget has no platform badge; its emails carry the agency's name.
    const c = await a.post(W('/agency/clients')).send({ name: 'Tola Salon', planCode: 'starter' });
    const cws = await db('workspaces').where({ public_id: c.body.client.id }).first();
    const bot = (await a.post(`/api/w/${cws.public_id}/bots`).send({ name: 'Tola' })).body.bot;
    const cfg = await pub.get(`/api/widget/${bot.id}/config`);
    expect(cfg.status).toBe(200);
    expect(cfg.body.config.poweredBy).toBeNull();
    const plainEmail = await renderTemplate('welcome', {
      name: 'Tola',
      workspace: 'Tola Salon',
      buttonUrl: 'https://x.test',
    });
    expect(plainEmail.html).not.toContain('LabelDesk');
    await deliver({
      template: 'welcome',
      to: 'tola@example.com',
      vars: { name: 'Tola', workspace: 'Tola Salon' },
      workspaceId: cws.id,
    });
    const log = await db('email_logs')
      .where({ workspace_id: cws.id, template: 'welcome' })
      .orderBy('id', 'desc')
      .first();
    expect(log.subject + (log.preview_html ?? '')).toContain('LabelDesk');
    // SMTP on a private address is refused.
    const smtp = await a
      .put(W('/agency/smtp'))
      .send({
        smtp: {
          host: '127.0.0.1',
          port: 587,
          secure: false,
          user: 'u',
          password: 'p',
          fromEmail: 'hi@labeldesk.test',
        },
      });
    expect(smtp.status).toBe(400);
  });
});

describe('referrals', () => {
  let pub;
  beforeAll(async () => {
    pub = request(await getApp());
  });

  it('attributes sign-ups from a referral link and pays commission on paid invoices after the hold', async () => {
    const referrer = await makeUser({ name: 'Ref Partner', plan: 'free' });
    const r = await loginAs(referrer);
    const me = (await r.get('/api/referrals')).body;
    expect(me.code).toMatch(/^[A-Z0-9]{8}$/);
    expect(me.link).toContain(`?ref=${me.code}`);

    // Visitor lands on the site with ?ref=… and signs up.
    const visitor = await agent();
    const land = await visitor.get(`/?ref=${me.code}`);
    expect(land.headers['set-cookie']?.join(';')).toContain(`ref=${me.code}`);
    const email = uniqueEmail('referred');
    const reg = await visitor
      .post('/api/auth/register')
      .send({ name: 'Ngozi Referred', email, password: PASSWORD, workspaceName: 'Ngozi Bakes' });
    expect(reg.status).toBe(201);
    const ws = await db('workspaces').where({ name: 'Ngozi Bakes' }).orderBy('id', 'desc').first();
    expect(await db('referrals').where({ workspace_id: ws.id }).first()).toMatchObject({
      status: 'signed_up',
    });

    // They subscribe: a pending commission (20% of the pre-tax amount).
    const pay = await visitor
      .post(`/api/w/${ws.public_id}/billing/change`)
      .send({ planCode: 'growth' });
    const post = await pub
      .post(new URL(pay.body.url).pathname)
      .type('form')
      .send({ action: 'pay' });
    await pub.get(post.headers.location);
    const comm = await db('referral_commissions').where({ user_id: referrer.user.id }).first();
    expect(comm).toMatchObject({ amount: 700000, currency: 'NGN', status: 'pending' });
    expect((await db('referrals').where({ workspace_id: ws.id }).first()).status).toBe('converted');

    // Too early for a payout; after the hold it's available.
    const early = await r
      .post('/api/referrals/payouts')
      .send({
        currency: 'NGN',
        bankName: 'GTBank',
        accountNumber: '0123456789',
        accountName: 'Ref Partner',
      });
    expect(early.status).toBe(422);
    await db('referral_commissions')
      .where({ id: comm.id })
      .update({ available_at: new Date(Date.now() - 1000), amount: 1500000 });
    await releaseCommissions();
    const req = await r
      .post('/api/referrals/payouts')
      .send({
        currency: 'NGN',
        bankName: 'GTBank',
        accountNumber: '0123456789',
        accountName: 'Ref Partner',
      });
    expect(req.status).toBe(201);
    expect(req.body.payout).toMatchObject({ amount: 1500000, status: 'requested' });
    const sum = (await r.get('/api/referrals')).body;
    expect(sum.conversions).toBe(1);
    expect(sum.balances[0].requested.amount).toBe(1500000);
    // Self-referral earns nothing.
    const self = await agent();
    await self.get(`/?ref=${me.code}`);
    expect(
      (
        await db('referrals')
          .where({ referrer_user_id: referrer.user.id })
          .count({ n: '*' })
          .first()
      ).n,
    ).toBe(1);
  });
});
