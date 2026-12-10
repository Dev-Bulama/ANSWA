/**
 * AI-first support tickets (D-117): the platform's support assistant answers a new ticket first and
 * only brings in a team member when it can't answer or the customer asks for a person.
 */
import { dt, fk } from '../schema.js';

export async function up(knex) {
  await knex.schema.alterTable('support_tickets', (t) => {
    t.enum('handler', ['ai', 'team']).notNullable().defaultTo('team');
    t.boolean('ai_pending').notNullable().defaultTo(false);
    t.tinyint('ai_replies').unsigned().notNullable().defaultTo(0);
    dt(t, 'escalated_at').nullable();
    t.string('escalation_reason', 40).nullable();
    fk(t, 'assigned_to', 'users', { nullable: true, onDelete: 'SET NULL' });
    t.index(['handler', 'status']);
  });
}

export async function down(knex) {
  await knex.schema.alterTable('support_tickets', (t) => {
    t.dropForeign(['assigned_to']);
    t.dropIndex(['handler', 'status']);
    t.dropColumn('assigned_to');
    t.dropColumn('escalation_reason');
    t.dropColumn('escalated_at');
    t.dropColumn('ai_replies');
    t.dropColumn('ai_pending');
    t.dropColumn('handler');
  });
}
