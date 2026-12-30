/**
 * D-215: honest email campaign results. Each email recipient keeps the sending provider's message ID so
 * bounce / complaint / delivery events can find it; opens come from a tracking pixel. Campaigns paused
 * automatically (bounce rate, monthly email allowance) say why.
 */
import { dt } from '../schema.js';

export async function up(knex) {
  await knex.schema.alterTable('campaign_recipients', (t) => {
    t.string('provider_id', 191).nullable();
    dt(t, 'bounced_at').nullable();
    dt(t, 'complained_at').nullable();
    t.index(['provider_id']);
  });
  await knex.schema.alterTable('campaigns', (t) => {
    t.string('pause_reason', 300).nullable();
    t.string('sent_from', 191).nullable();
  });
}

export async function down(knex) {
  await knex.schema.alterTable('campaign_recipients', (t) => {
    t.dropIndex(['provider_id']);
    t.dropColumn('provider_id');
    t.dropColumn('bounced_at');
    t.dropColumn('complained_at');
  });
  await knex.schema.alterTable('campaigns', (t) => {
    t.dropColumn('pause_reason');
    t.dropColumn('sent_from');
  });
}
