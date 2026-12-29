/**
 * Funding outreach (D-212): optional emails + follow-ups to funders from the Funding Finder.
 */
import crypto from 'node:crypto';
import { FUNDERS } from '../../modules/growth/funders.js';

export async function up(knex) {
  await knex.schema.alterTable('funding_opportunities', (t) => {
    t.boolean('invite_only').notNullable().defaultTo(false);
    t.string('contact_email', 254).nullable();
    t.string('contact_source', 500).nullable();
    t.enu('outreach', [
      'none',
      'finding',
      'no_email',
      'queued',
      'waiting_approval',
      'sent',
      'replied',
      'stopped',
      'finished',
    ])
      .notNullable()
      .defaultTo('none');
    t.integer('outreach_step').notNullable().defaultTo(0);
    t.datetime('next_outreach_at', { precision: 3 }).nullable();
    t.datetime('last_outreach_at', { precision: 3 }).nullable();
    t.integer('thread_id').unsigned().nullable();
    t.string('pending_subject', 255).nullable();
    t.text('pending_body').nullable();
    t.string('outreach_note', 300).nullable();
    t.index(['outreach', 'next_outreach_at']);
  });
  // Starter funders that only fund by invitation or through partners (stored before this column existed).
  const closed = FUNDERS.filter((f) => !f.open).map((f) =>
    crypto.createHash('sha1').update(`funder:${f.key}`).digest('hex'),
  );
  if (closed.length)
    await knex('funding_opportunities').whereIn('url_hash', closed).update({ invite_only: true });
}

export async function down(knex) {
  await knex.schema.alterTable('funding_opportunities', (t) => {
    t.dropIndex(['outreach', 'next_outreach_at']);
    for (const c of [
      'invite_only',
      'contact_email',
      'contact_source',
      'outreach',
      'outreach_step',
      'next_outreach_at',
      'last_outreach_at',
      'thread_id',
      'pending_subject',
      'pending_body',
      'outreach_note',
    ])
      t.dropColumn(c);
  });
}
