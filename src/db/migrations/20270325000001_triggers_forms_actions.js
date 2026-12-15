/**
 * D-142..D-145:
 * - comment_triggers: "comment PRICE and we'll DM you" rules on Facebook / Instagram posts.
 * - social_comments.trigger_id: which rule a comment fired.
 * - chat_forms + chat_form_submissions: forms customers fill in inside WhatsApp (Flows) or on a
 *   hosted page on other channels.
 * - ai_actions + ai_action_runs: the business's own APIs the assistant may call (order status, stock).
 */
import { createTable, fk, publicId, dt, workspaceFk } from '../schema.js';

export async function up(knex) {
  await createTable(knex, 'comment_triggers', (t) => {
    publicId(t);
    workspaceFk(t);
    fk(t, 'account_id', 'social_accounts', { nullable: true, onDelete: 'CASCADE' }); // null = every Page
    t.string('name', 120).notNullable();
    t.json('keywords').notNullable(); // ["price", "how much"]
    t.string('match', 12).notNullable().defaultTo('contains'); // contains | exact | any
    t.string('network', 12).notNullable().defaultTo('all'); // all | facebook | instagram
    t.string('post_id', 128).nullable(); // one post only (Graph id), else every post
    t.text('dm_message').notNullable();
    t.string('link_url', 1000).nullable();
    t.string('public_reply', 500).nullable();
    t.boolean('enabled').notNullable().defaultTo(true);
    t.integer('matched').unsigned().notNullable().defaultTo(0);
    t.integer('sent').unsigned().notNullable().defaultTo(0);
    t.integer('failed').unsigned().notNullable().defaultTo(0);
    dt(t, 'last_fired_at').nullable();
  });
  await knex.schema.alterTable('social_comments', (t) => {
    fk(t, 'trigger_id', 'comment_triggers', { nullable: true, onDelete: 'SET NULL' });
  });

  await createTable(knex, 'chat_forms', (t) => {
    publicId(t);
    workspaceFk(t);
    t.string('title', 120).notNullable();
    t.string('intro', 500).nullable();
    t.string('button', 30).notNullable().defaultTo('Fill in form');
    t.string('purpose', 24).notNullable().defaultTo('LEAD_GENERATION'); // Meta Flow category
    t.json('fields').notNullable(); // [{ key, label, type, required, options }]
    t.json('keywords').nullable(); // the assistant offers the form when a message mentions these
    t.string('thanks', 500).nullable();
    t.boolean('notify').notNullable().defaultTo(true);
    t.string('tag', 60).nullable(); // contact tag added on submit
    t.string('token', 40).notNullable().unique(); // hosted page /wf/:token
    t.json('flows').nullable(); // { [channelPublicId]: { id, status, error, hash } }
    t.boolean('enabled').notNullable().defaultTo(true);
    t.integer('sent').unsigned().notNullable().defaultTo(0);
    t.integer('submissions').unsigned().notNullable().defaultTo(0);
  });
  await createTable(knex, 'chat_form_submissions', (t) => {
    publicId(t);
    workspaceFk(t);
    fk(t, 'form_id', 'chat_forms');
    fk(t, 'contact_id', 'contacts', { nullable: true, onDelete: 'SET NULL' });
    fk(t, 'conversation_id', 'conversations', { nullable: true, onDelete: 'SET NULL' });
    t.string('channel', 24).notNullable();
    t.json('data').notNullable();
    t.index(['form_id', 'created_at']);
  });

  await createTable(knex, 'ai_actions', (t) => {
    publicId(t);
    workspaceFk(t);
    fk(t, 'bot_id', 'bots', { nullable: true, onDelete: 'CASCADE' }); // null = every assistant
    t.string('name', 40).notNullable(); // tool name the model sees: check_order_status
    t.string('title', 120).notNullable();
    t.string('description', 1000).notNullable(); // when the assistant should use it
    t.string('method', 8).notNullable().defaultTo('GET');
    t.string('url', 1000).notNullable(); // https://shop.example/api/orders/{order_number}
    t.json('params').notNullable(); // [{ key, description, required }]
    t.string('header_name', 80).nullable();
    t.specificType('header_value_enc', 'VARBINARY(2048)').nullable();
    t.string('reply_hint', 500).nullable(); // how to word the answer
    t.boolean('enabled').notNullable().defaultTo(true);
    t.integer('calls').unsigned().notNullable().defaultTo(0);
    t.integer('failures').unsigned().notNullable().defaultTo(0);
    dt(t, 'last_called_at').nullable();
    t.string('last_error', 300).nullable();
    t.unique(['workspace_id', 'name']);
  });
  await createTable(
    knex,
    'ai_action_runs',
    (t) => {
      workspaceFk(t);
      fk(t, 'action_id', 'ai_actions');
      t.string('channel', 24).nullable();
      t.boolean('ok').notNullable();
      t.integer('http_status').nullable();
      t.integer('duration_ms').unsigned().notNullable().defaultTo(0);
      t.json('input').nullable();
      t.text('output').nullable();
      t.string('error', 300).nullable();
      dt(t, 'created_at').notNullable().defaultTo(knex.raw('CURRENT_TIMESTAMP(3)'));
      t.index(['action_id', 'created_at']);
    },
    { timestamps: false },
  );
}

export async function down(knex) {
  await knex.schema.dropTableIfExists('ai_action_runs');
  await knex.schema.dropTableIfExists('ai_actions');
  await knex.schema.dropTableIfExists('chat_form_submissions');
  await knex.schema.dropTableIfExists('chat_forms');
  await knex.schema.alterTable('social_comments', (t) => {
    t.dropForeign('trigger_id');
    t.dropColumn('trigger_id');
  });
  await knex.schema.dropTableIfExists('comment_triggers');
}
