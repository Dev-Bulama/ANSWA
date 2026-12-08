/** Business email: a read-only link the owner can send to whoever manages their DNS (D-101). */
export async function up(knex) {
  await knex.schema.alterTable('email_domains', (t) => {
    t.string('share_token', 40).nullable().unique();
  });
}

export async function down(knex) {
  await knex.schema.alterTable('email_domains', (t) => {
    t.dropColumn('share_token');
  });
}
