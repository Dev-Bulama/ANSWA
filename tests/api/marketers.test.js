// Marketers programme (D-213): sign-up as a marketer, marketer ID at registration, flat earnings per plan,
// payouts from the minimum, and the admin view.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { agent, makeUser, loginAs, db, PASSWORD, uniqueEmail } from '../helpers/index.js';
import { emit } from '../../src/lib/events.js';
import { createInvoice } from '../../src/modules/billing/service.js';
import { setSetting } from '../../src/modules/platform/settings.service.js';
import { SETTING_DEFAULTS } from '../../src/config/defaults.js';

const register = async (body) =>
  (await agent()).post('/api/auth/register').send({ name: 'Ada Obi', password: PASSWORD, ...body });

/** Sign a business up with the marketer's ID, then let it pay for `plan`. */
async function referAndPay(code, plan, { pay = true } = {}) {
  const email = uniqueEmail('biz');
  const r = await register({ email, workspaceName: 'Biz Ltd', marketerId: code.toLowerCase() });
  expect(r.status).toBe(201);
  const ws = await db('workspaces').where({ public_id: r.body.workspaces[0].id }).first();
  if (!pay) return ws;
  const p = await db('plans').where({ code: plan }).first('id');
  await db('workspaces').where({ id: ws.id }).update({ plan_id: p.id });
  const inv = await createInvoice(ws, {
    kind: 'subscription',
    currency: 'NGN',
    lines: [{ description: plan, quantity: 1, unitAmount: 1000000, amount: 1000000 }],
  });
  await emit('billing.invoice_paid', { workspaceId: ws.id, invoiceId: inv.id });
  return ws;
}

