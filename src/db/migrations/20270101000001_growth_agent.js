/**
 * Growth Agent (D-100): an AI prospecting agent per workspace. It finds businesses that fit the owner's
 * ideal customer (OpenStreetMap listings + their own websites), writes a short personal email, follows
 * up a few times, and stops the moment someone replies, clicks, unsubscribes or bounces. Replies and
 * clicks become CRM leads. Emails go out through the workspace's Business Email domain, so they thread
 * into the webmail and replies arrive like any other email.
 */
import { createTable, fk, publicId, dt, workspaceFk } from '../schema.js';

export async function up(knex) {
  await createTable(knex, 'growth_agents', (t) => {
    publicId(t);
    workspaceFk(t);
    t.enum('status', ['setup', 'running', 'paused']).notNullable().defaultTo('setup');
    t.string('pause_reason', 300).nullable();
    t.boolean('admin_paused').notNullable().defaultTo(false); // only staff can lift it
    t.json('settings').notNullable(); // ideal customer, places, offer, link, steps, caps, approval
    fk(t, 'address_id', 'email_addresses', { nullable: true, onDelete: 'SET NULL' });
    dt(t, 'last_discovery_at').nullable();
    dt(t, 'next_discovery_at').nullable();
    t.string('last_error', 500).nullable();
    t.unique(['workspace_id']);
    t.index(['status']);
  });

  await createTable(knex, 'growth_prospects', (t) => {
    publicId(t);
    workspaceFk(t);
    fk(t, 'agent_id', 'growth_agents', { onDelete: 'CASCADE' });
    t.string('name', 200).notNullable();
    t.string('category', 80).nullable();
    t.string('website', 500).nullable();
    t.string('domain', 253).nullable();
    t.string('email', 254).nullable();
    t.string('phone', 40).nullable();
    t.string('city', 120).nullable();
    t.string('country', 2).nullable();
    t.json('socials').nullable(); // { facebook, instagram, x, linkedin, tiktok, youtube, whatsapp }
    t.json('signals').nullable(); // what the site shows: hasChat, hasBooking, title, description…
    t.string('source', 24).notNullable(); // osm | brave | manual | demo
    t.string('source_ref', 120).nullable(); // e.g. osm node id (dedupe)
    t.tinyint('fit_score').unsigned().nullable(); // 0–100
    t.string('fit_reason', 500).nullable();
    t.enum('status', [
      'found', // listed, not yet checked
      'qualified', // fits and has an email: ready to contact
      'contacting', // in the sequence
      'replied',
      'clicked',
      'converted',
      'unsubscribed',
      'bounced',
      'finished', // sequence ended without a response
      'skipped', // no email, poor fit, blocked country, suppressed or excluded by a person
    ])
      .notNullable()
      .defaultTo('found');
    t.string('skip_reason', 200).nullable();
    t.tinyint('step').unsigned().notNullable().defaultTo(0); // emails sent so far
    dt(t, 'next_send_at').nullable();
    dt(t, 'last_sent_at').nullable();
    dt(t, 'responded_at').nullable();
    fk(t, 'thread_id', 'email_threads', { nullable: true, onDelete: 'SET NULL' });
    fk(t, 'contact_id', 'contacts', { nullable: true, onDelete: 'SET NULL' });
    t.string('token', 40).notNullable().unique(); // click + unsubscribe links
    t.unique(['agent_id', 'email']);
    t.unique(['agent_id', 'domain']);
    t.index(['agent_id', 'status', 'next_send_at']);
    t.index(['thread_id']);
  });

  await createTable(knex, 'growth_messages', (t) => {
    publicId(t);
    workspaceFk(t);
    fk(t, 'prospect_id', 'growth_prospects', { onDelete: 'CASCADE' });
    t.tinyint('step').unsigned().notNullable();
    t.string('subject', 255).notNullable();
    t.text('body').notNullable();
    t.boolean('ai_written').notNullable().defaultTo(false);
    t.enum('status', ['pending_approval', 'approved', 'sent', 'failed', 'discarded'])
      .notNullable()
      .defaultTo('pending_approval');
    fk(t, 'email_message_id', 'email_messages', { nullable: true, onDelete: 'SET NULL' });
    t.string('error', 300).nullable();
    dt(t, 'sent_at').nullable();
    dt(t, 'clicked_at').nullable();
    t.index(['prospect_id', 'step']);
    t.index(['workspace_id', 'status']);
  });
}

export async function down(knex) {
  await knex.schema.dropTableIfExists('growth_messages');
  await knex.schema.dropTableIfExists('growth_prospects');
  await knex.schema.dropTableIfExists('growth_agents');
}
