/**
 * D-183: one-click unsubscribe headers (RFC 8058) on emails that carry their own unsubscribe link
 * (Growth Agent outreach), stored with the message so every send attempt adds them.
 */
export async function up(knex) {
  await knex.schema.alterTable('email_messages', (t) => {
    t.string('list_unsubscribe', 500).nullable();
  });
}

export async function down(knex) {
  await knex.schema.alterTable('email_messages', (t) => {
    t.dropColumn('list_unsubscribe');
  });
}
