/** D-182: ready-made automations (one row per recipe a business switches on) and their runs. */
import { createTable, fk, dt, workspaceFk, publicId } from '../schema.js';

export async function up(knex) {
  await createTable(knex, 'automations', (t) => {
    publicId(t);
    workspaceFk(t);
    t.string('recipe', 40).notNullable();
    t.boolean('enabled').notNullable().defaultTo(false);
    t.json('settings').nullable();
    dt(t, 'last_scan_at').nullable();
    t.unique(['workspace_id', 'recipe']);
  });
  await createTable(knex, 'automation_runs', (t) => {
    workspaceFk(t);
    fk(t, 'automation_id', 'automations');
    fk(t, 'contact_id', 'contacts', { nullable: true, onDelete: 'CASCADE' });
    t.string('ref_type', 20).nullable();
    t.bigInteger('ref_id').unsigned().nullable();
    t.string('dedupe_key', 120).notNullable();
    t.enum('status', ['waiting', 'done', 'skipped', 'failed']).notNullable().defaultTo('waiting');
    dt(t, 'run_at').notNullable();
    dt(t, 'done_at').nullable();
    t.string('channel', 20).nullable();
    t.string('reason', 255).nullable();
    t.unique(['automation_id', 'dedupe_key']);
    t.index(['status', 'run_at']);
    t.index(['workspace_id', 'automation_id', 'status']);
  });
}

export async function down(knex) {
  await knex.schema.dropTableIfExists('automation_runs');
  await knex.schema.dropTableIfExists('automations');
}
