/**
 * D-123: every paid plan includes the Growth Agent, with limits the admin sets per plan
 * (new prospects a month, agent emails a day, and optional higher values for yearly subscribers).
 * Paid plans that had no prospects get sensible defaults; the admin can change them in Admin → Plans.
 */
const DEFAULTS = {
  starter: [100, 150, 30, 50],
  growth: [500, 750, 100, 150],
  pro: [2000, 3000, 200, 300],
  agency: [5000, 7500, 300, 500],
};
const json = (v) => (typeof v === 'string' ? JSON.parse(v) : (v ?? {}));

const isPaid = (prices) =>
  Object.values(json(prices)).some((p) => Number(p?.monthly) > 0 || Number(p?.yearly) > 0);

export async function up(knex) {
  const plans = await knex('plans').select('id', 'code', 'prices', 'limits');
  for (const p of plans) {
    if (!isPaid(p.prices)) continue;
    const limits = json(p.limits);
    const [m, y, d, dy] = DEFAULTS[p.code] ?? DEFAULTS.starter;
    const next = { ...limits };
    if (!Number(limits.growth_prospects)) {
      next.growth_prospects = m;
      next.growth_prospects_yearly = y;
    }
    if (limits.growth_daily_emails === undefined || limits.growth_daily_emails === 0) {
      next.growth_daily_emails = d;
      next.growth_daily_emails_yearly = dy;
    }
    if (JSON.stringify(next) !== JSON.stringify(limits))
      await knex('plans')
        .where({ id: p.id })
        .update({ limits: JSON.stringify(next) });
  }
}

export async function down() {
  // Limits are admin data from here on: nothing to undo.
}
