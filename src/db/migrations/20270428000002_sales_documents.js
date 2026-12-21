/**
 * D-179: quotes and invoices a business sends its own customers, with e-signatures and online
 * payment. Separate from `invoices` (the platform billing the business).
 */
import { createTable, fk, dt, workspaceFk, publicId } from '../schema.js';

export async function up(knex) {
  await createTable(knex, 'sales_documents', (t) => {
    publicId(t);
    workspaceFk(t);
    t.enum('kind', ['quote', 'invoice']).notNullable();
    t.integer('number').unsigned().notNullable();
    fk(t, 'contact_id', 'contacts', { nullable: true, onDelete: 'SET NULL' });
    t.string('customer_name', 160).nullable();
    t.string('customer_email', 191).nullable();
    t.string('customer_phone', 32).nullable();
    t.string('customer_address', 500).nullable();
    t.string('title', 160).nullable();
    t.string('currency', 3).notNullable();
    t.json('lines').notNullable(); // [{ name, description, qty, unitPrice, taxRate }]
    t.bigInteger('subtotal').notNullable().defaultTo(0);
    t.bigInteger('discount').notNullable().defaultTo(0);
    t.bigInteger('tax').notNullable().defaultTo(0);
    t.bigInteger('total').notNullable().defaultTo(0);
    t.bigInteger('amount_paid').notNullable().defaultTo(0);
    t.enum('status', ['draft', 'sent', 'viewed', 'accepted', 'declined', 'paid', 'void', 'expired'])
      .notNullable()
      .defaultTo('draft');
    t.date('issue_date').notNullable();
    t.date('due_date').nullable(); // invoices
    t.date('valid_until').nullable(); // quotes
    t.text('notes').nullable();
    t.text('terms').nullable();
    t.boolean('require_signature').notNullable().defaultTo(false);
    t.string('token', 48).notNullable().unique();
    dt(t, 'sent_at').nullable();
    dt(t, 'viewed_at').nullable();
    dt(t, 'accepted_at').nullable();
    dt(t, 'declined_at').nullable();
    t.string('decline_reason', 500).nullable();
    dt(t, 'signed_at').nullable();
    t.string('signer_name', 160).nullable();
    t.string('signer_ip', 64).nullable();
    fk(t, 'signature_file_id', 'files', { nullable: true, onDelete: 'SET NULL' });
    t.string('signed_hash', 64).nullable(); // SHA-256 of the document as signed
    dt(t, 'paid_at').nullable();
    t.string('paid_note', 200).nullable();
    t.bigInteger('converted_from_id').unsigned().nullable();
    t.integer('reminders_sent').unsigned().notNullable().defaultTo(0);
    dt(t, 'last_reminder_at').nullable();
    fk(t, 'created_by', 'users', { nullable: true, onDelete: 'SET NULL' });
    t.unique(['workspace_id', 'kind', 'number']);
    t.index(['workspace_id', 'status']);
  });
  await knex.raw(
    "ALTER TABLE payments MODIFY purpose ENUM('order','booking_deposit','document') NOT NULL",
  );
  await knex.schema.alterTable('payments', (t) => {
    fk(t, 'document_id', 'sales_documents', { nullable: true, onDelete: 'SET NULL' });
  });
}

export async function down(knex) {
  await knex.schema.alterTable('payments', (t) => {
    t.dropForeign(['document_id']);
    t.dropColumn('document_id');
  });
  await knex('payments').where({ purpose: 'document' }).delete();
  await knex.raw("ALTER TABLE payments MODIFY purpose ENUM('order','booking_deposit') NOT NULL");
  await knex.schema.dropTableIfExists('sales_documents');
}
