/**
 * Phase 9: Website Toolkit. Sites (ownership verification), SEO audits + issues, uptime / keyword / SSL /
 * domain / widget monitors with raw checks (7 days), hourly rollups (90 days) and incidents, passive
 * security scans + findings, and public status pages.
 */
const ts = (t, name) => t.specificType(name, 'DATETIME(3)');

export async function up(knex) {
  await knex.schema.createTable('toolkit_sites', (t) => {
    t.bigIncrements('id');
    t.string('public_id', 26).notNullable().unique();
    t.bigInteger('workspace_id').unsigned().notNullable();
    t.foreign('workspace_id').references('id').inTable('workspaces').onDelete('CASCADE');
    t.string('domain', 253).notNullable();
    t.string('home_url', 500).notNullable();
    t.enu('verify_method', ['meta', 'dns', 'file']).nullable();
    t.string('verify_token', 64).notNullable();
    ts(t, 'verified_at').nullable();
    t.string('verify_error', 300).nullable();
    t.enu('seo_schedule', ['off', 'weekly', 'monthly']).notNullable().defaultTo('off');
    t.enu('security_schedule', ['off', 'weekly', 'monthly']).notNullable().defaultTo('off');
    ts(t, 'next_seo_at').nullable();
    ts(t, 'next_security_at').nullable();
    t.tinyint('seo_score').unsigned().nullable();
    t.tinyint('security_score').unsigned().nullable();
    // Demo sites: checked against a simulated website, never the real one (D-091).
    t.boolean('simulated').notNullable().defaultTo(false);
    ts(t, 'created_at').notNullable().defaultTo(knex.raw('CURRENT_TIMESTAMP(3)'));
    ts(t, 'updated_at').notNullable().defaultTo(knex.raw('CURRENT_TIMESTAMP(3)'));
    t.unique(['workspace_id', 'domain']);
    t.index(['next_seo_at']);
    t.index(['next_security_at']);
  });

  await knex.schema.createTable('seo_audits', (t) => {
    t.bigIncrements('id');
    t.string('public_id', 26).notNullable().unique();
    t.bigInteger('workspace_id').unsigned().notNullable();
    t.foreign('workspace_id').references('id').inTable('workspaces').onDelete('CASCADE');
    t.bigInteger('site_id').unsigned().notNullable();
    t.foreign('site_id').references('id').inTable('toolkit_sites').onDelete('CASCADE');
    t.enu('status', ['queued', 'running', 'done', 'failed']).notNullable().defaultTo('queued');
    t.enu('scope', ['basic', 'full']).notNullable().defaultTo('full');
    t.enu('trigger', ['manual', 'schedule']).notNullable().defaultTo('manual');
    t.integer('pages_scanned').unsigned().notNullable().defaultTo(0);
    t.tinyint('score').unsigned().nullable();
    t.json('scores').nullable();
    t.json('summary').nullable();
    t.json('vitals').nullable();
    t.string('error', 300).nullable();
    ts(t, 'started_at').nullable();
    ts(t, 'finished_at').nullable();
    ts(t, 'created_at').notNullable().defaultTo(knex.raw('CURRENT_TIMESTAMP(3)'));
    t.index(['site_id', 'created_at']);
  });

  await knex.schema.createTable('seo_issues', (t) => {
    t.bigIncrements('id');
    t.bigInteger('workspace_id').unsigned().notNullable();
    t.foreign('workspace_id').references('id').inTable('workspaces').onDelete('CASCADE');
    t.bigInteger('audit_id').unsigned().notNullable();
    t.foreign('audit_id').references('id').inTable('seo_audits').onDelete('CASCADE');
    t.string('category', 20).notNullable();
    t.enu('severity', ['high', 'medium', 'low']).notNullable();
    t.string('code', 40).notNullable();
    t.string('title', 200).notNullable();
    t.text('detail').nullable();
    t.text('fix').nullable();
    t.json('urls').nullable();
    t.integer('count').unsigned().notNullable().defaultTo(1);
    t.index(['audit_id']);
  });

  await knex.schema.createTable('monitors', (t) => {
    t.bigIncrements('id');
    t.string('public_id', 26).notNullable().unique();
    t.bigInteger('workspace_id').unsigned().notNullable();
    t.foreign('workspace_id').references('id').inTable('workspaces').onDelete('CASCADE');
    t.bigInteger('site_id').unsigned().notNullable();
    t.foreign('site_id').references('id').inTable('toolkit_sites').onDelete('CASCADE');
    t.string('name', 120).notNullable();
    t.enu('type', ['http', 'keyword', 'ssl', 'domain', 'widget']).notNullable();
    t.string('url', 500).notNullable();
    t.string('keyword', 200).nullable();
    t.enu('keyword_mode', ['present', 'absent']).notNullable().defaultTo('present');
    t.integer('interval_s').unsigned().notNullable().defaultTo(300);
    t.tinyint('retries').unsigned().notNullable().defaultTo(2);
    t.integer('timeout_ms').unsigned().notNullable().defaultTo(15000);
    t.integer('threshold_ms').unsigned().nullable();
    t.enu('state', ['pending', 'up', 'down', 'paused']).notNullable().defaultTo('pending');
    t.tinyint('fail_count').unsigned().notNullable().defaultTo(0);
    ts(t, 'last_checked_at').nullable();
    ts(t, 'next_check_at').nullable();
    t.smallint('last_status').unsigned().nullable();
    t.integer('last_ms').unsigned().nullable();
    t.string('last_error', 300).nullable();
    ts(t, 'expires_at').nullable();
    t.smallint('warned_days').nullable();
    t.json('alerts').nullable();
    ts(t, 'created_at').notNullable().defaultTo(knex.raw('CURRENT_TIMESTAMP(3)'));
    ts(t, 'updated_at').notNullable().defaultTo(knex.raw('CURRENT_TIMESTAMP(3)'));
    t.index(['state', 'next_check_at']);
  });

  await knex.schema.createTable('monitor_checks', (t) => {
    t.bigIncrements('id');
    t.bigInteger('workspace_id').unsigned().notNullable();
    t.foreign('workspace_id').references('id').inTable('workspaces').onDelete('CASCADE');
    t.bigInteger('monitor_id').unsigned().notNullable();
    t.foreign('monitor_id').references('id').inTable('monitors').onDelete('CASCADE');
    t.boolean('ok').notNullable();
    t.smallint('status_code').unsigned().nullable();
    t.integer('response_ms').unsigned().nullable();
    t.string('error', 300).nullable();
    ts(t, 'checked_at').notNullable();
    t.index(['monitor_id', 'checked_at']);
  });

  await knex.schema.createTable('monitor_rollups', (t) => {
    t.bigIncrements('id');
    t.bigInteger('workspace_id').unsigned().notNullable();
    t.foreign('workspace_id').references('id').inTable('workspaces').onDelete('CASCADE');
    t.bigInteger('monitor_id').unsigned().notNullable();
    t.foreign('monitor_id').references('id').inTable('monitors').onDelete('CASCADE');
    ts(t, 'hour').notNullable();
    t.integer('checks').unsigned().notNullable().defaultTo(0);
    t.integer('ok_checks').unsigned().notNullable().defaultTo(0);
    t.integer('total_ms').unsigned().notNullable().defaultTo(0);
    t.integer('max_ms').unsigned().notNullable().defaultTo(0);
    t.unique(['monitor_id', 'hour']);
  });

  await knex.schema.createTable('incidents', (t) => {
    t.bigIncrements('id');
    t.string('public_id', 26).notNullable().unique();
    t.bigInteger('workspace_id').unsigned().notNullable();
    t.foreign('workspace_id').references('id').inTable('workspaces').onDelete('CASCADE');
    t.bigInteger('monitor_id').unsigned().notNullable();
    t.foreign('monitor_id').references('id').inTable('monitors').onDelete('CASCADE');
    ts(t, 'started_at').notNullable();
    ts(t, 'resolved_at').nullable();
    t.string('cause', 300).nullable();
    t.json('alerts').nullable();
    ts(t, 'escalated_at').nullable();
    t.index(['monitor_id', 'started_at']);
  });

  await knex.schema.createTable('security_scans', (t) => {
    t.bigIncrements('id');
    t.string('public_id', 26).notNullable().unique();
    t.bigInteger('workspace_id').unsigned().notNullable();
    t.foreign('workspace_id').references('id').inTable('workspaces').onDelete('CASCADE');
    t.bigInteger('site_id').unsigned().notNullable();
    t.foreign('site_id').references('id').inTable('toolkit_sites').onDelete('CASCADE');
    t.enu('status', ['queued', 'running', 'done', 'failed']).notNullable().defaultTo('queued');
    t.enu('trigger', ['manual', 'schedule']).notNullable().defaultTo('manual');
    t.tinyint('score').unsigned().nullable();
    t.string('grade', 2).nullable();
    t.json('summary').nullable();
    t.text('plan').nullable();
    t.string('error', 300).nullable();
    ts(t, 'started_at').nullable();
    ts(t, 'finished_at').nullable();
    ts(t, 'created_at').notNullable().defaultTo(knex.raw('CURRENT_TIMESTAMP(3)'));
    t.index(['site_id', 'created_at']);
  });

  await knex.schema.createTable('security_findings', (t) => {
    t.bigIncrements('id');
    t.bigInteger('workspace_id').unsigned().notNullable();
    t.foreign('workspace_id').references('id').inTable('workspaces').onDelete('CASCADE');
    t.bigInteger('scan_id').unsigned().notNullable();
    t.foreign('scan_id').references('id').inTable('security_scans').onDelete('CASCADE');
    t.string('category', 20).notNullable();
    t.enu('severity', ['critical', 'high', 'medium', 'low', 'info', 'pass']).notNullable();
    t.string('code', 40).notNullable();
    t.string('title', 200).notNullable();
    t.text('detail').nullable();
    t.text('fix').nullable();
    t.json('fixes').nullable();
    t.index(['scan_id']);
  });

  await knex.schema.createTable('status_pages', (t) => {
    t.bigIncrements('id');
    t.string('public_id', 26).notNullable().unique();
    t.bigInteger('workspace_id').unsigned().notNullable();
    t.foreign('workspace_id').references('id').inTable('workspaces').onDelete('CASCADE');
    t.string('slug', 60).notNullable().unique();
    t.string('title', 120).notNullable();
    t.string('description', 300).nullable();
    t.json('monitor_ids').nullable();
    t.string('color', 7).nullable();
    t.string('logo_url', 500).nullable();
    t.boolean('enabled').notNullable().defaultTo(true);
    ts(t, 'created_at').notNullable().defaultTo(knex.raw('CURRENT_TIMESTAMP(3)'));
    ts(t, 'updated_at').notNullable().defaultTo(knex.raw('CURRENT_TIMESTAMP(3)'));
  });
}

export async function down(knex) {
  for (const t of [
    'status_pages',
    'security_findings',
    'security_scans',
    'incidents',
    'monitor_rollups',
    'monitor_checks',
    'monitors',
    'seo_issues',
    'seo_audits',
    'toolkit_sites',
  ])
    await knex.schema.dropTableIfExists(t);
}
