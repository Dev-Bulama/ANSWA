import { createTable, fk, publicId, dt, workspaceFk } from '../schema.js';

export async function up(knex) {
  await knex.schema.alterTable('channels', (t) => {
    t.string('address', 64).nullable(); // E.164 number, @botname, page name
    t.string('webhook_secret', 64).nullable(); // per-channel secret in webhook URLs / headers
    t.string('last_error', 500).nullable();
    t.index(['provider', 'external_id']);
  });
  await knex.schema.alterTable('conversations', (t) => {
    dt(t, 'window_expires_at').nullable(); // WhatsApp 24-hour customer service window
  });
  await knex.schema.alterTable('contact_channels', (t) => {
    dt(t, 'opted_out_at').nullable();
    t.string('display_name', 160).nullable();
  });
  await knex.schema.alterTable('messages', (t) => {
    t.index(['external_id']);
  });

  // Every inbound webhook event once (idempotency by provider message id).
  await createTable(knex, 'inbound_events', (t) => {
    t.string('provider', 32).notNullable();
    t.string('external_id', 191).notNullable();
    t.bigInteger('channel_id').unsigned().nullable().index();
    t.string('kind', 24).notNullable(); // message | status | other
    t.json('payload').notNullable();
    dt(t, 'processed_at').nullable();
    t.string('error', 500).nullable();
    t.unique(['provider', 'external_id']);
  });

  await createTable(knex, 'wa_templates', (t) => {
    publicId(t);
    workspaceFk(t);
    fk(t, 'channel_id', 'channels');
    t.string('name', 512).notNullable();
    t.string('language', 16).notNullable();
    t.enum('category', ['MARKETING', 'UTILITY', 'AUTHENTICATION']).notNullable();
    t.enum('status', ['draft', 'pending', 'approved', 'rejected', 'paused', 'disabled'])
      .notNullable()
      .defaultTo('draft');
    t.json('components').notNullable();
    t.json('examples').nullable();
    t.string('external_id', 64).nullable();
    t.string('rejection_reason', 500).nullable();
    dt(t, 'submitted_at').nullable();
    t.unique(['channel_id', 'name', 'language']);
  });

  // US A2P 10DLC brand/campaign registration and toll-free verification.
  await createTable(knex, 'sms_registrations', (t) => {
    publicId(t);
    workspaceFk(t);
    fk(t, 'channel_id', 'channels', { nullable: true, onDelete: 'SET NULL' });
    t.enum('kind', ['a2p_10dlc', 'toll_free']).notNullable();
    t.enum('status', ['draft', 'submitted', 'in_review', 'approved', 'rejected', 'failed'])
      .notNullable()
      .defaultTo('draft');
    t.json('data').notNullable();
    t.json('external_ids').nullable();
    t.string('status_detail', 1000).nullable();
    dt(t, 'submitted_at').nullable();
    dt(t, 'decided_at').nullable();
  });
}

export async function down(knex) {
  await knex.schema.dropTableIfExists('sms_registrations');
  await knex.schema.dropTableIfExists('wa_templates');
  await knex.schema.dropTableIfExists('inbound_events');
  await knex.schema.alterTable('messages', (t) => t.dropIndex(['external_id']));
  await knex.schema.alterTable('contact_channels', (t) =>
    t.dropColumns('opted_out_at', 'display_name'),
  );
  await knex.schema.alterTable('conversations', (t) => t.dropColumns('window_expires_at'));
  await knex.schema.alterTable('channels', (t) => {
    t.dropIndex(['provider', 'external_id']);
    t.dropColumns('address', 'webhook_secret', 'last_error');
  });
}
