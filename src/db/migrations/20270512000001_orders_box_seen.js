/** D-208: where the orders box script last loaded, so the dashboard can say "seen on yoursite.com". */
export async function up(knex) {
  await knex.schema.alterTable('orders_boxes', (t) => {
    t.string('last_seen_host', 191).nullable();
    t.datetime('last_seen_at', { precision: 3 }).nullable();
    t.boolean('last_seen_ok').notNullable().defaultTo(true);
  });
}

export async function down(knex) {
  await knex.schema.alterTable('orders_boxes', (t) => {
    t.dropColumn('last_seen_host');
    t.dropColumn('last_seen_at');
    t.dropColumn('last_seen_ok');
  });
}
