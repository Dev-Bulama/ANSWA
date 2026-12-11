/**
 * Image generations run in the background (D-122): a flyer at high quality can take longer than
 * the hosting proxy waits for one request, so the browser starts a generation and checks back.
 */
import { createTable, fk, publicId, dt, workspaceFk } from '../schema.js';

export async function up(knex) {
  await createTable(knex, 'content_generations', (t) => {
    publicId(t);
    workspaceFk(t);
    fk(t, 'user_id', 'users', { nullable: true, onDelete: 'SET NULL' });
    t.string('kind', 16).notNullable(); // generate | variations | edit
    t.string('status', 16).notNullable().defaultTo('pending'); // pending | running | done | failed
    t.json('request').notNullable();
    t.json('item_ids').nullable(); // content_items public ids
    t.json('error').nullable(); // { code, message, status, details, cta }
    dt(t, 'started_at').nullable();
    dt(t, 'finished_at').nullable();
    t.index(['workspace_id', 'created_at']);
  });
}

export async function down(knex) {
  await knex.schema.dropTableIfExists('content_generations');
}
