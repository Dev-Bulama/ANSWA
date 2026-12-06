/**
 * Payment call escalation (D-088): who on the team wants payment calls (null = default: owners yes,
 * others no), and who confirmed they're attending to a paying customer (stops further calls).
 */
export async function up(knex) {
  await knex.schema.alterTable('workspace_members', (t) => {
    t.boolean('payment_calls').nullable();
  });
  await knex.schema.alterTable('payments', (t) => {
    t.bigInteger('attended_by').unsigned().nullable();
    t.foreign('attended_by').references('id').inTable('users').onDelete('SET NULL');
    t.specificType('attended_at', 'DATETIME(3)').nullable();
  });
}

export async function down(knex) {
  await knex.schema.alterTable('payments', (t) => {
    t.dropForeign('attended_by');
    t.dropColumn('attended_by');
    t.dropColumn('attended_at');
  });
  await knex.schema.alterTable('workspace_members', (t) => {
    t.dropColumn('payment_calls');
  });
}
