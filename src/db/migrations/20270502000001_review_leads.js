/**
 * D-187: Admin → Review leads. Businesses on Google with a low rating, their public contacts, and
 * whether the platform team has emailed them (through the house Growth Agent).
 */
import { createTable, fk, publicId, dt } from '../schema.js';

export async function up(knex) {
  await createTable(knex, 'review_leads', (t) => {
    publicId(t);
    t.string('place_id', 200).notNullable().unique();
    t.string('name', 200).notNullable();
    t.string('query', 200).nullable();
    t.string('address', 300).nullable();
    t.decimal('rating', 2, 1).nullable();
    t.integer('total').unsigned().notNullable().defaultTo(0);
    t.string('website', 500).nullable();
    t.string('phone', 40).nullable();
    t.string('email', 254).nullable();
    t.enum('email_status', ['unchecked', 'checking', 'found', 'none'])
      .notNullable()
      .defaultTo('unchecked');
    t.string('maps_url', 500).nullable();
    t.json('bad_reviews').nullable();
    t.boolean('demo').notNullable().defaultTo(false);
    t.enum('status', ['new', 'emailed', 'skipped']).notNullable().defaultTo('new');
    fk(t, 'prospect_id', 'growth_prospects', { nullable: true, onDelete: 'SET NULL' });
    dt(t, 'emailed_at').nullable();
    t.string('last_error', 300).nullable();
    t.index(['status', 'rating']);
  });
}

export async function down(knex) {
  await knex.schema.dropTableIfExists('review_leads');
}
