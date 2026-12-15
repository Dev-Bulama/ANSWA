/**
 * Connected mailboxes (D-153): when checks started failing, so a passing network blip (connection reset,
 * timeout) doesn't mark the mailbox broken or alert the owner; only a failure that lasts does.
 */
export async function up(knex) {
  await knex.schema.alterTable('email_mailbox_connections', (t) => {
    t.datetime('failing_since', { precision: 3 }).nullable();
  });
}

export async function down(knex) {
  await knex.schema.alterTable('email_mailbox_connections', (t) => {
    t.dropColumn('failing_since');
  });
}
