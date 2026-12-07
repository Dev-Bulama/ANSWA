/**
 * Phase 9B: Professional Business Email. Sending domains (one per business domain, option A/B/C),
 * their DNS records with live status, addresses (shared, personal, aliases), threads + messages (the
 * webmail; shared threads are mirrored into the unified inbox as "Email" conversations), attachments,
 * suppression list, block/allow rules, connected IMAP mailboxes (feature-flagged) and feature waitlists.
 */
import { createTable, fk, publicId, dt, workspaceFk } from '../schema.js';

export async function up(knex) {
  await createTable(knex, 'email_domains', (t) => {
    publicId(t);
    workspaceFk(t);
    // A domain can only be connected to one business (its MX records can only point one way).
    t.string('domain', 253).notNullable().unique();
    t.enum('option', ['inbox', 'forward', 'mailbox']).notNullable().defaultTo('inbox');
    t.string('mailbox_provider', 24).nullable(); // option C: zoho | google | microsoft | titan | hostinger
    t.json('mailbox_values').nullable(); // codes pasted from the mailbox provider (verification, DKIM…)
    t.enum('status', ['setup', 'verifying', 'active', 'paused']).notNullable().defaultTo('setup');
    t.tinyint('setup_step').unsigned().notNullable().defaultTo(1);
    fk(t, 'site_id', 'toolkit_sites', { nullable: true, onDelete: 'SET NULL' });
    dt(t, 'ownership_verified_at').nullable();
    t.enum('dns_mode', ['manual', 'cloudflare', 'domain_connect'])
      .notNullable()
      .defaultTo('manual');
    t.specificType('cloudflare_token_enc', 'VARBINARY(1024)').nullable();
    t.string('cloudflare_zone_id', 64).nullable();
    t.string('cloudflare_account_id', 64).nullable();
    t.string('sending_provider', 24).nullable();
    t.string('sending_provider_id', 191).nullable();
    dt(t, 'sending_verified_at').nullable();
    // What the providers asked for (rebuilt into email_dns_records when SPF/MX change).
    t.json('provider_records').nullable();
    t.string('inbound_provider', 24).nullable();
    t.string('inbound_route_id', 191).nullable();
    t.string('inbound_secret', 64).notNullable();
    t.enum('forward_mode', ['cloudflare', 'builtin']).nullable();
    t.boolean('catch_all').notNullable().defaultTo(false);
    t.boolean('mx_confirmed').notNullable().defaultTo(false);
    t.string('dmarc_policy', 16).notNullable().defaultTo('none');
    dt(t, 'dns_ok_at').nullable();
    dt(t, 'last_checked_at').nullable();
    dt(t, 'next_check_at').nullable();
    dt(t, 'test_sent_at').nullable();
    dt(t, 'test_received_at').nullable();
    // Deliverability (D-096): warm-up starts when sending is verified; abuse signals pause sending.
    dt(t, 'warmup_started_at').nullable();
    dt(t, 'sending_paused_at').nullable();
    t.string('pause_reason', 300).nullable();
    t.enum('review_status', ['none', 'pending', 'cleared', 'suspended'])
      .notNullable()
      .defaultTo('none');
    t.string('review_note', 500).nullable();
    t.string('smtp_username', 191).nullable();
    t.specificType('smtp_password_enc', 'VARBINARY(1024)').nullable();
    fk(t, 'channel_id', 'channels', { nullable: true, onDelete: 'SET NULL' });
    // Seeded demo domains answer DNS from this table instead of the internet (like D-091).
    t.boolean('simulated').notNullable().defaultTo(false);
    t.json('sim_dns').nullable();
    t.index(['next_check_at']);
    t.index(['review_status']);
  });

  await createTable(knex, 'email_dns_records', (t) => {
    workspaceFk(t);
    fk(t, 'domain_id', 'email_domains');
    t.string('purpose', 24).notNullable(); // ownership | mx | spf | dkim | dmarc | return_path | provider | autodiscover
    t.string('type', 8).notNullable(); // TXT | MX | CNAME
    t.string('host', 253).notNullable(); // relative: '@', '_dmarc', 'resend._domainkey'
    t.text('value').notNullable();
    t.integer('priority').nullable();
    t.boolean('required').notNullable().defaultTo(true);
    t.enum('status', ['missing', 'wrong', 'propagating', 'ok']).notNullable().defaultTo('missing');
    t.json('found').nullable();
    t.string('note', 500).nullable();
    t.boolean('auto_added').notNullable().defaultTo(false);
    dt(t, 'checked_at').nullable();
    dt(t, 'ok_at').nullable();
    t.smallint('sort').notNullable().defaultTo(0);
  });

  await createTable(knex, 'email_addresses', (t) => {
    publicId(t);
    workspaceFk(t);
    fk(t, 'domain_id', 'email_domains');
    t.string('local_part', 64).notNullable();
    t.string('display_name', 120).nullable();
    t.enum('kind', ['shared', 'personal', 'alias']).notNullable().defaultTo('shared');
    fk(t, 'user_id', 'users', { nullable: true, onDelete: 'SET NULL' });
    t.bigInteger('alias_of_id').unsigned().nullable();
    t.text('signature_html').nullable();
    t.json('auto_reply').nullable();
    t.string('forward_copy_to', 191).nullable();
    t.string('forward_to', 191).nullable(); // option B: forward everything here
    t.enum('ai_mode', ['off', 'approve', 'auto']).notNullable().defaultTo('off');
    t.boolean('is_default').notNullable().defaultTo(false); // catch-all lands here
    dt(t, 'deleted_at').nullable();
    t.unique(['domain_id', 'local_part']);
  });

  await createTable(knex, 'email_threads', (t) => {
    publicId(t);
    workspaceFk(t);
    fk(t, 'domain_id', 'email_domains');
    fk(t, 'address_id', 'email_addresses', { nullable: true, onDelete: 'SET NULL' });
    fk(t, 'conversation_id', 'conversations', { nullable: true, onDelete: 'SET NULL' });
    fk(t, 'contact_id', 'contacts', { nullable: true, onDelete: 'SET NULL' });
    t.enum('folder', ['inbox', 'archive', 'spam', 'trash']).notNullable().defaultTo('inbox');
    t.string('subject', 255).notNullable().defaultTo('');
    t.string('snippet', 300).nullable();
    t.string('counterpart', 191).nullable();
    t.string('counterpart_name', 160).nullable();
    t.boolean('starred').notNullable().defaultTo(false);
    t.integer('unread').unsigned().notNullable().defaultTo(0);
    t.json('labels').nullable();
    t.boolean('has_attachments').notNullable().defaultTo(false);
    t.integer('message_count').unsigned().notNullable().defaultTo(0);
    t.boolean('needs_approval').notNullable().defaultTo(false);
    t.string('spam_reason', 300).nullable();
    dt(t, 'last_message_at').nullable();
    dt(t, 'last_inbound_at').nullable();
    dt(t, 'auto_replied_at').nullable();
    t.index(['workspace_id', 'folder', 'last_message_at']);
    t.index(['workspace_id', 'counterpart']);
  });

  await createTable(knex, 'email_messages', (t) => {
    publicId(t);
    workspaceFk(t);
    fk(t, 'thread_id', 'email_threads');
    fk(t, 'message_id', 'messages', { nullable: true, onDelete: 'SET NULL' });
    t.enum('direction', ['in', 'out']).notNullable();
    t.enum('status', [
      'draft',
      'pending_approval',
      'scheduled',
      'queued',
      'sent',
      'delivered',
      'bounced',
      'complained',
      'failed',
      'received',
    ]).notNullable();
    t.string('message_id_header', 255).nullable();
    t.string('in_reply_to', 255).nullable();
    t.text('references').nullable();
    t.string('from_addr', 191).notNullable();
    t.string('from_name', 160).nullable();
    t.string('reply_to', 191).nullable();
    t.json('to').notNullable();
    t.json('cc').nullable();
    t.json('bcc').nullable();
    t.string('subject', 255).notNullable().defaultTo('');
    t.text('html', 'mediumtext').nullable();
    t.text('text', 'mediumtext').nullable();
    t.boolean('remote_images').notNullable().defaultTo(false);
    t.float('spam_score').nullable();
    t.json('auth').nullable();
    t.string('warning', 300).nullable();
    t.boolean('ai_generated').notNullable().defaultTo(false);
    fk(t, 'created_by', 'users', { nullable: true, onDelete: 'SET NULL' });
    t.string('provider_id', 191).nullable();
    t.string('error', 500).nullable();
    t.integer('size').unsigned().notNullable().defaultTo(0);
    dt(t, 'scheduled_at').nullable();
    dt(t, 'sent_at').nullable();
    dt(t, 'received_at').nullable();
    t.index(['workspace_id', 'message_id_header']);
    t.index(['provider_id']);
    t.index(['workspace_id', 'direction', 'status', 'sent_at']);
    t.index(['status', 'scheduled_at']);
  });
  await knex.raw(
    'ALTER TABLE email_messages ADD FULLTEXT INDEX email_messages_fulltext (subject, text)',
  );

  await createTable(knex, 'email_attachments', (t) => {
    workspaceFk(t);
    fk(t, 'email_message_id', 'email_messages');
    fk(t, 'file_id', 'files', { nullable: true, onDelete: 'SET NULL' });
    t.string('filename', 255).notNullable();
    t.string('mime', 127).notNullable();
    t.bigInteger('size').unsigned().notNullable().defaultTo(0);
    t.string('content_id', 191).nullable();
    t.boolean('inline').notNullable().defaultTo(false);
    t.string('blocked', 120).nullable(); // why it wasn't stored (dangerous type, over quota)
  });

  await createTable(knex, 'email_suppressions', (t) => {
    workspaceFk(t);
    t.string('address', 191).notNullable();
    t.enum('reason', ['bounce', 'complaint', 'manual']).notNullable();
    t.string('detail', 300).nullable();
    t.unique(['workspace_id', 'address']);
  });

  await createTable(knex, 'email_sender_rules', (t) => {
    workspaceFk(t);
    t.enum('kind', ['block', 'allow']).notNullable();
    t.string('pattern', 191).notNullable(); // name@example.com or @example.com
    t.unique(['workspace_id', 'pattern']);
  });

  await createTable(knex, 'email_mailbox_connections', (t) => {
    publicId(t);
    workspaceFk(t);
    t.string('email', 191).notNullable();
    t.string('imap_host', 191).notNullable();
    t.integer('imap_port').notNullable().defaultTo(993);
    t.string('smtp_host', 191).notNullable();
    t.integer('smtp_port').notNullable().defaultTo(465);
    t.string('username', 191).notNullable();
    t.specificType('password_enc', 'VARBINARY(1024)').notNullable();
    t.enum('status', ['active', 'error', 'paused']).notNullable().defaultTo('active');
    t.bigInteger('last_uid').unsigned().notNullable().defaultTo(0);
    dt(t, 'last_polled_at').nullable();
    t.string('last_error', 500).nullable();
    t.unique(['workspace_id', 'email']);
  });

  await createTable(knex, 'feature_waitlist', (t) => {
    workspaceFk(t);
    fk(t, 'user_id', 'users', { nullable: true, onDelete: 'SET NULL' });
    t.string('feature', 64).notNullable();
    t.string('note', 500).nullable();
    t.unique(['workspace_id', 'feature']);
  });
}

export async function down(knex) {
  for (const t of [
    'feature_waitlist',
    'email_mailbox_connections',
    'email_sender_rules',
    'email_suppressions',
    'email_attachments',
    'email_messages',
    'email_threads',
    'email_addresses',
    'email_dns_records',
    'email_domains',
  ])
    await knex.schema.dropTableIfExists(t);
}
