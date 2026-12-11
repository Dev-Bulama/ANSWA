/** D-123: every paid plan includes the Growth Agent, with admin-set monthly and yearly limits. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeUser, loginAs, db } from '../helpers/index.js';
import { limitsForInterval } from '../../src/modules/billing/limits.js';
import { sendQueue } from '../../src/modules/growth/service.js';
import { up as growthOnPaidPlans } from '../../src/db/migrations/20270215000001_growth_on_paid_plans.js';

const json = (v) => (typeof v === 'string' ? JSON.parse(v) : v);

describe('growth agent on every paid plan', () => {
  let starterLimits;

  beforeAll(async () => {
    starterLimits = (await db('plans').where({ code: 'starter' }).first('limits')).limits;
  });

  afterAll(async () => {
    await db('plans')
      .where({ code: 'starter' })
      .update({ limits: JSON.stringify(json(starterLimits)) });
    await db('plans').where({ code: 'custom_growth_test' }).del();
  });

  it('uses the yearly numbers for yearly subscribers, else the monthly ones', () => {
    const l = { growth_prospects: 100, growth_prospects_yearly: 150, growth_daily_emails: 20 };
    expect(limitsForInterval(l, 'monthly')).toEqual({
      growth_prospects: 100,
      growth_daily_emails: 20,
    });
    expect(limitsForInterval(l, 'yearly')).toEqual({
      growth_prospects: 150,
      growth_daily_emails: 20,
    });
  });

  it('shows the plan allowance and caps daily emails by plan and interval', async () => {
    const owner = await makeUser({ name: 'Starter Shop', plan: 'starter' });
    const a = await loginAs(owner);
    const W = (p) => `/api/w/${owner.ws.public_id}${p}`;
    let r = await a.get(W('/growth'));
    expect(r.status).toBe(200);
    expect(r.body.plan).toMatchObject({
      included: true,
      prospects: 100,
      prospectsUsed: 0,
      dailyEmails: 30,
    });
    // The agent's own setting (50 a day) is higher than the plan's: the plan wins.
    expect(r.body.queue.dailyCap).toBe(30);

    await a.get(W('/billing')); // subscriptions are created lazily
    await db('subscriptions').where({ workspace_id: owner.ws.id }).update({ interval: 'yearly' });
    r = await a.get(W('/growth'));
    expect(r.body.plan).toMatchObject({ prospects: 150, dailyEmails: 50 });
    const agent = await db('growth_agents').where({ workspace_id: owner.ws.id }).first();
    expect((await sendQueue(agent)).dailyCap).toBe(50);
  });

  it("explains that Free doesn't include it and won't start", async () => {
    const owner = await makeUser({ name: 'Free Shop', plan: 'free' });
    const a = await loginAs(owner);
    const W = (p) => `/api/w/${owner.ws.public_id}${p}`;
    expect((await a.get(W('/growth'))).body.plan).toMatchObject({ included: false });
    const r = await a.post(W('/growth/resume'));
    expect(r.status).toBe(402);
    expect(r.body.error.code).toBe('PLAN_LIMIT');
  });

  it('lets the admin set monthly and yearly limits per plan', async () => {
    const staff = await makeUser({ platformRole: 'admin', workspace: false, twoFactor: true });
    const admin = await loginAs(staff);
    const starter = (await admin.get('/api/admin/plans')).body.plans.find(
      (p) => p.code === 'starter',
    );
    const r = await admin.put('/api/admin/plans/starter').send({
      name: starter.name,
      tagline: starter.tagline,
      prices: starter.prices,
      limits: {
        growth_prospects: 250,
        growth_prospects_yearly: null,
        growth_daily_emails: 40,
        growth_daily_emails_yearly: 60,
      },
      highlights: starter.highlights ?? [],
      trialDays: starter.trialDays,
      isPublic: true,
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const limits = json((await db('plans').where({ code: 'starter' }).first()).limits);
    expect(limits).toMatchObject({
      growth_prospects: 250,
      growth_prospects_yearly: null,
      growth_daily_emails: 40,
      growth_daily_emails_yearly: 60,
      channels: json(starterLimits).channels, // untouched limits kept
    });
    expect(limitsForInterval(limits, 'yearly')).toMatchObject({
      growth_prospects: 250, // empty yearly = same as monthly
      growth_daily_emails: 60,
    });
  });

  it('gives paid plans without the agent a starting allowance (migration)', async () => {
    await db('plans').insert({
      code: 'custom_growth_test',
      name: 'Custom',
      prices: JSON.stringify({ NGN: { monthly: 500000, yearly: 5000000 } }),
      limits: JSON.stringify({ seats: 2, growth_prospects: 0 }),
      highlights: '[]',
      trial_days: 0,
      is_public: false,
      sort: 99,
    });
    const free = json((await db('plans').where({ code: 'free' }).first()).limits);
    await growthOnPaidPlans(db);
    const custom = json((await db('plans').where({ code: 'custom_growth_test' }).first()).limits);
    expect(custom).toMatchObject({
      seats: 2,
      growth_prospects: 100,
      growth_prospects_yearly: 150,
      growth_daily_emails: 30,
      growth_daily_emails_yearly: 50,
    });
    // Free stays as it was.
    expect(json((await db('plans').where({ code: 'free' }).first()).limits)).toEqual(free);
  });
});
