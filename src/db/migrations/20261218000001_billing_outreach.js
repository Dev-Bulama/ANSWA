/** Billing reminders by SMS / WhatsApp and AI billing calls to the workspace owner (D-079). */
import { createTable, fk, publicId, dt, workspaceFk } from '../schema.js';

export async function up(knex) {
  await knex.schema.alterTable('users', (t) => {
    t.string('phone_e164', 32).nullable();
    dt(t, 'phone_verified_at');
    // { sms, whatsapp, calls } booleans; missing = on.
    t.json('billing_alerts').nullable();
  });
  await createTable(knex, 'phone_verifications', (t) => {
    fk(t, 'user_id', 'users');
    t.string('phone_e164', 32).notNullable();
    t.string('code_hash', 128).notNullable();
    t.integer('attempts').notNullable().defaultTo(0);
    dt(t, 'expires_at');
    t.index(['user_id']);
  });
  await createTable(knex, 'billing_outreach', (t) => {
    publicId(t);
    workspaceFk(t);
    fk(t, 'user_id', 'users', { nullable: true, onDelete: 'SET NULL' });
    fk(t, 'invoice_id', 'invoices', { nullable: true, onDelete: 'SET NULL' });
    // One billing problem, e.g. "failed:INV-12" or "trial:42:2026-12-10".
    t.string('issue_key', 120).notNullable();
    t.enum('reason', [
      'trial_ending',
      'renewal_reminder',
      'payment_failed',
      'action_required',
      'grace_ending',
      'trial_last_day',
      'downgraded',
      'pay_link',
    ]).notNullable();
    t.enum('kind', ['sms', 'whatsapp', 'call']).notNullable();
    t.string('to_e164', 32).notNullable();
    t.enum('status', [
      'queued',
      'sent',
      'calling',
      'completed',
      'no_answer',
      'failed',
      'skipped',
    ]).notNullable();
    t.string('detail', 300).nullable();
    t.string('provider', 24).nullable();
    t.string('provider_ref', 191).nullable();
    t.integer('duration_s').nullable();
    t.bigInteger('cost_minor').notNullable().defaultTo(0);
    t.string('currency', 3).notNullable().defaultTo('NGN');
    // What the call or message is about: plan, amount, dates, pay link.
    t.json('context').nullable();
    t.json('transcript').nullable();
    t.json('actions').nullable();
    t.string('summary', 500).nullable();
    dt(t, 'callback_requested_at');
    dt(t, 'answered_at');
    dt(t, 'ended_at');
    t.index(['issue_key', 'kind']);
    t.index(['created_at']);
  });
}

export async function down(knex) {
  await knex.schema.dropTableIfExists('billing_outreach');
  await knex.schema.dropTableIfExists('phone_verifications');
  await knex.schema.alterTable('users', (t) => {
    t.dropColumn('phone_e164');
    t.dropColumn('phone_verified_at');
    t.dropColumn('billing_alerts');
  });
}
