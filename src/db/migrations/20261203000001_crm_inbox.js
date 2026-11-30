import { createTable, fk, publicId, dt, workspaceFk } from '../schema.js';

export async function up(knex) {
  // ---- inbox ----
  await knex.schema.alterTable('conversations', (t) => {
    t.string('subject', 255).nullable();
    dt(t, 'agent_last_read_at').nullable();
    dt(t, 'contact_last_read_at').nullable();
    dt(t, 'first_response_at').nullable();
    t.string('priority', 16).notNullable().defaultTo('normal');
    t.index(['workspace_id', 'assigned_user_id', 'status']);
    t.index(['workspace_id', 'contact_id']);
  });
  await knex.schema.alterTable('messages', (t) => {
    t.json('mentions').nullable();
    t.string('error', 500).nullable();
  });
  await knex.raw('ALTER TABLE messages ADD FULLTEXT INDEX messages_body_fulltext (body)');

  await createTable(knex, 'canned_responses', (t) => {
    publicId(t);
    workspaceFk(t);
    t.string('shortcut', 40).notNullable();
    t.string('title', 120).notNullable();
    t.text('body').notNullable();
    t.integer('uses').unsigned().notNullable().defaultTo(0);
    fk(t, 'created_by', 'users', { nullable: true, onDelete: 'SET NULL' });
    t.unique(['workspace_id', 'shortcut']);
  });

  // ---- CRM ----
  await knex.schema.alterTable('contacts', (t) => {
    t.string('company', 160).nullable();
    t.string('avatar_url', 500).nullable();
    t.string('owner_note', 1000).nullable();
    fk(t, 'owner_user_id', 'users', { nullable: true, onDelete: 'SET NULL' });
    t.json('score_reasons').nullable();
    dt(t, 'last_contacted_at').nullable();
    t.bigInteger('merged_into_id').unsigned().nullable();
    t.index(['workspace_id', 'lifecycle']);
    t.index(['workspace_id', 'lead_score']);
  });
  await knex.raw(
    'ALTER TABLE contacts ADD FULLTEXT INDEX contacts_search_fulltext (name, email, phone_e164, company)',
  );

  await createTable(knex, 'tags', (t) => {
    publicId(t);
    workspaceFk(t);
    t.string('name', 48).notNullable();
    t.string('color', 16).notNullable().defaultTo('gray');
    t.unique(['workspace_id', 'name']);
  });
  await createTable(
    knex,
    'contact_tags',
    (t) => {
      workspaceFk(t);
      fk(t, 'contact_id', 'contacts');
      fk(t, 'tag_id', 'tags');
      t.primary(['contact_id', 'tag_id']);
    },
    { id: false },
  );
  await createTable(
    knex,
    'conversation_tags',
    (t) => {
      workspaceFk(t);
      fk(t, 'conversation_id', 'conversations');
      fk(t, 'tag_id', 'tags');
      t.primary(['conversation_id', 'tag_id']);
    },
    { id: false },
  );

  await createTable(knex, 'contact_fields', (t) => {
    publicId(t);
    workspaceFk(t);
    t.string('key', 48).notNullable();
    t.string('label', 80).notNullable();
    t.enum('type', ['text', 'number', 'date', 'select', 'boolean', 'url']).notNullable();
    t.json('options').nullable();
    t.integer('sort').notNullable().defaultTo(0);
    t.unique(['workspace_id', 'key']);
  });

  await createTable(knex, 'segments', (t) => {
    publicId(t);
    workspaceFk(t);
    t.string('name', 80).notNullable();
    t.json('filters').notNullable();
    fk(t, 'created_by', 'users', { nullable: true, onDelete: 'SET NULL' });
  });

  await createTable(knex, 'consents', (t) => {
    workspaceFk(t);
    fk(t, 'contact_id', 'contacts');
    t.enum('channel', ['email', 'sms', 'whatsapp', 'voice', 'all']).notNullable();
    t.enum('purpose', ['marketing', 'transactional']).notNullable().defaultTo('marketing');
    t.enum('status', ['granted', 'revoked']).notNullable();
    t.string('source', 64).notNullable();
    t.string('wording', 1000).nullable();
    t.string('ip', 64).nullable();
    fk(t, 'recorded_by', 'users', { nullable: true, onDelete: 'SET NULL' });
    t.index(['contact_id', 'channel', 'purpose']);
  });

  await createTable(knex, 'pipelines', (t) => {
    publicId(t);
    workspaceFk(t);
    t.string('name', 80).notNullable();
    t.boolean('is_default').notNullable().defaultTo(false);
    t.integer('sort').notNullable().defaultTo(0);
  });
  await createTable(knex, 'pipeline_stages', (t) => {
    publicId(t);
    workspaceFk(t);
    fk(t, 'pipeline_id', 'pipelines');
    t.string('name', 60).notNullable();
    t.string('color', 16).notNullable().defaultTo('gray');
    t.integer('sort').notNullable().defaultTo(0);
    t.integer('probability').notNullable().defaultTo(0);
    t.enum('kind', ['open', 'won', 'lost']).notNullable().defaultTo('open');
  });
  await createTable(knex, 'deals', (t) => {
    publicId(t);
    workspaceFk(t);
    fk(t, 'pipeline_id', 'pipelines');
    fk(t, 'stage_id', 'pipeline_stages');
    fk(t, 'contact_id', 'contacts', { nullable: true, onDelete: 'SET NULL' });
    fk(t, 'conversation_id', 'conversations', { nullable: true, onDelete: 'SET NULL' });
    fk(t, 'owner_user_id', 'users', { nullable: true, onDelete: 'SET NULL' });
    t.string('title', 160).notNullable();
    t.bigInteger('value_minor').notNullable().defaultTo(0);
    t.specificType('currency', 'CHAR(3)').notNullable();
    t.double('position').notNullable().defaultTo(0);
    dt(t, 'expected_close_at').nullable();
    dt(t, 'closed_at').nullable();
    t.string('lost_reason', 255).nullable();
    dt(t, 'deleted_at').nullable();
    t.index(['workspace_id', 'stage_id', 'position']);
  });

  await createTable(knex, 'tasks', (t) => {
    publicId(t);
    workspaceFk(t);
    t.string('title', 200).notNullable();
    t.text('notes').nullable();
    dt(t, 'due_at').nullable();
    dt(t, 'remind_at').nullable();
    dt(t, 'reminded_at').nullable();
    dt(t, 'completed_at').nullable();
    fk(t, 'assignee_id', 'users', { nullable: true, onDelete: 'SET NULL' });
    fk(t, 'contact_id', 'contacts', { nullable: true, onDelete: 'CASCADE' });
    fk(t, 'deal_id', 'deals', { nullable: true, onDelete: 'CASCADE' });
    fk(t, 'conversation_id', 'conversations', { nullable: true, onDelete: 'SET NULL' });
    fk(t, 'created_by', 'users', { nullable: true, onDelete: 'SET NULL' });
    t.index(['workspace_id', 'completed_at', 'due_at']);
    t.index(['remind_at', 'reminded_at']);
  });

  // Timeline: everything that happened to a contact (and notes written about them).
  await createTable(knex, 'activities', (t) => {
    workspaceFk(t);
    fk(t, 'contact_id', 'contacts', { nullable: true, onDelete: 'CASCADE' });
    fk(t, 'deal_id', 'deals', { nullable: true, onDelete: 'CASCADE' });
    fk(t, 'user_id', 'users', { nullable: true, onDelete: 'SET NULL' });
    t.string('type', 48).notNullable();
    t.string('summary', 500).notNullable();
    t.json('data').nullable();
    t.index(['contact_id', 'created_at']);
    t.index(['deal_id', 'created_at']);
  });

  // ---- integrations ----
  await createTable(knex, 'webhooks', (t) => {
    publicId(t);
    workspaceFk(t);
    t.string('url', 1000).notNullable();
    t.string('description', 160).nullable();
    t.json('events').notNullable();
    t.specificType('secret_enc', 'VARBINARY(512)').notNullable();
    t.boolean('enabled').notNullable().defaultTo(true);
    t.integer('failure_count').unsigned().notNullable().defaultTo(0);
    dt(t, 'disabled_at').nullable();
    dt(t, 'last_delivery_at').nullable();
  });
  await createTable(knex, 'webhook_deliveries', (t) => {
    publicId(t);
    workspaceFk(t);
    fk(t, 'webhook_id', 'webhooks');
    t.string('event', 64).notNullable();
    t.json('payload').notNullable();
    t.enum('status', ['pending', 'succeeded', 'failed']).notNullable().defaultTo('pending');
    t.integer('attempts').unsigned().notNullable().defaultTo(0);
    t.integer('response_status').nullable();
    t.string('response_body', 1000).nullable();
    t.integer('duration_ms').nullable();
    dt(t, 'next_attempt_at').nullable();
    t.index(['webhook_id', 'created_at']);
  });
  await createTable(knex, 'integrations', (t) => {
    workspaceFk(t);
    t.string('provider', 32).notNullable();
    t.enum('status', ['connected', 'error', 'disconnected']).notNullable().defaultTo('connected');
    t.json('config').nullable();
    t.specificType('credentials_enc', 'VARBINARY(8192)').nullable();
    t.string('last_error', 500).nullable();
    dt(t, 'last_synced_at').nullable();
    t.unique(['workspace_id', 'provider']);
  });

  // ---- notifications ----
  await createTable(knex, 'push_subscriptions', (t) => {
    fk(t, 'user_id', 'users');
    t.string('endpoint', 1000).notNullable();
    t.specificType('endpoint_hash', 'CHAR(64)').notNullable().unique();
    t.string('p256dh', 255).notNullable();
    t.string('auth', 255).notNullable();
    t.string('user_agent', 255).nullable();
    dt(t, 'last_used_at').nullable();
  });
}

