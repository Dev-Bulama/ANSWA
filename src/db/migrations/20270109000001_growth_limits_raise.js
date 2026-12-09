/**
 * D-109: higher Growth Agent defaults (300 emails a day per agent, 150 new businesses per search run).
 * Saving the admin Growth page stores the whole settings group, so the old defaults (40 and 30) sit in
 * the database as if chosen. Lift only those exact old values; anything else was a real admin choice.
 * Agents still on the old per-agent default (20 a day) move to the new one (50).
 */
export async function up(knex) {
  const row = await knex('platform_settings').where({ key: 'growth' }).first();
  if (row) {
    const value = typeof row.value === 'string' ? JSON.parse(row.value) : row.value;
    if (value) {
      if (value.dailyCap === 40) value.dailyCap = 300;
      if (value.discoveryBatch === 30) value.discoveryBatch = 150;
      await knex('platform_settings')
        .where({ key: 'growth' })
        .update({ value: JSON.stringify(value) });
    }
  }
  for (const a of await knex('growth_agents').select('id', 'settings')) {
    const s = typeof a.settings === 'string' ? JSON.parse(a.settings) : a.settings;
    if (s?.dailyCap === 20) {
      s.dailyCap = 50;
      await knex('growth_agents')
        .where({ id: a.id })
        .update({ settings: JSON.stringify(s) });
    }
  }
}

export async function down() {}
