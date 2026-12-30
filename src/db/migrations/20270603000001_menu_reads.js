/** D-223: menu photos read by AI in the background, one photo per row. */
import { createTable, dt, publicId, workspaceFk } from '../schema.js';

export async function up(knex) {
  await createTable(knex, 'menu_reads', (t) => {
    publicId(t);
    workspaceFk(t);
    t.enum('status', ['pending', 'running', 'done', 'failed']).notNullable().defaultTo('pending');
    t.string('mime', 40).notNullable();
    t.specificType('image', 'MEDIUMBLOB').nullable(); // cleared once read
    t.text('result', 'mediumtext').nullable();
    t.string('error', 300).nullable();
    dt(t, 'finished_at').nullable();
  });
}

export async function down(knex) {
  await knex.schema.dropTableIfExists('menu_reads');
}
