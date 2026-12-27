/**
 * D-208: the orders box, a script a business adds to its own website (wherever it adds a chat
 * script) to see the orders and customers its assistant brings in. One per workspace.
 */
import { createTable, workspaceFk, dt } from '../schema.js';

export async function up(knex) {
  await createTable(knex, 'orders_boxes', (t) => {
    workspaceFk(t);
    t.string('key', 40).notNullable().unique(); // public: it sits in the script tag
    t.boolean('enabled').notNullable().defaultTo(true);
    t.json('domains').nullable(); // websites it may run on; empty = any
    t.string('code_hash', 255).nullable(); // access code people type to open it
    t.integer('version').notNullable().defaultTo(1); // bump = sign every browser out
    dt(t, 'last_opened_at').nullable();
    t.unique(['workspace_id']);
  });
}

export async function down(knex) {
  await knex.schema.dropTableIfExists('orders_boxes');
}
