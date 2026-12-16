/**
 * Prepaid SMS credits (D-156): a balance per workspace, used for platform SMS once the plan's monthly
 * allowance is spent. Bought through a normal platform invoice; every change is in the ledger.
 */
import { createTable, fk, workspaceFk } from '../schema.js';

export async function up(knex) {
  await knex.schema.alterTable('workspaces', (t) => {
    t.integer('sms_credits').notNullable().defaultTo(0);
  });
  await createTable(knex, 'sms_credit_ledger', (t) => {
    workspaceFk(t);
    t.integer('delta').notNullable();
    t.integer('balance_after').notNullable();
    t.string('reason', 24).notNullable(); // purchase | send | grant | adjust
    fk(t, 'invoice_id', 'invoices', { nullable: true, onDelete: 'SET NULL' });
    t.string('note', 200).nullable();
    t.index(['workspace_id', 'id']);
  });
}

export async function down(knex) {
  await knex.schema.dropTableIfExists('sms_credit_ledger');
  await knex.schema.alterTable('workspaces', (t) => {
    t.dropColumn('sms_credits');
  });
}
