/**
 * Phase 11: developer API keys and support tickets. (The Domains & Hosting waitlist reuses
 * feature_waitlist from Phase 9B.)
 * Analytics needs no tables (it reads orders, payments, conversations…); its digest state lives in
 * workspaces.settings.analytics.
 */
import { createTable, dt, fk, publicId, workspaceFk } from '../schema.js';

export async function up(knex) {
  await createTable(knex, 'api_keys', (t) => {
    publicId(t);
    workspaceFk(t);
    fk(t, 'created_by', 'users', { nullable: true, onDelete: 'SET NULL' });
    t.string('name', 80).notNullable();
    t.string('prefix', 16).notNullable(); // shown in the list, e.g. "zk_3F9a"
    t.specificType('key_hash', 'CHAR(64)').notNullable().unique(); // sha256 of the full key
    t.json('scopes').notNullable();
    dt(t, 'last_used_at').nullable();
    t.integer('requests').unsigned().notNullable().defaultTo(0);
    dt(t, 'revoked_at').nullable();
    t.index(['workspace_id', 'revoked_at']);
  });
  await createTable(knex, 'support_tickets', (t) => {
    publicId(t);
    workspaceFk(t);
    fk(t, 'user_id', 'users', { nullable: true, onDelete: 'SET NULL' });
    t.integer('number').unsigned().notNullable();
    t.string('subject', 200).notNullable();
    t.string('category', 32).notNullable().defaultTo('question');
    t.enum('status', ['open', 'waiting', 'solved']).notNullable().defaultTo('open');
    t.enum('priority', ['normal', 'high']).notNullable().defaultTo('normal');
    t.string('page', 300).nullable(); // where in the app it was opened
    dt(t, 'last_reply_at').nullable();
    t.unique(['number']);
    t.index(['status']);
  });
  await createTable(knex, 'support_ticket_messages', (t) => {
    fk(t, 'ticket_id', 'support_tickets');
    fk(t, 'user_id', 'users', { nullable: true, onDelete: 'SET NULL' });
    t.enum('author', ['customer', 'staff', 'bot']).notNullable();
    t.text('body').notNullable();
  });
}

export async function down(knex) {
  await knex.schema.dropTableIfExists('support_ticket_messages');
  await knex.schema.dropTableIfExists('support_tickets');
  await knex.schema.dropTableIfExists('api_keys');
}
