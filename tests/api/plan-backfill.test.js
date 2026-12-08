import { afterAll, describe, expect, it } from 'vitest';
import { db, getApp } from '../helpers/index.js';
import { backfillPlanLimits } from '../../src/db/seeds/index.js';
import { PLANS } from '../../src/db/seeds/plans.js';

describe('plan limit backfill', () => {
  const pro = PLANS.find((p) => p.code === 'pro');
  afterAll(async () => {
    await db('plans')
      .where({ code: 'pro' })
      .update({ limits: JSON.stringify(pro.limits) });
  });

  it('adds limits a plan was created without, and keeps the ones already set', async () => {
    await getApp();
    // A Pro plan made before Business Email existed, with one admin edit.
    const old = { ...pro.limits, bots: 99 };
    for (const k of ['email_domains', 'email_addresses', 'emails_per_day', 'growth_prospects'])
      delete old[k];
    await db('plans')
      .where({ code: 'pro' })
      .update({ limits: JSON.stringify(old) });
    expect(await backfillPlanLimits(db)).toEqual(['pro']);
    const row = await db('plans').where({ code: 'pro' }).first();
    const limits = typeof row.limits === 'string' ? JSON.parse(row.limits) : row.limits;
    expect(limits.email_addresses).toBe(pro.limits.email_addresses);
    expect(limits.email_domains).toBe(pro.limits.email_domains);
    expect(limits.bots).toBe(99);
    expect(await backfillPlanLimits(db)).toEqual([]);
  });
});
