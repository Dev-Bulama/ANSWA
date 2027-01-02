/**
 * WhatsApp ads are a Growth-and-up feature (D-225): Starter plans that still have the original
 * default of 1 running ad go to 0. A value an admin changed by hand is left alone.
 */
export async function up(knex) {
  if (!(await knex.schema.hasTable('plans'))) return;
  const plan = await knex('plans').where({ code: 'starter' }).first();
  if (!plan) return;
  const limits = typeof plan.limits === 'string' ? JSON.parse(plan.limits) : (plan.limits ?? {});
  if (limits.ad_campaigns !== 1) return;
  await knex('plans')
    .where({ id: plan.id })
    .update({ limits: JSON.stringify({ ...limits, ad_campaigns: 0 }) });
}

export async function down() {}
