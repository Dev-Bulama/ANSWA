/**
 * Growth Agent intelligence (D-165): why each prospect was picked (evidence + level), who decides there,
 * how good the contact is, a weighted lead score with a temperature, and the deal stage after a reply.
 * Existing rows keep working: every column is nullable and filled the next time a prospect is checked.
 */
import { dt } from '../schema.js';

export async function up(knex) {
  await knex.schema.alterTable('growth_prospects', (t) => {
    t.string('temperature', 12).nullable(); // hot | warm | cold | unqualified
    t.json('score_breakdown').nullable(); // { relevance, need, intent, access, fit, contact }
    t.string('need', 300).nullable(); // the identified need, worded as likely/asked-for, never as fact
    t.json('evidence').nullable(); // [{ key, kind, label, evidence, url, topic? }]
    t.string('evidence_level', 12).nullable(); // confirmed | strong | potential | none
    t.string('contact_name', 120).nullable(); // a decision-maker the business publishes
    t.string('contact_title', 120).nullable();
    t.string('contact_email', 254).nullable(); // only when the business published it for that person
    t.string('contact_source', 500).nullable(); // page it was found on
    t.string('email_status', 12).nullable(); // verified | unverified | invalid
    dt(t, 'checked_at').nullable(); // last time the contact details were checked
    t.string('source_url', 500).nullable(); // where the business was found (listing, search result)
    t.string('deal_stage', 16).nullable(); // meeting | negotiating | lost (after a response)
    t.index(['agent_id', 'temperature']);
  });
}

export async function down(knex) {
  await knex.schema.alterTable('growth_prospects', (t) => {
    t.dropIndex(['agent_id', 'temperature']);
    for (const c of [
      'temperature',
      'score_breakdown',
      'need',
      'evidence',
      'evidence_level',
      'contact_name',
      'contact_title',
      'contact_email',
      'contact_source',
      'email_status',
      'checked_at',
      'source_url',
      'deal_stage',
    ])
      t.dropColumn(c);
  });
}
