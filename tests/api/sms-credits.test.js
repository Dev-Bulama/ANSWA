/**
 * Prepaid SMS credits + Bulk SMS (D-156) on platform SMS, against a fake Termii.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { makeUser, loginAs, drainJobs, db, getApp } from '../helpers/index.js';
import { setProviderFetch } from '../../src/adapters/http.js';
import { setSecret, setSetting } from '../../src/modules/platform/settings.service.js';
import { counter, monthKey } from '../../src/modules/ai/metering.js';

const ok = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

async function runJobs(rounds = 4) {
  for (let i = 0; i < rounds; i++) {
    await db('jobs')
      .where({ status: 'pending' })
      .update({ run_at: new Date(Date.now() - 1000) });
    await drainJobs();
  }
}

// These tests size the allowance with the admin's monthlyCap: take the plan's own SMS allowance
// (D-162) off Pro while they run, and put it back after.
let savedProLimits;
async function useMonthlyCap() {
  const plan = await db('plans').where({ code: 'pro' }).first();
  savedProLimits = plan.limits;
  const limits = typeof plan.limits === 'string' ? JSON.parse(plan.limits) : { ...plan.limits };
  delete limits.sms_messages;
  await db('plans')
    .where({ id: plan.id })
    .update({ limits: JSON.stringify(limits) });
}
async function restorePlan() {
  const v = typeof savedProLimits === 'string' ? savedProLimits : JSON.stringify(savedProLimits);
  await db('plans').where({ code: 'pro' }).update({ limits: v });
}

describe('SMS credits and bulk SMS (D-156)', () => {
  let a;
  let ws;
  let wsRow;
  let pub;
  const sends = [];
  const W = (p) => `/api/w/${ws}${p}`;

  beforeAll(async () => {
    await useMonthlyCap();
    await setSetting('messaging', {
      platformSms: {
        enabled: true,
        senderId: 'Zplat',
        channel: 'generic',
        monthlyCap: 2,
        allowOwnSender: false,
        testMode: false,
      },
    });
    await setSecret('messaging.platformSms.apiKey', 'termii-platform-key');
    setProviderFetch(async (url, init = {}) => {
      const u = new URL(String(url));
      const body = init.body ? JSON.parse(init.body) : null;
      if (u.pathname === '/api/sms/send') {
        sends.push(body);
        return ok({ message_id: `t-${sends.length}`, code: 'ok' });
      }
      if (u.pathname === '/api/get-balance') return ok({ user: 'Platform', balance: 5000 });
      return ok({ data: [], last_page: 1 });
    });
    const owner = await makeUser({ name: 'Nine Energy', plan: 'pro' });
    a = await loginAs(owner);
    ws = owner.ws.public_id;
    wsRow = await db('workspaces').where({ public_id: ws }).first();
    await db('workspaces').where({ id: wsRow.id }).update({ country: 'NG', currency: 'NGN' });
    pub = request(await getApp());
    const r = await a.post(W('/channels/sms/platform')).send({});
    expect(r.status, JSON.stringify(r.body)).toBe(201);
  });
  afterAll(async () => {
    await restorePlan();
    setProviderFetch(null);
    await setSetting('messaging', {
      platformSms: { enabled: false, senderId: '', monthlyCap: 200, allowOwnSender: true },
    });
    await setSecret('messaging.platformSms.apiKey', '');
  });

  it('sells credit packs through the normal checkout and adds them once paid', async () => {
    let r = await a.get(W('/sms-credits'));
    expect(r.status).toBe(200);
    expect(r.body.offered).toBe(true);
    expect(r.body.usage).toMatchObject({ limit: 2, credits: 0 });
    expect(r.body.packs[0]).toMatchObject({ index: 0, units: 500, price: 300000, currency: 'NGN' });
    expect(r.body.channels[0]).toMatchObject({ platform: true });

    r = await a.post(W('/sms-credits/buy')).send({ pack: 0 });
    expect(r.status).toBe(201);
    expect(r.body.url).toContain('/billing/demo-pay/');
    const path = new URL(r.body.url).pathname;
    const paid = await pub.post(path).type('form').send({ action: 'pay' });
    expect(paid.status).toBe(303);
    const back = await pub.get(paid.headers.location);
    expect(back.status).toBe(303);
    r = await a.get(W('/sms-credits'));
    expect(r.body.usage.credits).toBe(500);
    expect(r.body.history.entries[0]).toMatchObject({ delta: 500, reason: 'purchase' });
    // The same invoice can't add them twice.
    const inv = await db('invoices')
      .where({ workspace_id: wsRow.id })
      .orderBy('id', 'desc')
      .first();
    const { markInvoicePaid } = await import('../../src/modules/billing/service.js');
    await markInvoicePaid(inv);
    expect((await db('workspaces').where({ id: wsRow.id }).first()).sms_credits).toBe(500);
  });

  it('estimates, then sends a bulk SMS: allowance first, then credits', async () => {
    const numbers = '08031110001, Ada\n08031110002\n+2348031110003\nnot a number';
    const base = { audience: 'numbers', numbers, message: 'Light tokens now 5% off today!' };
    let r = await a.post(W('/sms/bulk')).send({ ...base, dryRun: true });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({
      recipients: 3,
      pages: 1,
      total: 3,
      allowanceLeft: 2,
      credits: 500,
      needed: 1,
      enough: true,
      invalidCount: 1,
    });
    // Pasted numbers need the business to confirm consent.
    r = await a.post(W('/sms/bulk')).send(base);
    expect(r.status).toBe(422);
    r = await a
      .post(W('/sms/bulk'))
      .send({ ...base, consent: true, respectQuietHours: false, name: 'Promo' });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body.campaign.name).toBe('Promo');
    await runJobs();
    expect(sends.map((s) => s.to).sort()).toEqual([
      '2348031110001',
      '2348031110002',
      '2348031110003',
    ]);
    expect(await counter(wsRow.id, monthKey(), 'sms_messages')).toBe(3);
    expect((await db('workspaces').where({ id: wsRow.id }).first()).sms_credits).toBe(499);
    // Saved to Contacts with a tag and consent.
    const c = await db('contacts')
      .where({ workspace_id: wsRow.id, phone_e164: '+2348031110001' })
      .first();
    expect(c).toMatchObject({ name: 'Ada', source: 'bulk_sms' });
    expect(
      await db('consents').where({ contact_id: c.id, status: 'granted' }).first(),
    ).toBeTruthy();

    // Everyone with a phone: the same three now.
    r = await a.post(W('/sms/bulk')).send({ audience: 'all', message: 'Hi', dryRun: true });
    expect(r.body).toMatchObject({ recipients: 3, allowanceLeft: 0, needed: 3, enough: true });
  });

  it('refuses a send the credits can’t cover', async () => {
    await db('workspaces').where({ id: wsRow.id }).update({ sms_credits: 1 });
    const r = await a
      .post(W('/sms/bulk'))
      .send({ audience: 'all', message: 'x'.repeat(200), respectQuietHours: false });
    expect(r.status).toBe(402);
    expect(r.body.error).toMatchObject({ code: 'SMS_CREDITS', details: { needed: 6, credits: 1 } });
  });

  it('pulls the Growth Agent’s phone numbers for the numbers box (D-157)', async () => {
    expect((await a.get(W('/growth'))).status).toBe(200);
    const agent = await db('growth_agents').where({ workspace_id: wsRow.id }).first();
    const row = (name, phone, status, category = 'Salon') => ({
      public_id: `01J${String(Math.random()).slice(2, 25).padEnd(23, '0')}`
        .slice(0, 26)
        .toUpperCase(),
      workspace_id: wsRow.id,
      agent_id: agent.id,
      name,
      phone,
      status,
      category,
      source: 'manual',
      token: `t${String(Math.random()).slice(2, 14)}`,
    });
    await db('growth_prospects').insert([
      row('Ada Salon, Ikeja', '0803 222 0001', 'replied'),
      row('Bola Cuts', '08032220002', 'clicked', 'Barber'),
      row('Cold One', '08032220003', 'qualified'),
      row('Gone', '08032220004', 'unsubscribed'),
      row('Same number', '+2348032220001', 'converted'),
      row('No phone', null, 'replied'),
    ]);
    await a.post(W('/receptionist/dnc')).send({ values: ['+2348032220002'] });
    let r = await a.get(W('/sms/bulk/growth-numbers'));
    expect(r.status).toBe(200);
    // Newest first; a number shared by two prospects is listed once.
    expect(r.body.text).toBe('+2348032220001, Same number');
    expect(r.body.totals).toEqual({ interested: 3, all: 4 });
    expect(r.body.categories).toEqual(['Barber', 'Salon']);
    r = await a.get(W('/sms/bulk/growth-numbers?which=all&category=Salon'));
    expect(r.body.text.split('\n')).toEqual([
      '+2348032220001, Same number',
      '+2348032220003, Cold One',
    ]);
  });
});
