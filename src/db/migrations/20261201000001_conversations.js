import { createTable, fk, publicId, dt, workspaceFk } from '../schema.js';

const CHANNELS = ['web', 'whatsapp', 'sms', 'telegram', 'messenger', 'instagram', 'voice', 'email'];

export async function up(knex) {
  await createTable(knex, 'channels', (t) => {
    publicId(t);
    workspaceFk(t);
    t.enum('type', CHANNELS).notNullable();
    t.string('provider', 32).notNullable();
    t.string('name', 160).notNullable();
    fk(t, 'bot_id', 'bots', { nullable: true, onDelete: 'SET NULL' });
    t.specificType('credentials_enc', 'VARBINARY(4096)').nullable();
    t.json('config').nullable();
    t.string('external_id', 191).nullable();
    t.enum('status', ['active', 'pending', 'disconnected', 'error'])
      .notNullable()
      .defaultTo('active');
    dt(t, 'last_seen_at').nullable();
    t.unique(['workspace_id', 'type', 'external_id']);
  });

  await createTable(knex, 'contacts', (t) => {
    publicId(t);
    workspaceFk(t);
    t.string('name', 160).nullable();
    t.string('email', 191).nullable();
    t.string('phone_e164', 32).nullable();
    t.string('city', 120).nullable();
    t.specificType('country', 'CHAR(2)').nullable();
    t.json('custom_fields').nullable();
    t.integer('lead_score').notNullable().defaultTo(0);
    t.enum('lifecycle', ['visitor', 'lead', 'customer']).notNullable().defaultTo('visitor');
    t.boolean('do_not_contact').notNullable().defaultTo(false);
    t.string('source', 32).nullable();
    dt(t, 'last_seen_at').nullable();
    dt(t, 'deleted_at').nullable();
    t.index(['workspace_id', 'email']);
    t.index(['workspace_id', 'phone_e164']);
  });

  await createTable(knex, 'contact_channels', (t) => {
    workspaceFk(t);
    fk(t, 'contact_id', 'contacts');
    t.enum('type', CHANNELS).notNullable();
    t.string('address', 191).notNullable();
    t.unique(['workspace_id', 'type', 'address']);
  });

  await createTable(knex, 'conversations', (t) => {
    publicId(t);
    workspaceFk(t);
    fk(t, 'channel_id', 'channels');
    fk(t, 'contact_id', 'contacts');
    fk(t, 'bot_id', 'bots', { nullable: true, onDelete: 'SET NULL' });
    t.enum('status', ['open', 'pending', 'snoozed', 'closed']).notNullable().defaultTo('open');
    fk(t, 'assigned_user_id', 'users', { nullable: true, onDelete: 'SET NULL' });
    t.boolean('bot_paused').notNullable().defaultTo(false);
    t.string('handoff_reason', 32).nullable();
    t.integer('unread').unsigned().notNullable().defaultTo(0);
    t.tinyint('rating').nullable();
    t.string('rating_comment', 1000).nullable();
    t.json('meta').nullable();
    dt(t, 'last_message_at').nullable();
    dt(t, 'last_inbound_at').nullable();
    dt(t, 'snoozed_until').nullable();
    dt(t, 'closed_at').nullable();
    dt(t, 'deleted_at').nullable();
    t.index(['workspace_id', 'status', 'last_message_at']);
  });

  await createTable(knex, 'messages', (t) => {
    publicId(t);
    workspaceFk(t);
    fk(t, 'conversation_id', 'conversations');
    t.enum('direction', ['in', 'out']).notNullable();
    t.enum('sender', ['contact', 'bot', 'agent', 'system']).notNullable();
    fk(t, 'sender_user_id', 'users', { nullable: true, onDelete: 'SET NULL' });
    t.enum('type', ['text', 'image', 'file', 'audio', 'card', 'note', 'event'])
      .notNullable()
      .defaultTo('text');
    t.text('body', 'mediumtext').nullable();
    t.json('payload').nullable();
    t.string('external_id', 191).nullable();
    t.enum('status', ['queued', 'sent', 'delivered', 'read', 'failed'])
      .notNullable()
      .defaultTo('sent');
    t.float('ai_confidence').nullable();
    t.json('citations').nullable();
    t.index(['conversation_id', 'id']);
  });

  await createTable(knex, 'message_attachments', (t) => {
    workspaceFk(t);
    fk(t, 'message_id', 'messages');
    fk(t, 'file_id', 'files');
  });

  await createTable(knex, 'handoffs', (t) => {
    workspaceFk(t);
    fk(t, 'conversation_id', 'conversations');
    t.string('reason', 32).notNullable();
    dt(t, 'resolved_at').nullable();
    fk(t, 'resolved_by', 'users', { nullable: true, onDelete: 'SET NULL' });
  });

  // Install verification: hosts the widget has loaded on.
  await createTable(knex, 'widget_installs', (t) => {
    workspaceFk(t);
    fk(t, 'bot_id', 'bots');
    t.string('host', 191).notNullable();
    t.string('last_page_url', 1000).nullable();
    t.integer('hits').unsigned().notNullable().defaultTo(1);
    dt(t, 'first_seen_at').notNullable();
    dt(t, 'last_seen_at').notNullable();
    t.unique(['bot_id', 'host']);
  });

  // Anonymous "Try it on your website" sessions from the marketing homepage.
  await createTable(knex, 'trial_sessions', (t) => {
    publicId(t);
    t.string('url', 1000).notNullable();
    t.string('host', 191).notNullable();
    t.enum('status', ['queued', 'reading', 'ready', 'failed']).notNullable().defaultTo('queued');
    t.string('error', 500).nullable();
    t.string('title', 300).nullable();
    t.string('description', 1000).nullable();
    t.string('theme_color', 16).nullable();
    t.json('pages').nullable();
    t.json('learned').nullable();
    t.integer('messages_used').unsigned().notNullable().defaultTo(0);
    t.specificType('ip_hash', 'CHAR(64)').notNullable().index();
    dt(t, 'expires_at').notNullable().index();
    t.bigInteger('claimed_workspace_id').unsigned().nullable();
  });
}

export async function down(knex) {
  for (const t of [
    'trial_sessions',
    'widget_installs',
    'handoffs',
    'message_attachments',
    'messages',
    'conversations',
    'contact_channels',
    'contacts',
    'channels',
  ]) {
    await knex.schema.dropTableIfExists(t);
  }
}
