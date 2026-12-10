/**
 * Bank transfer payments (D-114): customers pay a business by bank transfer, and businesses pay the
 * platform's invoices by transfer or another manual method. One row per transfer request; the
 * money itself still settles through `payments` (orders, deposits) or `billing_payments` (invoices).
 */
import { createTable, dt, fk, publicId, workspaceFk } from '../schema.js';

export async function up(knex) {
  await knex.schema.alterTable('payments', (t) => {
    t.string('method', 16).notNullable().defaultTo('checkout'); // checkout | transfer
  });
  await knex.raw(
    "ALTER TABLE billing_payments MODIFY gateway ENUM('paystack','flutterwave','stripe','demo','manual') NOT NULL",
  );
  await knex.raw(
    "ALTER TABLE billing_payments MODIFY method ENUM('checkout','saved','transfer','manual') NOT NULL",
  );
  await createTable(knex, 'bank_transfers', (t) => {
    publicId(t);
    workspaceFk(t);
    t.enum('kind', ['payment', 'invoice']).notNullable();
    fk(t, 'payment_id', 'payments', { nullable: true, onDelete: 'CASCADE' });
    fk(t, 'invoice_id', 'invoices', { nullable: true, onDelete: 'CASCADE' });
    t.string('token', 40).notNullable().unique(); // public page /t/:token
    t.enum('mode', ['manual', 'automatic']).notNullable().defaultTo('manual');
    t.string('provider', 16).nullable(); // automatic: paystack | flutterwave | demo
    t.string('code', 20).notNullable(); // what the customer writes in the transfer description
    t.bigInteger('amount').notNullable();
    t.string('currency', 3).notNullable();
    t.json('accounts').notNullable(); // [{ bankName, accountNumber, accountName }] shown to the payer
    t.string('return_url', 500).nullable();
    t.string('description', 300).nullable();
    t.enum('status', ['awaiting', 'claimed', 'confirmed', 'rejected', 'expired'])
      .notNullable()
      .defaultTo('awaiting');
    t.string('sender_name', 120).nullable();
    t.string('sender_bank', 80).nullable();
    t.string('sender_note', 300).nullable();
    dt(t, 'claimed_at').nullable();
    t.string('receipt_file', 26).nullable(); // files.public_id
    t.string('receipt_mime', 60).nullable();
    t.string('receipt_hash', 64).nullable().index();
    t.json('checks').nullable();
    dt(t, 'checked_at').nullable();
    dt(t, 'expires_at').nullable();
    dt(t, 'decided_at').nullable();
    t.bigInteger('decided_by').unsigned().nullable();
    t.enum('decided_via', ['owner', 'admin', 'auto']).nullable();
    t.string('reject_reason', 300).nullable();
    t.index(['workspace_id', 'status']);
    t.index(['kind', 'status']);
  });
}

export async function down(knex) {
  await knex.schema.dropTableIfExists('bank_transfers');
  await knex.raw("ALTER TABLE billing_payments MODIFY method ENUM('checkout','saved') NOT NULL");
  await knex.raw(
    "ALTER TABLE billing_payments MODIFY gateway ENUM('paystack','flutterwave','stripe','demo') NOT NULL",
  );
  await knex.schema.alterTable('payments', (t) => t.dropColumn('method'));
}
