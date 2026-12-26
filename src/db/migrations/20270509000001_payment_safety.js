/**
 * D-205: payments made with a gateway's test keys are marked (no real money), and payments refused
 * by our checks keep the reason (amount/currency/reference mismatch).
 */
export async function up(knex) {
  await knex.schema.alterTable('payments', (t) => {
    t.boolean('test_mode').notNullable().defaultTo(false);
    t.string('failure_reason', 255).nullable();
  });
}

export async function down(knex) {
  await knex.schema.alterTable('payments', (t) => {
    t.dropColumn('test_mode');
    t.dropColumn('failure_reason');
  });
}
