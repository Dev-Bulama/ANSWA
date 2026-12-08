/**
 * Growth Agent nurture (D-108): after someone clicks or replies, the agent keeps following up with
 * a series aimed at the purchase (then a monthly check-in) until they buy, unsubscribe or bounce.
 * Purchases are tracked from paid orders (any workspace) and, for the platform's own house workspace,
 * from sign-ups and paid plan invoices.
 */
import { dt } from '../schema.js';

const STATUSES = [
  'found',
  'qualified',
  'contacting',
  'replied',
  'clicked',
  'signed_up',
  'converted',
  'unsubscribed',
  'bounced',
  'finished',
  'skipped',
];

export async function up(knex) {
  await knex.schema.alterTable('growth_prospects', (t) => {
    t.tinyint('nurture_step').unsigned().notNullable().defaultTo(0);
    dt(t, 'nurture_next_at').nullable();
    dt(t, 'last_reply_at').nullable();
    dt(t, 'signed_up_at').nullable();
    dt(t, 'converted_at').nullable();
    t.bigInteger('customer_workspace_id').unsigned().nullable().index();
    t.index(['agent_id', 'nurture_next_at']);
  });
  await knex.raw(
    `ALTER TABLE growth_prospects MODIFY status ENUM(${STATUSES.map((s) => `'${s}'`).join(',')}) NOT NULL DEFAULT 'found'`,
  );
  await knex.schema.alterTable('growth_messages', (t) => {
    // outreach: the first emails; nurture: after a click/reply, until they buy; reply: an answer to them
    t.string('kind', 12).notNullable().defaultTo('outreach');
  });
}

export async function down(knex) {
  await knex('growth_prospects').where({ status: 'signed_up' }).update({ status: 'clicked' });
  await knex.raw(
    `ALTER TABLE growth_prospects MODIFY status ENUM(${STATUSES.filter((s) => s !== 'signed_up')
      .map((s) => `'${s}'`)
      .join(',')}) NOT NULL DEFAULT 'found'`,
  );
  await knex.schema.alterTable('growth_messages', (t) => t.dropColumn('kind'));
  await knex.schema.alterTable('growth_prospects', (t) => {
    t.dropIndex(['agent_id', 'nurture_next_at']);
    t.dropIndex(['customer_workspace_id']);
    t.dropColumn('nurture_step');
    t.dropColumn('nurture_next_at');
    t.dropColumn('last_reply_at');
    t.dropColumn('signed_up_at');
    t.dropColumn('converted_at');
    t.dropColumn('customer_workspace_id');
  });
}
