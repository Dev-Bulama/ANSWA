/**
 * Business email DNS checker: a plain-language hint when a record can't be seen (D-101), e.g. a
 * Cloudflare-proxied CNAME or a host typed with the domain on the end.
 */
export async function up(knex) {
  await knex.schema.alterTable('email_dns_records', (t) => {
    t.string('hint', 300).nullable();
  });
}

export async function down(knex) {
  await knex.schema.alterTable('email_dns_records', (t) => {
    t.dropColumn('hint');
  });
}
