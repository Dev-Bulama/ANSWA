/**
 * D-188: users change their sign-in email from their profile. The new address is confirmed by a link
 * before it replaces the old one.
 */
import { createTable, fk, dt } from '../schema.js';

export async function up(knex) {
  await createTable(knex, 'email_changes', (t) => {
    fk(t, 'user_id', 'users');
    t.string('new_email', 254).notNullable();
    t.specificType('token_hash', 'CHAR(64)').notNullable().unique();
    dt(t, 'expires_at').notNullable();
    dt(t, 'used_at').nullable();
  });
}

export async function down(knex) {
  await knex.schema.dropTableIfExists('email_changes');
}
