/**
 * D-216: click-to-WhatsApp ads set up end to end by the AI. One row per ad campaign (Meta campaign +
 * one ad set), one row per ad version, and one row per person who started a chat from an ad.
 */
import { createTable, fk, publicId, dt, workspaceFk } from '../schema.js';

export async function up(knex) {
  await createTable(knex, 'ad_campaigns', (t) => {
    publicId(t);
    workspaceFk(t);
    t.string('name', 191).notNullable();
    // setting_up | in_review | active | paused | finished | rejected | failed
    t.string('status', 16).notNullable().defaultTo('setting_up');
    t.boolean('demo').notNullable().defaultTo(false);
    fk(t, 'product_id', 'products', { nullable: true, onDelete: 'SET NULL' });
    t.json('promote').nullable(); // { kind, title, price, why }
    t.json('audience').nullable(); // { place, radiusKm, country, ageMin, ageMax }
    t.json('steps').nullable(); // [{ key, state, note }]
    t.string('currency', 3).notNullable();
    t.bigInteger('daily_budget').notNullable(); // minor units of the ad account's currency
    t.smallint('days').unsigned().notNullable();
    t.bigInteger('total_budget').notNullable(); // hard cap (Meta lifetime budget)
    t.bigInteger('spend').notNullable().defaultTo(0);
    t.integer('impressions').unsigned().notNullable().defaultTo(0);
    t.integer('clicks').unsigned().notNullable().defaultTo(0);
    t.integer('conversations').unsigned().notNullable().defaultTo(0); // as counted by Meta
    t.string('ad_account_id', 64).nullable();
    t.string('page_id', 64).nullable();
    t.string('whatsapp_number', 32).nullable();
    t.string('meta_campaign_id', 64).nullable();
    t.string('meta_adset_id', 64).nullable();
    dt(t, 'starts_at').nullable();
    dt(t, 'ends_at').nullable();
    dt(t, 'last_synced_at').nullable();
    t.string('last_error', 500).nullable();
    t.string('review_note', 500).nullable();
    t.json('notified').nullable(); // { approved, rejected, finished, spend50, spend80 }
    fk(t, 'created_by', 'users', { nullable: true, onDelete: 'SET NULL' });
    t.index(['workspace_id', 'status']);
  });

  await createTable(knex, 'ad_creatives', (t) => {
    publicId(t);
    workspaceFk(t);
    fk(t, 'campaign_id', 'ad_campaigns');
    t.string('headline', 120).notNullable();
    t.string('body', 600).notNullable();
    fk(t, 'file_id', 'files', { nullable: true, onDelete: 'SET NULL' });
    t.string('image_hash', 128).nullable();
    t.string('meta_creative_id', 64).nullable();
    t.string('meta_ad_id', 64).nullable();
    // pending | in_review | active | paused | rejected
    t.string('status', 16).notNullable().defaultTo('pending');
    t.string('paused_reason', 300).nullable();
    t.string('review_note', 500).nullable();
    t.bigInteger('spend').notNullable().defaultTo(0);
    t.integer('impressions').unsigned().notNullable().defaultTo(0);
    t.integer('clicks').unsigned().notNullable().defaultTo(0);
    t.integer('conversations').unsigned().notNullable().defaultTo(0);
    t.index(['meta_ad_id']);
  });

  await createTable(knex, 'ad_leads', (t) => {
    workspaceFk(t);
    fk(t, 'campaign_id', 'ad_campaigns', { nullable: true, onDelete: 'SET NULL' });
    fk(t, 'creative_id', 'ad_creatives', { nullable: true, onDelete: 'SET NULL' });
    fk(t, 'contact_id', 'contacts', { onDelete: 'CASCADE' });
    fk(t, 'conversation_id', 'conversations', { nullable: true, onDelete: 'SET NULL' });
    t.string('source_id', 64).nullable(); // Meta ad id
    t.string('headline', 200).nullable();
    t.string('click_id', 255).nullable(); // ctwa_clid
    t.unique(['workspace_id', 'contact_id', 'source_id']);
    t.index(['campaign_id']);
  });
}

export async function down(knex) {
  await knex.schema.dropTableIfExists('ad_leads');
  await knex.schema.dropTableIfExists('ad_creatives');
  await knex.schema.dropTableIfExists('ad_campaigns');
}
