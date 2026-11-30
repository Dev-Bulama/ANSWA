import { createTable, fk, publicId, dt, workspaceFk } from '../schema.js';

const CHANNELS = ['sms', 'whatsapp', 'email'];

export async function up(knex) {
  // ---------------- broadcasts ----------------
  await createTable(knex, 'campaigns', (t) => {
    publicId(t);
    workspaceFk(t);
    t.string('name', 160).notNullable();
    t.enum('channel_type', CHANNELS).notNullable();
    fk(t, 'channel_id', 'channels', { nullable: true, onDelete: 'SET NULL' });
    t.enum('status', ['draft', 'scheduled', 'sending', 'paused', 'sent', 'cancelled'])
      .notNullable()
      .defaultTo('draft');
    t.json('audience').nullable(); // { segmentId?, filters? }
    t.integer('ab_split').notNullable().defaultTo(0); // % of recipients who get variant B (0 = no test)
    t.integer('throttle_per_minute').notNullable().defaultTo(60);
    t.boolean('respect_quiet_hours').notNullable().defaultTo(true);
    t.integer('attribution_days').notNullable().defaultTo(7);
    dt(t, 'scheduled_at').nullable();
    dt(t, 'started_at').nullable();
    dt(t, 'finished_at').nullable();
    t.json('estimate').nullable(); // cost preview at send time
    fk(t, 'created_by', 'users', { nullable: true, onDelete: 'SET NULL' });
    t.index(['workspace_id', 'status']);
  });
  await createTable(knex, 'campaign_variants', (t) => {
    workspaceFk(t);
    fk(t, 'campaign_id', 'campaigns');
    t.string('key', 1).notNullable(); // A | B
    t.string('subject', 200).nullable(); // email
    t.text('body').nullable(); // sms / email text with {{variables}}
    fk(t, 'template_id', 'wa_templates', { nullable: true, onDelete: 'SET NULL' });
    t.json('template_vars').nullable(); // ["{{first_name}}", "..."]
    t.unique(['campaign_id', 'key']);
  });
  await createTable(knex, 'campaign_links', (t) => {
    workspaceFk(t);
    fk(t, 'campaign_id', 'campaigns');
    t.integer('idx').notNullable();
    t.string('url', 2000).notNullable();
    t.unique(['campaign_id', 'idx']);
  });
  await createTable(knex, 'campaign_recipients', (t) => {
    workspaceFk(t);
    fk(t, 'campaign_id', 'campaigns');
    fk(t, 'contact_id', 'contacts');
    t.string('variant', 1).notNullable().defaultTo('A');
    t.string('address', 191).nullable();
    t.enum('status', ['queued', 'deferred', 'sent', 'delivered', 'read', 'failed', 'skipped'])
      .notNullable()
      .defaultTo('queued');
    t.string('skip_reason', 160).nullable();
    t.string('token', 32).notNullable().unique(); // click / unsubscribe links
    fk(t, 'message_id', 'messages', { nullable: true, onDelete: 'SET NULL' });
    dt(t, 'next_attempt_at').nullable();
    dt(t, 'sent_at').nullable();
    dt(t, 'delivered_at').nullable();
    dt(t, 'read_at').nullable();
    dt(t, 'clicked_at').nullable();
    dt(t, 'replied_at').nullable();
    dt(t, 'unsubscribed_at').nullable();
    t.integer('clicks').notNullable().defaultTo(0);
    t.string('error', 300).nullable();
    t.unique(['campaign_id', 'contact_id']);
    t.index(['campaign_id', 'status']);
    t.index(['contact_id', 'sent_at']);
  });

  // ---------------- drip sequences ----------------
  await createTable(knex, 'drip_sequences', (t) => {
    publicId(t);
    workspaceFk(t);
    t.string('name', 160).notNullable();
    t.enum('trigger', [
      'contact_created',
      'tag_added',
      'lead_received',
      'order_paid',
      'booking_completed',
    ]).notNullable();
    t.string('trigger_value', 64).nullable(); // tag public id
    t.enum('channel_type', CHANNELS).notNullable();
    fk(t, 'channel_id', 'channels', { nullable: true, onDelete: 'SET NULL' });
    t.boolean('stop_on_reply').notNullable().defaultTo(true);
    t.boolean('active').notNullable().defaultTo(false);
  });
  await createTable(knex, 'drip_steps', (t) => {
    workspaceFk(t);
    fk(t, 'sequence_id', 'drip_sequences');
    t.integer('position').notNullable();
    t.integer('delay_minutes').notNullable().defaultTo(0); // after the previous step (or enrolment)
    t.string('subject', 200).nullable();
    t.text('body').nullable();
    fk(t, 'template_id', 'wa_templates', { nullable: true, onDelete: 'SET NULL' });
    t.json('template_vars').nullable();
    t.unique(['sequence_id', 'position']);
  });
  await createTable(knex, 'drip_enrollments', (t) => {
    workspaceFk(t);
    fk(t, 'sequence_id', 'drip_sequences');
    fk(t, 'contact_id', 'contacts');
    t.integer('step').notNullable().defaultTo(0); // next step position
    t.enum('status', ['active', 'completed', 'stopped']).notNullable().defaultTo('active');
    t.string('stop_reason', 160).nullable();
    dt(t, 'next_run_at').nullable();
    dt(t, 'last_sent_at').nullable();
    t.unique(['sequence_id', 'contact_id']);
    t.index(['status', 'next_run_at']);
  });

  // ---------------- reviews ----------------
  await createTable(knex, 'review_requests', (t) => {
    publicId(t);
    workspaceFk(t);
    fk(t, 'contact_id', 'contacts', { nullable: true, onDelete: 'SET NULL' });
    fk(t, 'order_id', 'orders', { nullable: true, onDelete: 'SET NULL' });
    fk(t, 'booking_id', 'bookings', { nullable: true, onDelete: 'SET NULL' });
    t.string('channel', 16).nullable();
    t.string('token', 32).notNullable().unique();
    t.enum('status', ['scheduled', 'sent', 'opened', 'clicked', 'skipped', 'failed'])
      .notNullable()
      .defaultTo('scheduled');
    t.string('status_detail', 200).nullable();
    dt(t, 'send_at').nullable();
    dt(t, 'sent_at').nullable();
    dt(t, 'opened_at').nullable();
    dt(t, 'clicked_at').nullable();
    t.string('clicked_site', 20).nullable();
    t.index(['workspace_id', 'status']);
  });
  await createTable(knex, 'reviews', (t) => {
    publicId(t);
    workspaceFk(t);
    fk(t, 'request_id', 'review_requests', { nullable: true, onDelete: 'SET NULL' });
    fk(t, 'contact_id', 'contacts', { nullable: true, onDelete: 'SET NULL' });
    t.enum('source', ['google', 'facebook', 'trustpilot', 'private', 'other']).notNullable();
    t.string('author', 120).nullable();
    t.tinyint('rating').notNullable();
    t.text('body').nullable();
    t.string('url', 1000).nullable();
    dt(t, 'posted_at').notNullable();
    t.text('reply_draft').nullable();
    dt(t, 'replied_at').nullable();
    t.index(['workspace_id', 'posted_at']);
  });

  // ---------------- content studio ----------------
  await createTable(knex, 'content_items', (t) => {
    publicId(t);
    workspaceFk(t);
    t.enum('kind', ['image', 'copy']).notNullable();
    fk(t, 'parent_id', 'content_items', { nullable: true, onDelete: 'SET NULL' }); // variation / edit of
    t.text('prompt').notNullable();
    t.string('preset', 40).nullable(); // product_shot, social_post, flyer, ad, status…
    t.string('format', 10).nullable(); // 1:1, 4:5, 9:16, 16:9
    t.string('style', 40).nullable();
    t.string('language', 8).nullable();
    fk(t, 'file_id', 'files', { nullable: true, onDelete: 'SET NULL' });
    t.text('body').nullable(); // copy text
    t.json('overlay').nullable(); // { headline, sub, position }
    t.string('provider', 20).nullable();
    t.string('model', 80).nullable();
    t.integer('credits').notNullable().defaultTo(0);
    t.boolean('favourite').notNullable().defaultTo(false);
    fk(t, 'created_by', 'users', { nullable: true, onDelete: 'SET NULL' });
    t.index(['workspace_id', 'kind', 'created_at']);
  });
  await createTable(knex, 'content_safety_log', (t) => {
    workspaceFk(t);
    fk(t, 'user_id', 'users', { nullable: true, onDelete: 'SET NULL' });
    t.string('kind', 10).notNullable();
    t.text('prompt').notNullable();
    t.string('reason', 200).notNullable();
  });
  await createTable(knex, 'content_posts', (t) => {
    publicId(t);
    workspaceFk(t);
    t.date('date').notNullable();
    t.string('time', 5).nullable();
    t.enum('platform', [
      'instagram',
      'facebook',
      'whatsapp_status',
      'tiktok',
      'x',
      'linkedin',
    ]).notNullable();
    t.text('caption').nullable();
    t.string('hashtags', 500).nullable();
    fk(t, 'image_id', 'content_items', { nullable: true, onDelete: 'SET NULL' });
    t.enum('status', ['idea', 'draft', 'ready', 'published']).notNullable().defaultTo('draft');
    t.index(['workspace_id', 'date']);
  });
  await createTable(knex, 'bio_pages', (t) => {
    publicId(t);
    workspaceFk(t);
    t.string('slug', 80).notNullable().unique();
    t.string('title', 120).notNullable();
    t.string('bio', 300).nullable();
    fk(t, 'avatar_file_id', 'files', { nullable: true, onDelete: 'SET NULL' });
    t.json('theme').nullable(); // { color, background, buttonStyle }
    t.json('links').nullable(); // [{ id, label, url, kind }]
    t.json('actions').nullable(); // { whatsapp, booking, shop, call }
    t.boolean('published').notNullable().defaultTo(true);
    t.integer('views').notNullable().defaultTo(0);
    t.json('clicks').nullable(); // { linkId: count }
  });
}

export async function down(knex) {
  for (const t of [
    'bio_pages',
    'content_posts',
    'content_safety_log',
    'content_items',
    'reviews',
    'review_requests',
    'drip_enrollments',
    'drip_steps',
    'drip_sequences',
    'campaign_recipients',
    'campaign_links',
    'campaign_variants',
    'campaigns',
  ])
    await knex.schema.dropTableIfExists(t);
}
