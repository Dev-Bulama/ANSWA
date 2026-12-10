/**
 * D-116: Domains & Hosting resold through ResellerClub. Businesses search, pay a platform invoice,
 * and the platform buys from the admin's prepaid registrar balance. A low balance makes the order
 * wait (staff alerted) and it completes on its own after a top-up.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { makeUser, loginAs, drainJobs, db, getApp } from '../helpers/index.js';
import { setSetting, setSecret } from '../../src/modules/platform/settings.service.js';
import { SETTING_DEFAULTS } from '../../src/config/defaults.js';
import { setProviderFetch } from '../../src/adapters/http.js';
import { setDemoRegistrarFunds } from '../../src/adapters/domains/index.js';
import { resellerclubDriver } from '../../src/adapters/domains/resellerclub.js';
import { markInvoicePaid } from '../../src/modules/billing/service.js';
import { tick, parseQuery } from '../../src/modules/domains/service.js';

const CONTACT = {
  name: 'Ada Obi',
  company: 'Ada Foods',
  email: 'ada@adafoods.example',
  phoneCc: '234',
  phone: '8035550123',
  address: '12 Allen Avenue',
  city: 'Ikeja',
  state: 'Lagos',
  country: 'NG',
  zipcode: '100001',
};
const ok = (body) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });

describe('domains & hosting', () => {
  let owner;
  let a;
  let staff;
  const W = (p) => `/api/w/${owner.ws.public_id}${p}`;

  async function payInvoiceOf(serviceId) {
    const s = await db('domain_services').where({ public_id: serviceId }).first();
    const inv = await db('invoices').where({ id: s.invoice_id }).first();
    await markInvoicePaid(inv);
    await drainJobs();
    return db('domain_services').where({ public_id: serviceId }).first();
  }

  beforeAll(async () => {
    owner = await makeUser({ name: 'Domain Buyer', plan: 'starter' });
    a = await loginAs(owner);
    staff = await loginAs(
      await makeUser({ platformRole: 'admin', workspace: false, twoFactor: true }),
    );
  });
  afterAll(async () => {
    setDemoRegistrarFunds(true);
    setProviderFetch(null);
    await setSetting('domains', SETTING_DEFAULTS.domains);
    await setSecret('domains.resellerclub.apiKey', '');
  });

  it('parses what people type into a name and extension', () => {
    expect(parseQuery('https://www.Ada Foods.com.ng/', ['com', 'com.ng'])).toMatchObject({
      label: 'adafoods',
      tld: 'com.ng',
    });
  });

  it('shows the waiting list until the admin opens sales', async () => {
    const r = await a.get(W('/domains'));
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.offer.selling).toBe(false);
    const c = await a.post(W('/domains/checkout')).send({ domain: 'adafoods.com' });
    expect(c.status).toBe(409);
    expect(c.body.error.code).toBe('NOT_SELLING');
    const pub = request(await getApp());
    expect((await pub.get('/features/domains-hosting')).status).toBe(404);
  });

  it('searches, checks out, and registers after payment (demo registrar)', async () => {
    await staff.put('/api/admin/settings/domains').send({ selling: true });
    const page = await request(await getApp()).get('/features/domains-hosting');
    expect(page.status).toBe(200);
    expect(page.text).toContain('Connect business email');
    const s = await a.get(W('/domains/search?q=adafoods'));
    expect(s.status, JSON.stringify(s.body)).toBe(200);
    const com = s.body.results.find((x) => x.domain === 'adafoods.com');
    expect(com).toMatchObject({ available: true });
    expect(com.price).toBeGreaterThan(0);

    const noContact = await a.post(W('/domains/checkout')).send({ domain: 'adafoods.com' });
    expect(noContact.body.error.code).toBe('CONTACT_NEEDED');

    const out = await a.post(W('/domains/checkout')).send({
      domain: 'adafoods.com',
      years: 2,
      hosting: { plan: 'starter', months: 12 },
      contact: CONTACT,
    });
    expect(out.status, JSON.stringify(out.body)).toBe(201);
    expect(out.body.url).toBeTruthy();
    expect(out.body.invoice.status).toBe('open');

    const list = (await a.get(W('/domains'))).body.services;
    expect(list.map((x) => [x.kind, x.status])).toEqual(
      expect.arrayContaining([
        ['domain', 'pending_payment'],
        ['hosting', 'pending_payment'],
      ]),
    );
    // Same name can't be ordered twice.
    const dup = await a.post(W('/domains/checkout')).send({ domain: 'adafoods.com' });
    expect(dup.status).toBe(409);

    const dom = list.find((x) => x.kind === 'domain');
    const host = list.find((x) => x.kind === 'hosting');
    const done = await payInvoiceOf(dom.id);
    expect(done.status).toBe('active');
    expect(done.provider_order_id).toBeTruthy();
    const h = await db('domain_services').where({ public_id: host.id }).first();
    expect(h.status).toBe('active');

    const after = (await a.get(W('/domains'))).body.services;
    const d2 = after.find((x) => x.id === dom.id);
    expect(d2.expiresAt).toBeTruthy();
    expect(d2.nameservers.length).toBeGreaterThanOrEqual(2);
    expect(after.find((x) => x.id === host.id).hosting.ip).toBeTruthy();

    const note = await db('notifications')
      .where({ user_id: owner.user.id })
      .where('title', 'like', '%adafoods.com is yours%')
      .first();
    expect(note).toBeTruthy();

    // DNS records and auto-renew.
    const rec = await a
      .post(W(`/domains/${dom.id}/records`))
      .send({ type: 'TXT', host: '@', value: 'hello=world' });
    expect(rec.status, JSON.stringify(rec.body)).toBe(200);
    const ar = await a.patch(W(`/domains/${dom.id}`)).send({ autoRenew: false });
    expect(ar.status).toBe(200);
    expect((await db('domain_services').where({ public_id: dom.id }).first()).auto_renew).toBe(0);

    // Connect business email needs the email setup first.
    const em = await a.post(W(`/domains/${dom.id}/connect-email`));
    expect(em.status).toBe(409);
    expect(em.body.error.code).toBe('EMAIL_SETUP_NEEDED');
  });

  it('cancels an unpaid order and voids its invoice', async () => {
    const out = await a.post(W('/domains/checkout')).send({ domain: 'adacakes.net' });
    expect(out.status, JSON.stringify(out.body)).toBe(201);
    const s = (await a.get(W('/domains'))).body.services.find((x) => x.domain === 'adacakes.net');
    expect((await a.post(W(`/domains/${s.id}/cancel`))).status).toBe(200);
    const inv = await db('invoices').where({ public_id: out.body.invoice.id }).first();
    expect(inv.status).toBe('void');
  });

  it('waits for a top-up when the registrar balance is low, then finishes by itself', async () => {
    setDemoRegistrarFunds(false);
    const out = await a.post(W('/domains/checkout')).send({ domain: 'adagrill.org' });
    expect(out.status, JSON.stringify(out.body)).toBe(201);
    const id = (await a.get(W('/domains'))).body.services.find(
      (x) => x.domain === 'adagrill.org',
    ).id;
    const s = await payInvoiceOf(id);
    expect(s.status).toBe('waiting_funds');
    const staffNote = await db('notifications')
      .where('title', 'like', 'Top up your registrar balance%')
      .first();
    expect(staffNote).toBeTruthy();

    const adm = await staff.get('/api/admin/domains?status=attention');
    expect(adm.status, JSON.stringify(adm.body)).toBe(200);
    expect(adm.body.services.map((x) => x.domain)).toContain('adagrill.org');
    expect(adm.body.setup.steps).toHaveProperty('account');

    setDemoRegistrarFunds(true);
    await tick(new Date(Date.now() + 20 * 60_000));
    expect((await db('domain_services').where({ public_id: id }).first()).status).toBe('active');
  });

  it('raises a renewal invoice before expiry and renews after payment', async () => {
    const s = await db('domain_services')
      .where({ workspace_id: owner.ws.id, domain: 'adagrill.org' })
      .first();
    const old = new Date(Date.now() + 10 * 86_400_000);
    await db('domain_services').where({ id: s.id }).update({ expires_at: old, auto_renew: true });
    await tick();
    const row = await db('domain_services').where({ id: s.id }).first();
    expect(row.renewal_invoiced_at).toBeTruthy();
    const inv = await db('invoices').where({ id: row.invoice_id }).first();
    const meta = typeof inv.meta === 'string' ? JSON.parse(inv.meta) : inv.meta;
    expect(meta.action).toBe('domain_renew');
    await markInvoicePaid(inv);
    await drainJobs();
    const renewed = await db('domain_services').where({ id: s.id }).first();
    expect(new Date(renewed.expires_at).getTime()).toBeGreaterThan(old.getTime());
    expect(renewed.renewal_invoiced_at).toBeNull();
  });

  it('admin test reports the registrar balance', async () => {
    const t = await staff.post('/api/admin/domains/test').send({ domain: 'metricmart.com' });
    expect(t.body).toMatchObject({ ok: true, provider: 'demo', check: [{ available: true }] });
  });

  it('talks to ResellerClub with the documented parameters', async () => {
    const calls = [];
    setProviderFetch(async (url, init = {}) => {
      const u = new URL(url);
      const params = new URLSearchParams(init.body ?? u.search);
      calls.push({ path: u.pathname, method: init.method, params });
      if (u.pathname.endsWith('reseller-balance.json'))
        return ok({ sellingcurrencysymbol: 'USD', availablebalance: '12.50' });
      if (u.pathname.endsWith('available.json'))
        return ok({ 'adafoods.com': { status: 'available', classkey: 'domcno' } });
      if (u.pathname.endsWith('customers/details.json'))
        return ok({ status: 'ERROR', message: 'Customer not found' });
      if (u.pathname.endsWith('customers/signup.json')) return ok(555);
      if (u.pathname.endsWith('contacts/add.json')) return ok(777);
      if (u.pathname.endsWith('domains/register.json'))
        return ok({ entityid: '9001', actionstatus: 'Success' });
      if (u.pathname.endsWith('add-ipv4-record.json')) return ok({ status: 'Success' });
      return ok({ status: 'ERROR', message: 'Insufficient funds in your account' });
    });
    const d = resellerclubDriver(
      { resellerId: '123456', sandbox: true, nameservers: ['dns1.x.com', 'dns2.x.com'] },
      { apiKey: 'rc-key' },
    );
    const t = await d.test();
    expect(t).toMatchObject({ balance: '12.50', currency: 'USD' });
    expect(calls[0].params.get('auth-userid')).toBe('123456');
    expect(calls[0].params.get('api-key')).toBe('rc-key');
    expect(calls[0].path).toContain('/api/billing/reseller-balance.json');

    const [c] = await d.check(['adafoods.com']);
    expect(c).toMatchObject({ domain: 'adafoods.com', available: true });
    const chk = calls.at(-1).params;
    expect(chk.get('domain-name')).toBe('adafoods');
    expect(chk.getAll('tlds')).toEqual(['com']);

    const customerId = await d.ensureCustomer(CONTACT);
    expect(String(customerId)).toBe('555');
    const contactId = await d.addContact(customerId, CONTACT);
    expect(String(contactId)).toBe('777');
    const reg = await d.register({
      domain: 'adafoods.com',
      years: 1,
      nameservers: ['dns1.x.com', 'dns2.x.com'],
      customerId,
      contactId,
    });
    expect(String(reg.orderId)).toBe('9001');
    const rp = calls.at(-1).params;
    expect(calls.at(-1).method).toBe('POST');
    expect(rp.getAll('ns')).toEqual(['dns1.x.com', 'dns2.x.com']);
    expect(rp.get('invoice-option')).toBe('NoInvoice');
    expect(rp.get('reg-contact-id')).toBe('777');

    await d.addDnsRecord('adafoods.com', { type: 'A', host: '@', value: '1.2.3.4' });
    expect(calls.at(-1).params.get('host')).toBeNull(); // root record: host left out
    expect(calls.at(-1).params.get('value')).toBe('1.2.3.4');

    await expect(
      d.addHosting({ domain: 'adafoods.com', customerId, months: 1, planId: '1' }),
    ).rejects.toMatchObject({ insufficientFunds: true });
    setProviderFetch(null);
  });

  it('admin settings accept a ResellerClub connection', async () => {
    const r = await staff.put('/api/admin/settings/domains').send({
      provider: 'resellerclub',
      resellerclub: {
        resellerId: '123456',
        sandbox: true,
        nameservers: ['dns1.x.com', 'dns2.x.com'],
      },
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const g = await staff.get('/api/admin/domains');
    expect(g.body.setup).toMatchObject({ provider: 'resellerclub', sandbox: true });
    expect(g.body.setup.steps.nameservers).toBe(true);
    expect(g.body.setup.steps.account).toBe(false); // no API key yet
  });
});
