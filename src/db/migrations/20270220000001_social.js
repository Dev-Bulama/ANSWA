/**
 * D-124: Facebook Pages + Instagram through one Facebook Login. A business connects a Page (and the
 * Instagram professional account linked to it); we keep the Page token encrypted, publish posts,
 * answer new comments with the AI, and (optionally) create Messenger / Instagram DM channels.
 */
import { createTable, fk, publicId, dt, workspaceFk } from '../schema.js';

export async function up(knex) {
  await createTable(knex, 'social_accounts', (t) => {
    publicId(t);
    workspaceFk(t);
    t.string('page_id', 64).notNullable();
    t.string('page_name', 191).notNullable();
    t.string('page_picture', 1024).nullable();
    t.string('ig_id', 64).nullable();
    t.string('ig_username', 191).nullable();
    t.specificType('token_enc', 'VARBINARY(4096)').nullable();
    t.boolean('demo').notNullable().defaultTo(false);
    t.string('status', 16).notNullable().defaultTo('active'); // active | error | disconnected
    t.string('last_error', 500).nullable();
    // Comment replies: off | public | private | both (private = one Messenger/DM message).
    t.string('comment_mode', 16).notNullable().defaultTo('public');
    fk(t, 'bot_id', 'bots', { nullable: true, onDelete: 'SET NULL' });
    t.json('config').nullable(); // demo: { channels: [public ids] }
    t.unique(['workspace_id', 'page_id']);
    t.index(['page_id']);
    t.index(['ig_id']);
  });

  await createTable(knex, 'social_posts', (t) => {
    publicId(t);
    workspaceFk(t);
    fk(t, 'account_id', 'social_accounts');
    fk(t, 'created_by', 'users', { nullable: true, onDelete: 'SET NULL' });
    fk(t, 'file_id', 'files', { nullable: true, onDelete: 'SET NULL' });
    t.text('caption').nullable();
    t.string('link', 1024).nullable();
    t.string('media_token', 40).nullable().unique(); // public JPEG link Instagram downloads
    t.json('targets').notNullable(); // ["facebook","instagram"]
    t.string('status', 16).notNullable().defaultTo('scheduled'); // scheduled | publishing | published | partial | failed | cancelled
    dt(t, 'scheduled_at').notNullable();
    dt(t, 'published_at').nullable();
    t.json('results').nullable(); // { facebook: {status,id,url,error}, instagram: {...,container} }
    t.integer('attempts').notNullable().defaultTo(0);
    t.index(['status', 'scheduled_at']);
    t.index(['workspace_id', 'scheduled_at']);
  });

  await createTable(knex, 'social_comments', (t) => {
    workspaceFk(t);
    fk(t, 'account_id', 'social_accounts');
    t.string('network', 16).notNullable(); // facebook | instagram
    t.string('comment_id', 128).notNullable().unique();
    t.string('post_id', 128).nullable();
    t.string('from_id', 64).nullable();
    t.string('from_name', 191).nullable();
    t.text('text').nullable();
    t.text('reply').nullable();
    t.string('reply_mode', 16).nullable();
    t.string('status', 16).notNullable().defaultTo('pending'); // pending | replied | skipped | failed
    t.string('note', 500).nullable();
    dt(t, 'replied_at').nullable();
    t.index(['workspace_id', 'created_at']);
  });

  await knex('feature_flags')
    .where({ key: 'messenger_instagram' })
    .update({ coming_soon: false, label: 'Facebook & Instagram' });

  // Saving the admin Messaging page stored messenger/instagram: false as if chosen; they were never offered.
  const row = await knex('platform_settings').where({ key: 'messaging' }).first();
  if (row) {
    const value = typeof row.value === 'string' ? JSON.parse(row.value) : row.value;
    if (value?.providers) {
      value.providers.messenger = true;
      value.providers.instagram = true;
      await knex('platform_settings')
        .where({ key: 'messaging' })
        .update({ value: JSON.stringify(value) });
    }
  }
}

export async function down(knex) {
  await knex.schema.dropTableIfExists('social_comments');
  await knex.schema.dropTableIfExists('social_posts');
  await knex.schema.dropTableIfExists('social_accounts');
}
