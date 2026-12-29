/**
 * D-214: the SMS sending agent. A blast is one message to a (possibly very large) list of numbers, sent
 * in batches over hours or days; each number is a light row (no contact or conversation per person).
 */
import { createTable, workspaceFk, publicId, fk, dt } from '../schema.js';

export async function up(knex) {
  await createTable(knex, 'sms_blasts', (t) => {
    workspaceFk(t);
    publicId(t);
    fk(t, 'channel_id', 'channels', { nullable: true, onDelete: 'SET NULL' });
    t.string('name', 160).notNullable();
    t.text('message').notNullable();
    t.boolean('opt_out_line').notNullable().defaultTo(true);
    t.enum('status', ['draft', 'running', 'paused', 'waiting_credits', 'finished', 'cancelled'])
      .notNullable()
      .defaultTo('draft');
    t.string('pause_reason', 300).nullable();
    t.integer('per_minute').notNullable().defaultTo(120); // the pace the business picked
    t.integer('current_per_minute').nullable(); // the agent's pace right now (slows down on failures)
    dt(t, 'finish_by').nullable(); // optional: the agent paces itself to finish by then
    t.string('window_start', 5).notNullable().defaultTo('08:00');
    t.string('window_end', 5).notNullable().defaultTo('20:00');
    t.boolean('consent_confirmed').notNullable().defaultTo(false);
    t.integer('total').notNullable().defaultTo(0);
    // Recent tries/failures, halved every batch so old batches fade (pause decisions at slow paces).
    t.float('recent_tries').notNullable().defaultTo(0);
    t.float('recent_fails').notNullable().defaultTo(0);
    t.integer('milestone').notNullable().defaultTo(0); // last % the owner was told about
    t.json('log').nullable(); // the agent's notes, newest last
    dt(t, 'started_at').nullable();
    dt(t, 'finished_at').nullable();
    dt(t, 'busy_until').nullable(); // a batch is running until then
    t.bigInteger('created_by').unsigned().nullable();
    t.index(['status']);
  });
  await createTable(
    knex,
    'sms_blast_recipients',
    (t) => {
      fk(t, 'blast_id', 'sms_blasts');
      t.bigInteger('workspace_id').unsigned().notNullable(); // no FK: rows go with their blast
      t.string('phone', 20).notNullable();
      t.string('name', 80).nullable();
      t.enum('status', ['pending', 'sending', 'sent', 'delivered', 'failed', 'skipped'])
        .notNullable()
        .defaultTo('pending');
      t.tinyint('attempts').unsigned().notNullable().defaultTo(0);
      t.string('external_id', 120).nullable();
      t.string('error', 200).nullable();
      dt(t, 'sent_at').nullable();
      t.unique(['blast_id', 'phone']);
      t.index(['blast_id', 'status', 'id']);
      t.index(['workspace_id', 'external_id']);
    },
    { timestamps: false },
  );
}

export async function down(knex) {
  await knex.schema.dropTableIfExists('sms_blast_recipients');
  await knex.schema.dropTableIfExists('sms_blasts');
}
