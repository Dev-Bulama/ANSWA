/** D-176: growth prospects are individuals or businesses (filter + "who to find"). */
export async function up(knex) {
  await knex.schema.alterTable('growth_prospects', (t) => {
    t.enum('party', ['business', 'individual']).notNullable().defaultTo('business');
    t.index(['workspace_id', 'party']);
  });
  // Existing prospects from public posts are people.
  await knex('growth_prospects').where({ source: 'social' }).update({ party: 'individual' });
}

export async function down(knex) {
  await knex.schema.alterTable('growth_prospects', (t) => {
    t.dropIndex(['workspace_id', 'party']);
    t.dropColumn('party');
  });
}
