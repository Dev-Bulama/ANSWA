/**
 * D-140: chat ratings (CSAT) asked automatically when a chat ends, and proactive chat popups.
 * - conversations.rating_at / rating_asked_at: when the customer rated, when we asked (WhatsApp/SMS).
 * - conversations.popup_id: the website popup that started the chat.
 * - widget_popup_stats: daily shown / clicked / chats per popup.
 */
import { createTable, fk, dt, workspaceFk } from '../schema.js';

export async function up(knex) {
  await knex.schema.alterTable('conversations', (t) => {
    dt(t, 'rating_at').nullable();
    dt(t, 'rating_asked_at').nullable();
    t.string('popup_id', 24).nullable();
  });
  await createTable(
    knex,
    'widget_popup_stats',
    (t) => {
      workspaceFk(t);
      fk(t, 'bot_id', 'bots');
      t.string('popup_id', 24).notNullable();
      t.date('day').notNullable();
      t.integer('shown').unsigned().notNullable().defaultTo(0);
      t.integer('clicked').unsigned().notNullable().defaultTo(0);
      t.integer('chats').unsigned().notNullable().defaultTo(0);
      t.unique(['bot_id', 'popup_id', 'day']);
    },
    { timestamps: false },
  );
}

export async function down(knex) {
  await knex.schema.dropTableIfExists('widget_popup_stats');
  await knex.schema.alterTable('conversations', (t) => {
    t.dropColumn('rating_at');
    t.dropColumn('rating_asked_at');
    t.dropColumn('popup_id');
  });
}
