/**
 * Payment alerts (D-087): which alerts a payment already raised (so retries and repeated webhooks
 * don't alert twice), and a billing_outreach reason for the "a customer just paid" call and text.
 */
const OLD = [
  'trial_ending',
  'renewal_reminder',
  'payment_failed',
  'action_required',
  'grace_ending',
  'trial_last_day',
  'downgraded',
  'pay_link',
  'keys_trial_ending',
  'keys_trial_ended',
];
const NEW = [...OLD, 'payment_received'];
const enumSql = (list) => list.map((v) => `'${v}'`).join(',');

export async function up(knex) {
  await knex.schema.alterTable('payments', (t) => {
    t.json('alerts').nullable();
  });
  await knex.raw(`ALTER TABLE billing_outreach MODIFY reason ENUM(${enumSql(NEW)}) NOT NULL`);
}

export async function down(knex) {
  await knex('billing_outreach').where({ reason: 'payment_received' }).del();
  await knex.raw(`ALTER TABLE billing_outreach MODIFY reason ENUM(${enumSql(OLD)}) NOT NULL`);
  await knex.schema.alterTable('payments', (t) => {
    t.dropColumn('alerts');
  });
}
