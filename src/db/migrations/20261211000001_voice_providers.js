/**
 * Voice providers (D-067): numbers can come from Telnyx or Signals as well as
 * Twilio, keep provider-specific ids (TeXML app, Signals block + voice app), and
 * a released number can be taken again later.
 */
export async function up(knex) {
  await knex.raw(
    "ALTER TABLE phone_numbers MODIFY provider ENUM('twilio','telnyx','signals','demo') NOT NULL",
  );
  await knex.schema.alterTable('phone_numbers', (t) => {
    t.json('provider_meta').nullable();
    t.dropUnique(['e164']);
    t.index(['e164']);
  });
}

export async function down(knex) {
  await knex('phone_numbers').whereIn('provider', ['telnyx', 'signals']).delete();
  await knex.schema.alterTable('phone_numbers', (t) => {
    t.dropColumn('provider_meta');
    t.dropIndex(['e164']);
    t.unique(['e164']);
  });
  await knex.raw("ALTER TABLE phone_numbers MODIFY provider ENUM('twilio','demo') NOT NULL");
}
