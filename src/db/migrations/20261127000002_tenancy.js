import { createTable, fk, publicId, dt, workspaceFk } from '../schema.js';

export async function up(knex) {
  await createTable(knex, 'plans', (t) => {
    t.string('code', 32).notNullable().unique();
    t.string('name', 64).notNullable();
    t.string('tagline', 255).nullable();
    // { NGN: { monthly, yearly }, USD: { monthly, yearly } } in minor units
    t.json('prices').notNullable();
    // { bots, seats, ai_messages, kb_pages, kb_files, channels, phone_numbers, voice_minutes, image_credits, monitors, scan_interval_min }
    t.json('limits').notNullable();
    t.json('highlights').nullable();
    t.integer('trial_days').unsigned().notNullable().defaultTo(0);
    t.boolean('is_public').notNullable().defaultTo(true);
    t.boolean('is_agency').notNullable().defaultTo(false);
    t.integer('sort').notNullable().defaultTo(0);
  });

  await createTable(knex, 'plan_features', (t) => {
    fk(t, 'plan_id', 'plans');
    t.string('feature_key', 64).notNullable();
    t.boolean('enabled').notNullable().defaultTo(true);
    t.unique(['plan_id', 'feature_key']);
  });

  await createTable(knex, 'agencies', (t) => {
    publicId(t);
    t.string('name', 120).notNullable();
    fk(t, 'owner_user_id', 'users', { onDelete: 'RESTRICT' });
    t.json('branding').nullable();
    t.string('custom_domain', 191).nullable().unique();
    dt(t, 'deleted_at').nullable();
  });

  await createTable(knex, 'workspaces', (t) => {
    publicId(t);
    t.string('name', 120).notNullable();
    t.string('slug', 80).notNullable().unique();
    t.string('industry', 64).nullable();
    t.specificType('country', 'CHAR(2)').notNullable().defaultTo('NG');
    t.specificType('currency', 'CHAR(3)').notNullable().defaultTo('NGN');
    t.string('timezone', 64).notNullable().defaultTo('Africa/Lagos');
    t.string('locale', 16).notNullable().defaultTo('en-NG');
    fk(t, 'agency_id', 'agencies', { nullable: true, onDelete: 'SET NULL' });
    fk(t, 'plan_id', 'plans', { onDelete: 'RESTRICT' });
    t.enum('status', ['active', 'suspended', 'deleted']).notNullable().defaultTo('active').index();
    dt(t, 'trial_ends_at').nullable();
    t.string('website_url', 500).nullable();
    t.json('settings').nullable();
    t.json('onboarding').nullable();
    fk(t, 'created_by', 'users', { nullable: true, onDelete: 'SET NULL' });
    dt(t, 'deleted_at').nullable().index();
  });

  await createTable(knex, 'workspace_members', (t) => {
    workspaceFk(t);
    fk(t, 'user_id', 'users');
    t.enum('role', ['owner', 'admin', 'agent', 'viewer']).notNullable();
    t.boolean('via_agency').notNullable().defaultTo(false);
    t.unique(['workspace_id', 'user_id']);
  });

  await createTable(knex, 'invitations', (t) => {
    publicId(t);
    workspaceFk(t);
    t.string('email', 191).notNullable();
    t.enum('role', ['admin', 'agent', 'viewer']).notNullable();
    t.specificType('token_hash', 'CHAR(64)').notNullable().unique();
    fk(t, 'invited_by', 'users', { nullable: true, onDelete: 'SET NULL' });
    dt(t, 'expires_at').notNullable();
    dt(t, 'accepted_at').nullable();
    t.index(['workspace_id', 'email']);
  });

  // Per-workspace overrides of plan features / global-key rules etc.
  await createTable(knex, 'feature_overrides', (t) => {
    workspaceFk(t);
    t.string('feature_key', 64).notNullable();
    t.enum('mode', ['force_on', 'force_off']).notNullable();
    t.unique(['workspace_id', 'feature_key']);
  });
}

export async function down(knex) {
  for (const t of [
    'feature_overrides',
    'invitations',
    'workspace_members',
    'workspaces',
    'agencies',
    'plan_features',
    'plans',
  ]) {
    await knex.schema.dropTableIfExists(t);
  }
}
