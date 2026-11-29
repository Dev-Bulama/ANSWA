import { createTable, fk, dt } from '../schema.js';

export async function up(knex) {
  await createTable(knex, 'jobs', (t) => {
    t.string('queue', 32).notNullable().defaultTo('default');
    t.string('name', 96).notNullable();
    t.json('payload').nullable();
    t.enum('status', ['pending', 'running', 'done', 'failed', 'dead'])
      .notNullable()
      .defaultTo('pending');
    t.tinyint('priority').notNullable().defaultTo(5);
    dt(t, 'run_at').notNullable().defaultTo(knex.raw('CURRENT_TIMESTAMP(3)'));
    t.integer('attempts').unsigned().notNullable().defaultTo(0);
    t.integer('max_attempts').unsigned().notNullable().defaultTo(5);
    t.integer('timeout_s').unsigned().notNullable().defaultTo(300);
    dt(t, 'locked_at').nullable();
    t.string('locked_by', 64).nullable();
    t.text('last_error').nullable();
    t.string('unique_key', 191).nullable().unique();
    t.bigInteger('workspace_id').unsigned().nullable().index();
    dt(t, 'finished_at').nullable();
    t.index(['status', 'queue', 'run_at', 'priority'], 'jobs_claim_idx');
  });

  await createTable(knex, 'job_failures', (t) => {
    t.bigInteger('job_id').unsigned().notNullable().index();
    t.string('name', 96).notNullable();
    t.integer('attempt').unsigned().notNullable();
    t.text('error', 'mediumtext').notNullable();
  });

  await createTable(knex, 'cron_runs', (t) => {
    t.string('task', 64).notNullable().unique();
    t.enum('source', ['scheduler', 'tick']).notNullable();
    dt(t, 'last_run_at').notNullable();
    t.integer('runs').unsigned().notNullable().defaultTo(0);
  });

  await createTable(knex, 'audit_logs', (t) => {
    fk(t, 'actor_id', 'users', { nullable: true, onDelete: 'SET NULL' });
    t.bigInteger('impersonator_id').unsigned().nullable();
    t.bigInteger('workspace_id').unsigned().nullable().index();
    t.string('action', 96).notNullable().index();
    t.string('target_type', 64).nullable();
    t.string('target_id', 64).nullable();
    t.json('meta').nullable();
    t.string('ip', 64).nullable();
    t.index(['created_at']);
  });

  await createTable(knex, 'error_logs', (t) => {
    t.enum('level', ['error', 'fatal', 'warn']).notNullable().defaultTo('error');
    t.string('message', 1000).notNullable();
    t.text('stack', 'mediumtext').nullable();
    t.string('request_id', 64).nullable();
    t.string('method', 10).nullable();
    t.string('path', 500).nullable();
    t.bigInteger('user_id').unsigned().nullable();
    t.bigInteger('workspace_id').unsigned().nullable();
    t.json('context').nullable();
    t.index(['created_at']);
  });

  await createTable(knex, 'email_logs', (t) => {
    t.bigInteger('workspace_id').unsigned().nullable().index();
    t.string('template', 64).nullable();
    t.string('to_email', 191).notNullable().index();
    t.string('subject', 255).notNullable();
    t.string('driver', 32).notNullable();
    t.enum('status', ['queued', 'sent', 'failed']).notNullable();
    t.string('provider_id', 191).nullable();
    t.text('error').nullable();
    // Only stored for the mock driver (Demo Mode outbox), never in production.
    t.text('preview_html', 'mediumtext').nullable();
    t.index(['created_at']);
  });
}

export async function down(knex) {
  for (const t of ['email_logs', 'error_logs', 'audit_logs', 'cron_runs', 'job_failures', 'jobs']) {
    await knex.schema.dropTableIfExists(t);
  }
}
