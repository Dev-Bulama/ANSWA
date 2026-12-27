/** D-209: reminders 7/3/1 days before renewal, renew early, and the unpaid-renewal pause + pop-up. */
import { describe, expect, it } from 'vitest';
import { makeUser, loginAs, db } from '../helpers/index.js';
import { markInvoicePaid, renewalInvoice, runRenewals } from '../../src/modules/billing/service.js';
import { effectiveLimits } from '../../src/modules/billing/limits.js';

const DAY = 86400_000;
const json = (v) => (typeof v === 'string' ? JSON.parse(v) : v);

async function reminderMails(to) {
  const rows = await db('jobs').where({ name: 'mail.send' });
  return rows
    .map((r) => json(r.payload))
    .filter((p) => p.to === to && p.template === 'billing_renewal_reminder');
}

async function setup(name) {
  const owner = await makeUser({ name, plan: 'growth' });
  const a = await loginAs(owner);
  const W = (x) => `/api/w/${owner.ws.public_id}${x}`;
  await a.get(W('/billing')); // creates the subscription row
  const plan = await db('plans').where({ code: 'growth' }).first('id');
  const setSub = (patch) => db('subscriptions').where({ workspace_id: owner.ws.id }).update(patch);
  await setSub({
    plan_id: plan.id,
    status: 'active',
    interval: 'monthly',
    currency: 'NGN',
    current_period_start: new Date(Date.now() - 23 * DAY),
    current_period_end: new Date(Date.now() + 7 * DAY),
    cancel_at_period_end: false,
  });
  return { owner, a, W, setSub };
}

describe('renewal reminders', () => {
  it('reminds 7, 3 and 1 days before, once each, and shows the pop-up', async () => {
    const { owner, a, W, setSub } = await setup('Remind Shop');
    const st = await a.get(W('/billing/status'));
    expect(st.body.canManage).toBe(true);
    expect(st.body.status).toMatchObject({ state: 'renew_soon', daysLeft: 7, card: null });

    await runRenewals();
    expect(await reminderMails(owner.email)).toHaveLength(1);
    await runRenewals();
    expect(await reminderMails(owner.email)).toHaveLength(1);

    await setSub({ current_period_end: new Date(Date.now() + 3 * DAY) });
    await runRenewals();
    await setSub({ current_period_end: new Date(Date.now() + 1 * DAY) });
    await runRenewals();
    const mails = await reminderMails(owner.email);
    expect(mails).toHaveLength(3);
    const notes = await db('notifications')
      .where({ workspace_id: owner.ws.id, type: 'billing' })
      .count({ n: '*' })
      .first();
    expect(Number(notes.n)).toBeGreaterThanOrEqual(3);

    // Far from renewal: no pop-up.
    await setSub({ current_period_end: new Date(Date.now() + 20 * DAY) });
    expect((await a.get(W('/billing/status'))).body.status.state).toBe('ok');
  });

  it('renews early without losing days', async () => {
    const { owner, a, W } = await setup('Early Shop');
    const end = (await db('subscriptions').where({ workspace_id: owner.ws.id }).first())
      .current_period_end;
    const r = await a.post(W('/billing/renew-now'));
    expect(r.status).toBe(200);
    expect(r.body.payUrl).toMatch(/\/billing\/invoice\//);
    const again = await a.post(W('/billing/renew-now'));
    expect(again.body.payUrl).toBe(r.body.payUrl); // same invoice, not a second one
    const inv = await db('invoices')
      .where({ workspace_id: owner.ws.id, kind: 'renewal', status: 'open' })
      .first();
    await markInvoicePaid(inv);
    const sub = await db('subscriptions').where({ workspace_id: owner.ws.id }).first();
    expect(new Date(sub.current_period_start).getTime()).toBe(new Date(end).getTime());
    expect(new Date(sub.current_period_end) > new Date(Date.now() + 30 * DAY)).toBe(true);
    expect((await a.get(W('/billing/status'))).body.status.state).toBe('ok');
  });

  it('pauses paid features while a renewal is unpaid and offers pay, upgrade or Free', async () => {
    const { owner, a, W, setSub } = await setup('Unpaid Shop');
    const ws = await db('workspaces').where({ id: owner.ws.id }).first();
    const paidLimits = (await effectiveLimits(ws)).limits;
    const sub = await db('subscriptions').where({ workspace_id: ws.id }).first();
    await renewalInvoice(ws, sub);
    await setSub({ status: 'past_due', grace_until: new Date(Date.now() + 5 * DAY) });

    const st = (await a.get(W('/billing/status'))).body.status;
    expect(st).toMatchObject({ state: 'expired', plan: 'Growth', paused: true, freeOption: true });
    expect(st.payUrl).toMatch(/\/billing\/invoice\//);

    const paused = await effectiveLimits(ws);
    expect(paused.paused).toBe(true);
    const free = await db('plans').where({ code: 'free' }).first('limits');
    expect(paused.limits).toEqual(json(free.limits));
    expect(paused.limits).not.toEqual(paidLimits);

    // "Continue on the Free plan" from the pop-up.
    expect((await a.post(W('/billing/continue-free'))).status).toBe(200);
    const after = await db('subscriptions').where({ workspace_id: ws.id }).first();
    expect(after.status).toBe('free');
    expect((await a.get(W('/billing/status'))).body.status.state).toBe('ok');
    expect((await effectiveLimits(ws)).paused).toBe(false);
  });
});