describe('marketers', () => {
  let staff;
  beforeAll(async () => {
    staff = await loginAs(
      await makeUser({ platformRole: 'owner', workspace: false, twoFactor: true }),
    );
    await setSetting('marketers', SETTING_DEFAULTS.marketers);
  });
  afterAll(async () => {
    await setSetting('marketers', SETTING_DEFAULTS.marketers);
  });

  it('signs up a marketer, earns per subscribed person, and pays out from the minimum', async () => {
    const email = uniqueEmail('mk');
    const a = await agent();
    const r = await a
      .post('/api/auth/register')
      .send({ name: 'Musa Marketer', email, password: PASSWORD, asMarketer: true, phone: '0803' });
    expect(r.status).toBe(201);
    expect(r.body.workspaces).toHaveLength(0);
    expect(r.body.marketer).toBe(true);
    let d = (await a.get('/api/marketer')).body;
    const code = d.marketer.code;
    expect(code).toMatch(/^MK[A-Z0-9]{6}$/);
    expect(d.marketer.link).toContain(`/app/register?m=${code}`);

    // A wrong ID is refused before the account exists.
    const bad = await register({ email: uniqueEmail('x'), marketerId: 'MKZZZZZZ' });
    expect(bad.status).toBe(422);
    expect(bad.body.error.details.fields.marketerId).toBeTruthy();

    // Signed up but not paying: counted, not earned, no withdrawal.
    await referAndPay(code, 'growth', { pay: false });
    d = (await a.get('/api/marketer')).body;
    expect(d.stats).toMatchObject({ signups: 1, subscribed: 0, qualified: 0 });
    expect(d.canWithdraw).toBe(false);
    expect((await a.post('/api/marketer/payouts').send(bank)).body.error.code).toBe(
      'PAYOUT_NOT_QUALIFIED',
    );

    // Four paying people = ₦20,000: below the ₦25,000 minimum.
    for (const plan of ['starter', 'growth', 'pro', 'growth']) await referAndPay(code, plan);
    d = (await a.get('/api/marketer')).body;
    expect(d.stats.signups).toBe(5);
    expect(d.stats.qualified).toBe(4);
    expect(d.balances.available.amount).toBe(2000000);
    expect((await a.post('/api/marketer/payouts').send(bank)).body.error.code).toBe(
      'PAYOUT_TOO_SMALL',
    );

    // A second payment by the same person doesn't earn twice.
    const again = await db('marketer_referrals').whereNotNull('earned_at').first();
    const inv = await createInvoice(
      { id: again.workspace_id },
      {
        kind: 'renewal',
        currency: 'NGN',
        lines: [{ description: 'x', quantity: 1, unitAmount: 100, amount: 100 }],
      },
    );
    await emit('billing.invoice_paid', { workspaceId: again.workspace_id, invoiceId: inv.id });
    await referAndPay(code, 'growth');
    d = (await a.get('/api/marketer')).body;
    expect(d.balances.available.amount).toBe(2500000);
    expect(d.canWithdraw).toBe(true);

    const p = await a.post('/api/marketer/payouts').send(bank);
    expect(p.status).toBe(201);
    expect(p.body.payout).toMatchObject({ amount: 2500000, status: 'pending' });
    d = (await a.get('/api/marketer')).body;
    expect(d.balances.available.amount).toBe(0);
    expect(d.balances.requested.amount).toBe(2500000);

    // Admin: list, detail, payout statuses.
    const list = (await staff.get(`/api/admin/marketers?q=${code}`)).body;
    const row = list.marketers.find((m) => m.code === code);
    expect(row).toMatchObject({ signups: 6, subscribed: 5, email });
    const detail = (await staff.get(`/api/admin/marketers/${row.id}`)).body;
    expect(detail.people).toHaveLength(6);
    expect(detail.people.filter((x) => x.subscribed)).toHaveLength(5);
    expect(detail.payouts[0].details).toMatchObject({ accountNumber: '0123456789' });

    const pid = p.body.payout.id;
    const P = `/api/admin/marketers/payouts/${pid}`;
    expect((await staff.post(P).send({ status: 'in_progress' })).body.payout.status).toBe(
      'in_progress',
    );
    expect((await staff.post(P).send({ status: 'paid' })).body.payout.status).toBe('paid');
    expect((await staff.post(P).send({ status: 'pending' })).status).toBe(409);
    d = (await a.get('/api/marketer')).body;
    expect(d.balances.paid.amount).toBe(2500000);
    expect(d.payouts[0].status).toBe('paid');
    const mails = await db('jobs').where({ name: 'notify.email' });
    expect(mails.some((j) => JSON.stringify(j.payload).includes('has been paid'))).toBe(true);

    // A marketer can't see admin pages; a normal user can't see marketer admin data.
    expect((await a.get('/api/admin/marketers')).status).toBe(403);
  });

  it('rejecting a payout returns the money to the balance; plan amounts come from settings', async () => {
    await staff
      .put('/api/admin/marketers/settings')
      .send({ perPlan: { pro: 3000000 }, minWithdrawal: 1000000 })
      .expect(200);
    const owner = await makeUser({ name: 'Existing Person', plan: 'free' });
    const a = await loginAs(owner);
    const j = await a.post('/api/marketer/join').send({});
    expect(j.status).toBe(201);
    const code = j.body.marketer.code;

    await referAndPay(code, 'pro');
    let d = (await a.get('/api/marketer')).body;
    expect(d.balances.available.amount).toBe(3000000);

    const p = await a.post('/api/marketer/payouts').send(bank);
    expect(p.status).toBe(201);
    await staff
      .post(`/api/admin/marketers/payouts/${p.body.payout.id}`)
      .send({ status: 'rejected', note: 'Wrong account name' })
      .expect(200);
    d = (await a.get('/api/marketer')).body;
    expect(d.balances.available.amount).toBe(3000000);
    expect(d.payouts[0]).toMatchObject({ status: 'rejected', note: 'Wrong account name' });

    // Suspended marketers can't withdraw, and their ID stops working for new sign-ups.
    const mk = (await staff.get(`/api/admin/marketers?q=${code}`)).body.marketers[0];
    await staff.patch(`/api/admin/marketers/${mk.id}`).send({ status: 'suspended' }).expect(200);
    expect((await a.post('/api/marketer/payouts').send(bank)).status).toBe(403);
    expect((await register({ email: uniqueEmail('y'), marketerId: code })).status).toBe(422);
  });

  it('is closed when the programme is off', async () => {
    await staff.put('/api/admin/marketers/settings').send({ enabled: false }).expect(200);
    const r = await register({ email: uniqueEmail('mk'), asMarketer: true });
    expect(r.status).toBe(403);
    await setSetting('marketers', { enabled: true });
  });
});

const bank = { bankName: 'GTBank', accountNumber: '0123456789', accountName: 'Musa Marketer' };
