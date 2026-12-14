/**
 * Owner alerts (D-131): texts and calls to the owner when an allowance is nearly or fully used, a
 * connection breaks, or a customer waits for a person. New billing_outreach reasons only.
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
  'payment_received',
];
const ADDED = [
  'usage_warning',
  'usage_exhausted',
  'connection_broken',
  'customer_waiting',
  'fix_link',
];
const enumSql = (list) => list.map((v) => `'${v}'`).join(',');

export async function up(knex) {
  await knex.raw(
    `ALTER TABLE billing_outreach MODIFY reason ENUM(${enumSql([...OLD, ...ADDED])}) NOT NULL`,
  );
}

export async function down(knex) {
  await knex('billing_outreach').whereIn('reason', ADDED).del();
  await knex.raw(`ALTER TABLE billing_outreach MODIFY reason ENUM(${enumSql(OLD)}) NOT NULL`);
}
