/** D-222: kitchen printers that fetch orders from us (Star CloudPRNT, Epson Server Direct Print). */
import { createTable, dt, fk, publicId, workspaceFk } from '../schema.js';

export async function up(knex) {
  await createTable(knex, 'kitchen_printers', (t) => {
    publicId(t);
    workspaceFk(t);
    t.string('name', 80).notNullable();
    t.enum('kind', ['star', 'epson']).notNullable();
    t.string('token', 48).notNullable().unique();
    t.tinyint('width').unsigned().notNullable().defaultTo(48); // characters per line
    t.tinyint('copies').unsigned().notNullable().defaultTo(1);
    t.boolean('active').notNullable().defaultTo(true);
    dt(t, 'last_seen_at').nullable();
    t.string('last_status', 200).nullable();
  });
  await createTable(knex, 'print_jobs', (t) => {
    workspaceFk(t);
    fk(t, 'printer_id', 'kitchen_printers');
    fk(t, 'order_id', 'orders', { nullable: true });
    t.enum('kind', ['order', 'test']).notNullable().defaultTo('order');
    t.enum('status', ['pending', 'sent', 'printed', 'failed']).notNullable().defaultTo('pending');
    t.tinyint('attempts').unsigned().notNullable().defaultTo(0);
    t.text('body').notNullable();
    t.string('error', 200).nullable();
    dt(t, 'sent_at').nullable();
    dt(t, 'printed_at').nullable();
    t.index(['printer_id', 'status']);
  });
}

export async function down(knex) {
  await knex.schema.dropTableIfExists('print_jobs');
  await knex.schema.dropTableIfExists('kitchen_printers');
}
