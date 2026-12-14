/**
 * D-134: Google reviews pulled from Business Profile keep Google's review id and the reply we posted.
 * D-135: AI search visibility checks (does ChatGPT-style search recommend this business?).
 * D-136: monthly "what we earned you" reports, one per workspace per month.
 */
import { createTable, fk, publicId, dt, workspaceFk } from '../schema.js';

const REASONS = [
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
  'usage_warning',
  'usage_exhausted',
  'connection_broken',
  'customer_waiting',
  'fix_link',
];
const enumSql = (list) => list.map((v) => `'${v}'`).join(',');

export async function up(knex) {
  // D-136: the owner's monthly report text goes through billing outreach.
  await knex.raw(
    `ALTER TABLE billing_outreach MODIFY reason ENUM(${enumSql([...REASONS, 'monthly_report'])}) NOT NULL`,
  );
  await knex.schema.alterTable('reviews', (t) => {
    t.string('external_id', 255).nullable();
    t.text('reply_text').nullable();
    t.string('reply_error', 300).nullable();
    t.unique(['workspace_id', 'source', 'external_id']);
  });

  await createTable(knex, 'visibility_checks', (t) => {
    publicId(t);
    workspaceFk(t);
    fk(t, 'site_id', 'toolkit_sites', { nullable: true, onDelete: 'SET NULL' });
    t.string('business', 160).notNullable();
    t.string('category', 80).nullable();
    t.string('city', 120).nullable();
    t.string('website', 300).nullable();
    t.enum('status', ['pending', 'running', 'done', 'failed']).notNullable().defaultTo('pending');
    t.tinyint('score').unsigned().nullable(); // 0–100: share of questions that named the business
    t.json('questions').nullable(); // [{ q, mentioned, position, names: [...] }]
    t.json('competitors').nullable(); // [{ name, count }]
    t.json('fixes').nullable(); // [{ key, title, why }]
    t.boolean('demo').notNullable().defaultTo(false);
    t.string('error', 300).nullable();
    dt(t, 'finished_at').nullable();
    t.index(['workspace_id', 'created_at']);
  });

  await createTable(knex, 'earnings_reports', (t) => {
    publicId(t);
    workspaceFk(t);
    t.string('month', 7).notNullable(); // YYYY-MM
    t.json('data').notNullable();
    dt(t, 'sent_at').nullable();
    t.string('sent_via', 40).nullable(); // e.g. "email,whatsapp"
    t.unique(['workspace_id', 'month']);
  });
}

export async function down(knex) {
  await knex('billing_outreach').where({ reason: 'monthly_report' }).del();
  await knex.raw(`ALTER TABLE billing_outreach MODIFY reason ENUM(${enumSql(REASONS)}) NOT NULL`);
  await knex.schema.dropTableIfExists('earnings_reports');
  await knex.schema.dropTableIfExists('visibility_checks');
  await knex.schema.alterTable('reviews', (t) => {
    t.dropUnique(['workspace_id', 'source', 'external_id']);
    t.dropColumn('external_id');
    t.dropColumn('reply_text');
    t.dropColumn('reply_error');
  });
}