export async function down(knex) {
  for (const t of [
    'push_subscriptions',
    'integrations',
    'webhook_deliveries',
    'webhooks',
    'activities',
    'tasks',
    'deals',
    'pipeline_stages',
    'pipelines',
    'consents',
    'segments',
    'contact_fields',
    'conversation_tags',
    'contact_tags',
    'tags',
    'canned_responses',
  ])
    await knex.schema.dropTableIfExists(t);
  await knex.raw('ALTER TABLE contacts DROP INDEX contacts_search_fulltext');
  await knex.schema.alterTable('contacts', (t) => {
    t.dropForeign('owner_user_id');
    t.dropIndex(['workspace_id', 'lifecycle']);
    t.dropIndex(['workspace_id', 'lead_score']);
    t.dropColumns(
      'company',
      'avatar_url',
      'owner_note',
      'owner_user_id',
      'score_reasons',
      'last_contacted_at',
      'merged_into_id',
    );
  });
  await knex.raw('ALTER TABLE messages DROP INDEX messages_body_fulltext');
  await knex.schema.alterTable('messages', (t) => t.dropColumns('mentions', 'error'));
  await knex.schema.alterTable('conversations', (t) => {
    t.dropIndex(['workspace_id', 'assigned_user_id', 'status']);
    t.dropIndex(['workspace_id', 'contact_id']);
    t.dropColumns(
      'subject',
      'agent_last_read_at',
      'contact_last_read_at',
      'first_response_at',
      'priority',
    );
  });
}
