import { createTable, fk, publicId, dt, workspaceFk } from '../schema.js';

export async function up(knex) {
  await createTable(
    knex,
    'platform_settings',
    (t) => {
      t.string('key', 128).primary();
      t.json('value').nullable();
      // Secret values are stored encrypted (base64 of the AES-GCM blob) in value_enc.
      t.boolean('is_secret').notNullable().defaultTo(false);
      t.specificType('value_enc', 'VARBINARY(4096)').nullable();
      fk(t, 'updated_by', 'users', { nullable: true, onDelete: 'SET NULL' });
    },
    { id: false },
  );

  await createTable(knex, 'feature_flags', (t) => {
    t.string('key', 64).notNullable();
    t.enum('scope', ['global', 'plan']).notNullable().defaultTo('global');
    t.bigInteger('scope_id').unsigned().notNullable().defaultTo(0);
    t.boolean('enabled').notNullable().defaultTo(true);
    t.boolean('coming_soon').notNullable().defaultTo(false);
    t.string('label', 120).nullable();
    t.unique(['key', 'scope', 'scope_id']);
  });

  await createTable(knex, 'email_templates', (t) => {
    t.string('key', 64).notNullable().unique();
    t.string('name', 120).notNullable();
    t.string('subject', 255).notNullable();
    t.text('body_html', 'mediumtext').notNullable();
    t.text('body_text', 'mediumtext').nullable();
    t.json('variables').nullable();
    fk(t, 'updated_by', 'users', { nullable: true, onDelete: 'SET NULL' });
  });

  await createTable(knex, 'legal_pages', (t) => {
    t.string('slug', 64).notNullable().unique();
    t.string('title', 160).notNullable();
    t.text('body_html', 'mediumtext').notNullable();
    dt(t, 'effective_at').nullable();
  });

  await createTable(knex, 'contact_messages', (t) => {
    t.string('name', 120).notNullable();
    t.string('email', 191).notNullable();
    t.string('company', 160).nullable();
    t.text('message').notNullable();
    t.string('ip', 64).nullable();
    t.enum('status', ['new', 'read', 'archived']).notNullable().defaultTo('new');
  });

  await createTable(knex, 'files', (t) => {
    publicId(t);
    workspaceFk(t, { nullable: true });
    t.string('driver', 16).notNullable();
    t.string('storage_key', 500).notNullable();
    t.string('filename', 255).notNullable();
    t.string('mime', 127).notNullable();
    t.bigInteger('size').unsigned().notNullable();
    t.string('purpose', 64).nullable();
    fk(t, 'created_by', 'users', { nullable: true, onDelete: 'SET NULL' });
  });

  await createTable(knex, 'notifications', (t) => {
    publicId(t);
    workspaceFk(t, { nullable: true });
    fk(t, 'user_id', 'users');
    t.string('type', 64).notNullable();
    t.string('title', 255).notNullable();
    t.text('body').nullable();
    t.string('link', 500).nullable();
    t.json('data').nullable();
    dt(t, 'read_at').nullable();
    t.index(['user_id', 'read_at']);
  });

  await createTable(knex, 'notification_prefs', (t) => {
    fk(t, 'user_id', 'users');
    workspaceFk(t, { nullable: true });
    t.string('event', 64).notNullable();
    t.enum('channel', ['in_app', 'email', 'push', 'sms', 'whatsapp']).notNullable();
    t.boolean('enabled').notNullable().defaultTo(true);
    t.unique(['user_id', 'workspace_id', 'event', 'channel']);
  });

  await createTable(
    knex,
    'rate_limits',
    (t) => {
      t.string('bucket', 191).primary();
      t.integer('hits').unsigned().notNullable();
      t.bigInteger('reset_at').unsigned().notNullable().index();
    },
    { id: false, timestamps: false },
  );
}

export async function down(knex) {
  for (const t of [
    'rate_limits',
    'notification_prefs',
    'notifications',
    'files',
    'contact_messages',
    'legal_pages',
    'email_templates',
    'feature_flags',
    'platform_settings',
  ]) {
    await knex.schema.dropTableIfExists(t);
  }
}
