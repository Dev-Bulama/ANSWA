/**
 * Growth Agent buyer posts (D-171) and artist tracks (D-172).
 *
 * growth_posts: public posts (social networks, forums, classifieds, the web) where someone asks for what the
 * business sells, checked by AI. The owner replies on the post itself (we only draft the reply).
 *
 * growth_tracks: an artist's songs. The dashboard picks the strongest part of the song and uploads it as a
 * short MP3 preview; prospects listen on a public page linked from the emails, and may download it.
 */
import { createTable, fk, publicId, dt, workspaceFk } from '../schema.js';

export async function up(knex) {
  await createTable(knex, 'growth_posts', (t) => {
    publicId(t);
    workspaceFk(t);
    fk(t, 'agent_id', 'growth_agents', { onDelete: 'CASCADE' });
    t.string('url_hash', 40).notNullable();
    t.string('url', 500).notNullable();
    t.string('platform', 24).notNullable(); // facebook | instagram | x | linkedin | reddit | nairaland | tiktok | web …
    t.string('title', 300).nullable();
    t.text('excerpt').nullable();
    t.string('posted', 40).nullable(); // as the search engine shows it ("2 days ago")
    t.string('place', 120).nullable();
    t.string('need', 300).nullable(); // what they asked for, in a few words
    t.string('match', 200).nullable(); // which of our products/services answers it
    t.string('urgency', 12).nullable(); // high | medium | low
    t.tinyint('score').unsigned().notNullable().defaultTo(0); // 0–100: how likely they buy from us
    t.string('why', 300).nullable();
    t.string('email', 254).nullable(); // only when the author published it in the post
    t.string('phone', 40).nullable();
    t.text('reply_draft').nullable();
    t.enum('status', ['new', 'replied', 'won', 'dismissed']).notNullable().defaultTo('new');
    fk(t, 'prospect_id', 'growth_prospects', { nullable: true, onDelete: 'SET NULL' });
    dt(t, 'acted_at').nullable();
    t.unique(['agent_id', 'url_hash']);
    t.index(['workspace_id', 'status', 'score']);
  });

  await createTable(knex, 'growth_tracks', (t) => {
    publicId(t);
    workspaceFk(t);
    t.string('title', 160).notNullable();
    t.string('artist', 120).nullable();
    t.string('genre', 60).nullable();
    t.string('description', 600).nullable();
    fk(t, 'song_file_id', 'files', { nullable: true, onDelete: 'SET NULL' }); // the full song
    fk(t, 'preview_file_id', 'files', { nullable: true, onDelete: 'SET NULL' }); // the short MP3
    fk(t, 'cover_file_id', 'files', { nullable: true, onDelete: 'SET NULL' });
    t.integer('duration_s').unsigned().nullable();
    t.integer('preview_start_s').unsigned().nullable();
    t.integer('preview_length_s').unsigned().nullable();
    t.enum('downloads', ['none', 'preview', 'full']).notNullable().defaultTo('preview');
    t.string('share_token', 40).notNullable();
    t.boolean('featured').notNullable().defaultTo(false); // the one the emails link to
    t.integer('plays').unsigned().notNullable().defaultTo(0);
    t.integer('download_count').unsigned().notNullable().defaultTo(0);
    t.unique(['share_token']);
    t.index(['workspace_id', 'featured']);
  });
}

export async function down(knex) {
  await knex.schema.dropTableIfExists('growth_tracks');
  await knex.schema.dropTableIfExists('growth_posts');
}
