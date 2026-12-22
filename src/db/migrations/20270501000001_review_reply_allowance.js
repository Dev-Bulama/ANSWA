/**
 * D-185: the Free plan includes 2 AI replies to Google reviews a month (`google_review_replies`);
 * paid plans leave the key out (unlimited). Only added where the admin hasn't set it.
 */
const json = (v) => (typeof v === 'string' ? JSON.parse(v) : (v ?? {}));

export async function up(knex) {
  const free = await knex('plans').where({ code: 'free' }).first();
  if (!free) return;
  const limits = json(free.limits);
  if (limits.google_review_replies !== undefined) return;
  limits.google_review_replies = 2;
  await knex('plans')
    .where({ id: free.id })
    .update({ limits: JSON.stringify(limits) });
}

export async function down() {
  // Plan limits are admin data from here on: nothing to undo.
}
