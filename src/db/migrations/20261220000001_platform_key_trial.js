/**
 * Platform-key trial (D-084): a per-workspace end date the admin can extend or end, and two new
 * billing-alert reasons for the "trial ending / ended" texts.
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
];
const NEW = [...OLD, 'keys_trial_ending', 'keys_trial_ended'];
const enumSql = (list) => list.map((v) => `'${v}'`).join(',');

export async function up(knex) {
  await knex.schema.alterTable('workspaces', (t) => {
    t.specificType('platform_keys_until', 'DATETIME(3)').nullable();
  });
  await knex.raw(`ALTER TABLE billing_outreach MODIFY reason ENUM(${enumSql(NEW)}) NOT NULL`);
}

export async function down(knex) {
  await knex('billing_outreach').whereIn('reason', ['keys_trial_ending', 'keys_trial_ended']).del();
  await knex.raw(`ALTER TABLE billing_outreach MODIFY reason ENUM(${enumSql(OLD)}) NOT NULL`);
  await knex.schema.alterTable('workspaces', (t) => {
    t.dropColumn('platform_keys_until');
  });
}
