/**
 * D-128: Voicebip phone lines. Numbers can come from Voicebip, either on the platform's account
 * (counted against plan limits) or on the business's own Voicebip account (`own_account`: their
 * bill, not counted). The business's own API key + signing secret live in `integrations`
 * (provider `voicebip`, encrypted).
 */
export async function up(knex) {
  await knex.raw(
    "ALTER TABLE phone_numbers MODIFY provider ENUM('twilio','telnyx','signals','voicebip','demo') NOT NULL",
  );
  await knex.schema.alterTable('phone_numbers', (t) => {
    t.boolean('own_account').notNullable().defaultTo(false);
  });
}

export async function down(knex) {
  await knex('phone_numbers').where({ provider: 'voicebip' }).delete();
  await knex.schema.alterTable('phone_numbers', (t) => {
    t.dropColumn('own_account');
  });
  await knex.raw(
    "ALTER TABLE phone_numbers MODIFY provider ENUM('twilio','telnyx','signals','demo') NOT NULL",
  );
}
