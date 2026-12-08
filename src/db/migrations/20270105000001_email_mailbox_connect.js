/**
 * Business email: connect an existing mailbox (Hostinger, Zoho, Titan…) over SMTP/IMAP (D-104).
 * The table was reserved in Phase 9B (D-095); this links each connection to the address it serves
 * and remembers the IMAP UIDVALIDITY so a reset mailbox isn't re-imported.
 */
export async function up(knex) {
  await knex.schema.alterTable('email_mailbox_connections', (t) => {
    t.bigInteger('address_id')
      .unsigned()
      .nullable()
      .references('id')
      .inTable('email_addresses')
      .onDelete('CASCADE');
    t.bigInteger('uid_validity').unsigned().nullable();
  });
}

export async function down(knex) {
  await knex.schema.alterTable('email_mailbox_connections', (t) => {
    t.dropForeign(['address_id']);
    t.dropColumn('address_id');
    t.dropColumn('uid_validity');
  });
}
