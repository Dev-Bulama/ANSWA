/** Marketers programme (D-213): marketer accounts with an ID, the people they bring in, flat earnings, payouts. */
import { createTable, fk, publicId, dt } from '../schema.js';

export async function up(knex) {
  await createTable(knex, 'marketers', (t) => {
    publicId(t);
    fk(t, 'user_id', 'users');
    t.unique(['user_id']);
    t.string('code', 16).notNullable().unique();
    t.string('phone', 32).nullable();
    t.enum('status', ['active', 'suspended']).notNullable().defaultTo('active');
    t.string('admin_note', 300).nullable();
  });
  await createTable(knex, 'marketer_payouts', (t) => {
    publicId(t);
    fk(t, 'marketer_id', 'marketers');
    t.bigInteger('amount').notNullable();
    t.string('currency', 3).notNullable();
    t.specificType('details_enc', 'VARBINARY(2048)').nullable(); // bank name, account number, account name
    t.enum('status', ['pending', 'in_progress', 'paid', 'rejected'])
      .notNullable()
      .defaultTo('pending');
    t.string('admin_note', 300).nullable();
    fk(t, 'processed_by', 'users', { nullable: true, onDelete: 'SET NULL' });
    dt(t, 'processed_at').nullable();
    dt(t, 'paid_at').nullable();
    t.index(['status']);
  });
  await createTable(knex, 'marketer_referrals', (t) => {
    fk(t, 'marketer_id', 'marketers');
    fk(t, 'workspace_id', 'workspaces');
    t.unique(['workspace_id']);
    fk(t, 'user_id', 'users', { nullable: true, onDelete: 'SET NULL' }); // the person who signed up
    // Earned once, on the first paid subscription; the amount depends on the plan.
    t.string('plan_code', 32).nullable();
    t.bigInteger('amount').nullable();
    t.string('currency', 3).nullable();
    dt(t, 'earned_at').nullable();
    fk(t, 'invoice_id', 'invoices', { nullable: true, onDelete: 'SET NULL' });
    fk(t, 'payout_id', 'marketer_payouts', { nullable: true, onDelete: 'SET NULL' });
    t.boolean('void').notNullable().defaultTo(false);
  });
}

export async function down(knex) {
  await knex.schema.dropTableIfExists('marketer_referrals');
  await knex.schema.dropTableIfExists('marketer_payouts');
  await knex.schema.dropTableIfExists('marketers');
}
