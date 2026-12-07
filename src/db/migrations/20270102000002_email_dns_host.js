/** Business email: where the domain's DNS is managed, read from its nameservers (D-101). */
export async function up(knex) {
  await knex.schema.alterTable('email_domains', (t) => {
    t.json('dns_host').nullable();
  });
}

export async function down(knex) {
  await knex.schema.alterTable('email_domains', (t) => {
    t.dropColumn('dns_host');
  });
}
