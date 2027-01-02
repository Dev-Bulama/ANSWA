/** Setup reminders for accounts that never set up (D-224). */
export async function up(knex) {
  await knex.schema.alterTable('users', (t) => {
    t.tinyint('setup_reminder_step').unsigned().notNullable().defaultTo(0);
    t.datetime('setup_reminded_at', { precision: 3 }).nullable();
  });
}

export async function down(knex) {
  await knex.schema.alterTable('users', (t) => {
    t.dropColumn('setup_reminder_step');
    t.dropColumn('setup_reminded_at');
  });
}
