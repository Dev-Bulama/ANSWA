import { createTable, fk, publicId, dt, workspaceFk } from '../schema.js';

export async function up(knex) {
  // Workspace BYOK provider keys (platform keys live in platform_settings secrets).
  await createTable(knex, 'ai_keys', (t) => {
    publicId(t);
    workspaceFk(t);
    t.enum('provider', ['openai', 'anthropic', 'voyage']).notNullable();
    t.specificType('key_enc', 'VARBINARY(1024)').notNullable();
    t.string('key_hint', 32).notNullable();
    t.enum('status', ['valid', 'invalid', 'unchecked']).notNullable().defaultTo('unchecked');
    t.string('last_error', 500).nullable();
    dt(t, 'validated_at').nullable();
    fk(t, 'created_by', 'users', { nullable: true, onDelete: 'SET NULL' });
    t.unique(['workspace_id', 'provider']);
  });

  await createTable(knex, 'bots', (t) => {
    publicId(t);
    workspaceFk(t);
    t.string('name', 120).notNullable();
    t.string('slug', 80).notNullable().unique();
    t.enum('status', ['active', 'paused']).notNullable().defaultTo('active');
    t.string('provider', 32).notNullable();
    t.string('model', 120).notNullable();
    t.string('fallback_provider', 32).nullable();
    t.string('fallback_model', 120).nullable();
    t.enum('embed_mode', ['auto', 'openai', 'voyage', 'fulltext']).notNullable().defaultTo('auto');
    t.string('language', 16).notNullable().defaultTo('auto');
    // { greeting, tone, instructions, businessSummary, handoffMessage, fallbackMessage }
    t.json('persona').nullable();
    // { stayOnTopic, piiRedaction, profanityFilter, handoffOnLowConfidence, confidenceThreshold, healthcare }
    t.json('guardrails').nullable();
    // Widget appearance and behaviour (Phase 3).
    t.json('widget').nullable();
    fk(t, 'created_by', 'users', { nullable: true, onDelete: 'SET NULL' });
    dt(t, 'deleted_at').nullable().index();
  });

  await createTable(knex, 'kb_sources', (t) => {
    publicId(t);
    workspaceFk(t);
    fk(t, 'bot_id', 'bots');
    t.enum('type', [
      'url',
      'sitemap',
      'crawl',
      'file',
      'text',
      'catalog',
      'youtube',
      'gdrive',
      'notion',
    ]).notNullable();
    t.string('title', 255).notNullable();
    t.string('uri', 1000).nullable();
    fk(t, 'file_id', 'files', { nullable: true, onDelete: 'SET NULL' });
    t.json('options').nullable();
    t.json('state').nullable(); // crawl cursor etc.
    t.enum('status', ['queued', 'processing', 'ready', 'failed']).notNullable().defaultTo('queued');
    t.string('error', 1000).nullable();
    t.integer('document_count').unsigned().notNullable().defaultTo(0);
    t.integer('chunk_count').unsigned().notNullable().defaultTo(0);
    t.enum('resync', ['none', 'daily', 'weekly']).notNullable().defaultTo('none');
    dt(t, 'last_synced_at').nullable();
    dt(t, 'next_sync_at').nullable().index();
    fk(t, 'created_by', 'users', { nullable: true, onDelete: 'SET NULL' });
    dt(t, 'deleted_at').nullable();
    t.index(['workspace_id', 'bot_id', 'status']);
  });

  await createTable(knex, 'kb_documents', (t) => {
    workspaceFk(t);
    fk(t, 'bot_id', 'bots');
    fk(t, 'source_id', 'kb_sources');
    t.string('url', 1000).nullable();
    t.string('title', 500).nullable();
    t.specificType('content_hash', 'CHAR(64)').notNullable();
    t.text('text', 'mediumtext').notNullable();
    t.integer('tokens').unsigned().notNullable().defaultTo(0);
    t.string('run_id', 26).nullable(); // last sync run that saw this document (stale ones are removed)
    t.index(['source_id', 'content_hash']);
  });
  await knex.raw('CREATE INDEX kb_documents_source_url ON kb_documents (source_id, url(255))');

  await createTable(knex, 'kb_chunks', (t) => {
    workspaceFk(t);
    fk(t, 'bot_id', 'bots');
    fk(t, 'source_id', 'kb_sources');
    fk(t, 'document_id', 'kb_documents');
    t.integer('ordinal').unsigned().notNullable();
    t.string('heading', 500).nullable();
    t.text('content').notNullable();
    t.integer('tokens').unsigned().notNullable().defaultTo(0);
    t.binary('embedding').nullable(); // BLOB of Float32
    t.smallint('dims').unsigned().nullable();
    t.string('embed_model', 120).nullable();
    t.index(['bot_id', 'embed_model']);
  });
  await knex.raw('ALTER TABLE kb_chunks ADD FULLTEXT INDEX kb_chunks_ft (content, heading)');

  await createTable(knex, 'kb_qa_pairs', (t) => {
    publicId(t);
    workspaceFk(t);
    fk(t, 'bot_id', 'bots');
    t.text('question').notNullable();
    t.text('answer').notNullable();
    t.enum('origin', ['manual', 'suggested', 'correction', 'unanswered'])
      .notNullable()
      .defaultTo('manual');
    t.enum('status', ['active', 'suggested', 'dismissed']).notNullable().defaultTo('active');
    t.tinyint('priority').notNullable().defaultTo(1);
    t.binary('embedding').nullable();
    t.smallint('dims').unsigned().nullable();
    t.string('embed_model', 120).nullable();
    fk(t, 'created_by', 'users', { nullable: true, onDelete: 'SET NULL' });
    t.index(['bot_id', 'status']);
  });
  await knex.raw('ALTER TABLE kb_qa_pairs ADD FULLTEXT INDEX kb_qa_ft (question, answer)');

  await createTable(knex, 'unanswered_questions', (t) => {
    publicId(t);
    workspaceFk(t);
    fk(t, 'bot_id', 'bots');
    t.string('question', 1000).notNullable();
    t.specificType('question_hash', 'CHAR(64)').notNullable();
    t.text('answer_given').nullable();
    t.float('confidence').nullable();
    t.integer('times_asked').unsigned().notNullable().defaultTo(1);
    t.enum('status', ['open', 'answered', 'ignored']).notNullable().defaultTo('open');
    t.string('channel', 32).notNullable().defaultTo('playground');
    dt(t, 'last_asked_at').notNullable();
    t.unique(['bot_id', 'question_hash']);
    t.index(['workspace_id', 'status']);
  });

  await createTable(knex, 'ai_feedback', (t) => {
    workspaceFk(t);
    fk(t, 'bot_id', 'bots');
    t.text('question').notNullable();
    t.text('answer').notNullable();
    t.enum('rating', ['up', 'down']).notNullable();
    t.text('correction').nullable();
    t.string('channel', 32).notNullable().defaultTo('playground');
    fk(t, 'created_by', 'users', { nullable: true, onDelete: 'SET NULL' });
  });

  // One row per AI call (metering).
  await createTable(knex, 'usage_events', (t) => {
    t.bigInteger('workspace_id').unsigned().notNullable();
    t.bigInteger('bot_id').unsigned().nullable();
    t.enum('kind', ['chat', 'embed', 'image', 'stt', 'tts', 'voice', 'moderation']).notNullable();
    t.string('provider', 32).notNullable();
    t.string('model', 120).notNullable();
    t.integer('input_tokens').unsigned().notNullable().defaultTo(0);
    t.integer('output_tokens').unsigned().notNullable().defaultTo(0);
    t.integer('units').unsigned().notNullable().defaultTo(0);
    t.bigInteger('cost_micros').unsigned().notNullable().defaultTo(0); // USD × 1e6
    t.enum('key_source', ['own', 'global', 'mock']).notNullable();
    t.boolean('failover').notNullable().defaultTo(false);
    t.integer('latency_ms').unsigned().nullable();
    t.index(['workspace_id', 'created_at']);
    t.index(['created_at']);
  });

  // Fast counters for quota checks: per workspace per period (YYYY-MM or YYYY-MM-DD) per metric.
  await knex.schema.createTable('usage_counters', (t) => {
    t.engine('InnoDB');
    t.bigInteger('workspace_id').unsigned().notNullable(); // 0 = platform-wide
    t.string('period', 10).notNullable();
    t.string('metric', 48).notNullable();
    t.bigInteger('value').notNullable().defaultTo(0);
    t.primary(['workspace_id', 'period', 'metric']);
  });
}

export async function down(knex) {
  for (const t of [
    'usage_counters',
    'usage_events',
    'ai_feedback',
    'unanswered_questions',
    'kb_qa_pairs',
    'kb_chunks',
    'kb_documents',
    'kb_sources',
    'bots',
    'ai_keys',
  ]) {
    await knex.schema.dropTableIfExists(t);
  }
}
