/** D-180: website and sales pages a business builds from sections, published at /p/:slug. */
import { createTable, fk, dt, workspaceFk, publicId } from '../schema.js';

export async function up(knex) {
  await createTable(knex, 'site_pages', (t) => {
    publicId(t);
    workspaceFk(t);
    t.string('slug', 64).notNullable().unique();
    t.string('title', 160).notNullable();
    t.enum('kind', ['website', 'sales', 'event', 'service']).notNullable().defaultTo('website');
    t.enum('status', ['draft', 'published']).notNullable().defaultTo('draft');
    t.json('sections').notNullable();
    t.json('theme').nullable();
    t.json('seo').nullable();
    t.boolean('chat_widget').notNullable().defaultTo(true);
    fk(t, 'lead_source_id', 'lead_sources', { nullable: true, onDelete: 'SET NULL' });
    t.integer('views').unsigned().notNullable().defaultTo(0);
    t.integer('leads').unsigned().notNullable().defaultTo(0);
    t.json('clicks').nullable();
    dt(t, 'published_at').nullable();
    fk(t, 'created_by', 'users', { nullable: true, onDelete: 'SET NULL' });
    dt(t, 'deleted_at').nullable();
    t.index(['workspace_id', 'status']);
  });
}

export async function down(knex) {
  await knex.schema.dropTableIfExists('site_pages');
}
