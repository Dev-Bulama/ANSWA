/**
 * Google Business Profile (D-134). The business connects its Google listing once (OAuth with the
 * platform's Google client, scope business.manage) and picks the location. Then:
 *   - reviews: pulled every `syncEvery` minutes (job reviews.google.sync, scheduler
 *     reviews.google.tick) into `reviews` (source google, external_id = Google's review id);
 *   - replies: each new review gets an AI reply draft (`draftReply`). With auto-reply on, replies to
 *     reviews at or above `autoReplyMin` stars are posted to Google straight away; lower ones wait
 *     for the owner (notification `review_new`), who edits and posts with one tap;
 *   - posts: "Post to Google" publishes an update (text, optional photo and link);
 *   - hours: the opening hours on Google can be read and changed here.
 * State lives in `integrations` (provider google_business): tokens encrypted, choices in config.
 */
import { db } from '../../db/knex.js';
import { env } from '../../config/env.js';
import { AppError } from '../../lib/errors.js';
import { encrypt, decrypt } from '../../lib/crypto.js';
import { logger } from '../../lib/logger.js';
import { newPublicId } from '../../lib/ids.js';
import { enqueue } from '../../jobs/queue.js';
import { registerJob } from '../../jobs/registry.js';
import { getSetting, getSecret } from '../platform/settings.service.js';
import { googleOpenTo } from '../../lib/googleAccess.js';
import { bump, counter } from '../ai/metering.js';
import { monthKey } from '../billing/limits.js';
import { planLimits, limitError } from '../../lib/planLimits.js';
import { notifyWorkspace } from '../notifications/service.js';
import { gbpDriver, DAYS } from '../../adapters/gbp/index.js';
import { signState, readState } from '../integrations/hubspot.js';
import { draftReply } from './service.js';

export const PROVIDER = 'google_business';
export { readState, DAYS };
const json = (v, d = {}) => (v == null ? d : typeof v === 'string' ? JSON.parse(v) : v);
const demoAllowed = () => env.DEMO_MODE !== 'off';
export const redirectUri = () => `${env.APP_URL.replace(/\/$/, '')}/oauth/google/business`;

const rowFor = (wsId) =>
  db('integrations').where({ workspace_id: wsId, provider: PROVIDER }).first();

/** Set up on the platform and shown to this user (hidden from businesses until verified, D-184). */
export async function googleBusinessAvailable(user) {
  const all = await getSetting('integrations');
  return Boolean(
    all.google?.clientId &&
    (await getSecret('integrations.google.clientSecret')) &&
    (await googleOpenTo('business', user)),
  );
}

export function publicGoogle(row) {
  if (!row) return null;
  const c = json(row.config);
  return {
    status: row.status,
    demo: Boolean(c.demo),
    locations: (c.locations ?? []).map((l) => ({
      name: l.name,
      title: l.title,
      address: l.address,
    })),
    location: c.location
      ? {
          name: c.location.name,
          title: c.location.title,
          address: c.location.address,
          mapsUrl: c.location.mapsUrl ?? null,
          reviewUrl: c.location.reviewUrl ?? null,
          hours: c.location.hours ?? [],
        }
      : null,
    autoReply: c.autoReply ?? true,
    autoReplyMin: c.autoReplyMin ?? 4,
    lastError: row.last_error,
    lastSyncedAt: row.last_synced_at,
    totals: { imported: c.importedTotal ?? 0, replied: c.repliedTotal ?? 0 },
  };
}

export async function googleOverview(ws, user) {
  return {
    available: await googleBusinessAvailable(user),
    demo: demoAllowed(),
    integration: publicGoogle(await rowFor(ws.id)),
    replies: await replyAllowance(ws).then(({ max, used, left }) => ({ max, used, left })),
    unanswered: await unanswered(ws),
  };
}

export async function connectUrl(ws, user) {
  if (!(await googleBusinessAvailable(user)))
    throw new AppError(
      'GOOGLE_NOT_SET_UP',
      'Google Business Profile isn’t set up on this platform yet. Ask the platform admin.',
      422,
    );
  return (await gbpDriver()).authUrl({
    redirectUri: redirectUri(),
    state: signState({ ws: ws.public_id, user: user.public_id, kind: PROVIDER }),
  });
}

async function save(wsId, { tokens, demo, driver }) {
  const existing = await rowFor(wsId);
  const locations = await driver.locations(tokens.accessToken);
  const prev = json(existing?.config);
  const location =
    locations.find((l) => l.name === prev.location?.name) ??
    (locations.length === 1 ? locations[0] : null);
  const config = { ...prev, demo: Boolean(demo), locations, location };
  const row = {
    status: 'connected',
    config: JSON.stringify(config),
    credentials_enc: encrypt(JSON.stringify(tokens)),
    last_error: locations.length ? null : 'No Business Profile locations on this Google account.',
  };
  if (existing) await db('integrations').where({ id: existing.id }).update(row);
  else await db('integrations').insert({ workspace_id: wsId, provider: PROVIDER, ...row });
  const saved = await rowFor(wsId);
  if (location) await enqueue('reviews.google.sync', { id: saved.id });
  return saved;
}

/** OAuth callback (owners and admins only). */
export async function finishConnect(state, code) {
  const ws = await db('workspaces').where({ public_id: state.ws }).whereNull('deleted_at').first();
  const user = await db('users').where({ public_id: state.user }).first('id');
  const member =
    ws && user
      ? await db('workspace_members')
          .where({ workspace_id: ws.id, user_id: user.id })
          .whereIn('role', ['owner', 'admin'])
          .first()
      : null;
  if (!member) throw new AppError('FORBIDDEN', 'Not allowed.', 403);
  const driver = await gbpDriver();
  const tokens = await driver.exchange(String(code ?? ''), redirectUri());
  await save(ws.id, { tokens, demo: false, driver });
  return ws;
}

export async function connectDemo(ws) {
  if (!demoAllowed()) throw new AppError('DEMO_OFF', 'Demo Mode is off.', 422);
  const driver = await gbpDriver({ demo: true });
  return publicGoogle(await save(ws.id, { tokens: await driver.exchange(), demo: true, driver }));
}

export async function disconnectGoogle(ws) {
  await db('integrations').where({ workspace_id: ws.id, provider: PROVIDER }).delete();
}

async function connected(ws) {
  const row = await rowFor(ws.id);
  if (!row || row.status === 'disconnected')
    throw new AppError('NOT_CONNECTED', 'Connect your Google Business Profile first.', 409);
  return row;
}

/** Driver + fresh token + chosen location for a connected row. */
async function session(row) {
  const c = json(row.config);
  const driver = await gbpDriver({ demo: Boolean(c.demo) });
  const creds = JSON.parse(decrypt(row.credentials_enc));
  let token = creds.accessToken;
  if (!(creds.expiresAt - Date.now() > 60e3)) {
    const t = await driver.refresh(creds.refreshToken);
    token = t.accessToken;
    await db('integrations')
      .where({ id: row.id })
      .update({
        credentials_enc: encrypt(
          JSON.stringify({ ...t, refreshToken: t.refreshToken ?? creds.refreshToken }),
        ),
      });
  }
  return { driver, token, config: c, location: c.location };
}

export async function updateGoogle(ws, { location, autoReply, autoReplyMin }) {
  const row = await connected(ws);
  const c = json(row.config);
  if (location) {
    const loc = (c.locations ?? []).find((l) => l.name === location);
    if (!loc) throw new AppError('NOT_FOUND', 'That location isn’t on your Google account.', 404);
    c.location = loc;
  }
  if (autoReply !== undefined) c.autoReply = autoReply;
  if (autoReplyMin !== undefined) c.autoReplyMin = autoReplyMin;
  await db('integrations')
    .where({ id: row.id })
    .update({ config: JSON.stringify(c) });
  if (location) await enqueue('reviews.google.sync', { id: row.id });
  return publicGoogle(await rowFor(ws.id));
}

export async function syncNow(ws) {
  const row = await connected(ws);
  await enqueue('reviews.google.sync', { id: row.id });
  return publicGoogle(row);
}

/**
 * Pull reviews: new ones are stored with an AI reply draft; with auto-reply on, good ones are
 * answered on Google right away. Reviews already answered on Google are marked replied.
 */
export async function syncGoogle(row) {
  const ws = await db('workspaces').where({ id: row.workspace_id }).first();
  const { driver, token, config, location } = await session(row);
  if (!location) return { imported: 0, replied: 0 };
  const reviews = await driver.reviews(token, location);
  let imported = 0;
  let replied = 0;
  const lowOnes = [];
  const allowance = await replyAllowance(ws);
  let left = allowance.left;
  let heldBack = 0;
  for (const r of reviews) {
    const existing = await db('reviews')
      .where({ workspace_id: ws.id, source: 'google', external_id: r.id })
      .first();
    if (existing) {
      if (r.reply && !existing.replied_at)
        await db('reviews')
          .where({ id: existing.id })
          .update({ replied_at: new Date(), reply_text: r.reply });
      continue;
    }
    const review = {
      public_id: newPublicId(),
      workspace_id: ws.id,
      source: 'google',
      external_id: r.id,
      author: r.author ? String(r.author).slice(0, 120) : null,
      rating: Math.min(5, Math.max(1, r.rating || 1)),
      body: r.body,
      url: location.mapsUrl ?? null,
      posted_at: new Date(r.postedAt ?? Date.now()),
      replied_at: r.reply ? new Date() : null,
      reply_text: r.reply ?? null,
    };
    if (!r.reply) review.reply_draft = await draftReply(ws, review);
    const [id] = await db('reviews').insert(review);
    imported += 1;
    if (r.reply) continue;
    const auto = (config.autoReply ?? true) && review.rating >= (config.autoReplyMin ?? 4);
    if (auto && left === 0) {
      heldBack += 1;
      lowOnes.push(review);
    } else if (auto && review.reply_draft) {
      if (await postReply({ ...review, id }, review.reply_draft, { driver, token, location })) {
        replied += 1;
        if (left != null) left -= 1;
      }
    } else lowOnes.push(review);
  }
  if (heldBack)
    await notifyWorkspace(ws.id, ['owner', 'admin'], {
      type: 'review_new',
      title: `Google review replies used up for this month`,
      body: `Your ${allowance.name} plan includes ${allowance.max} AI replies to Google reviews a month. ${heldBack} new review${heldBack === 1 ? ' is' : 's are'} waiting with a reply drafted. Upgrade to keep answering automatically.`,
      link: `/app/w/${ws.public_id}/billing/plans`,
    });
  for (const r of lowOnes)
    await notifyWorkspace(ws.id, ['owner', 'admin'], {
      type: 'review_new',
      title: `New ${r.rating}★ Google review${r.author ? ` from ${r.author}` : ''}`,
      body: `${String(r.body ?? '').slice(0, 140)} A reply is drafted: check it and post.`,
      link: `/app/w/${ws.public_id}/reviews`,
    });
  await db('integrations')
    .where({ id: row.id })
    .update({
      last_synced_at: new Date(),
      last_error: null,
      status: 'connected',
      config: JSON.stringify({
        ...config,
        importedTotal: (config.importedTotal ?? 0) + imported,
        repliedTotal: (config.repliedTotal ?? 0) + replied,
      }),
    });
  return { imported, replied };
}

async function postReply(review, text, { driver, token, location }, { count = true } = {}) {
  try {
    await driver.reply(token, location, review.external_id, text);
    await db('reviews')
      .where({ id: review.id })
      .update({ replied_at: new Date(), reply_text: text, reply_error: null });
    if (count) await bump(review.workspace_id, monthKey(), 'google_review_replies', 1);
    return true;
  } catch (err) {
    await db('reviews')
      .where({ id: review.id })
      .update({ reply_error: String(err.message).slice(0, 300) });
    logger.warn({ err: err.message }, 'google review reply failed');
    return false;
  }
}

/**
 * Replies posted to Google this month vs the plan's `google_review_replies` (D-185; Free: 2,
 * no key = unlimited). Editing a reply that's already on Google doesn't count again.
 */
export async function replyAllowance(ws) {
  const { name, limits } = await planLimits(ws);
  const used = await counter(ws.id, monthKey(), 'google_review_replies');
  const max = limits.google_review_replies;
  return { name, max: max ?? null, used, left: max == null ? null : Math.max(0, max - used) };
}

/** Google reviews on the listing that have no reply yet, by rating (D-186). */
async function unanswered(ws) {
  const rows = await db('reviews')
    .where({ workspace_id: ws.id, source: 'google' })
    .whereNull('replied_at')
    .whereNotNull('external_id')
    .groupBy('rating')
    .select('rating')
    .count({ n: '*' });
  const byRating = Object.fromEntries(rows.map((r) => [Number(r.rating), Number(r.n)]));
  return { total: Object.values(byRating).reduce((a, b) => a + b, 0), byRating };
}

/**
 * Answer reviews that were already on Google with no reply (D-186): ratings at or above `minRating`
 * get their AI draft posted, oldest last, within the month's reply allowance. Runs as a job.
 */
export async function answerExisting(ws, { minRating }) {
  const row = await connected(ws);
  const waiting = await db('reviews')
    .where({ workspace_id: ws.id, source: 'google' })
    .whereNull('replied_at')
    .whereNotNull('external_id')
    .where('rating', '>=', minRating)
    .count({ n: '*' })
    .first();
  const n = Number(waiting?.n ?? 0);
  if (n) await enqueue('reviews.google.answer', { id: row.id, minRating });
  return { queued: n };
}

export async function runAnswerExisting(row, minRating) {
  const ws = await db('workspaces').where({ id: row.workspace_id }).first();
  const s = await session(row);
  if (!ws || !s.location) return { replied: 0, heldBack: 0 };
  const allowance = await replyAllowance(ws);
  let left = allowance.left;
  const reviews = await db('reviews')
    .where({ workspace_id: ws.id, source: 'google' })
    .whereNull('replied_at')
    .whereNotNull('external_id')
    .where('rating', '>=', minRating)
    .orderBy('posted_at', 'desc')
    .limit(200);
  let replied = 0;
  let heldBack = 0;
  for (const r of reviews) {
    if (left === 0) {
      heldBack += 1;
      continue;
    }
    const text = r.reply_draft || (await draftReply(ws, r));
    if (!r.reply_draft) await db('reviews').where({ id: r.id }).update({ reply_draft: text });
    if (await postReply(r, text, s)) {
      replied += 1;
      if (left != null) left -= 1;
    }
  }
  const c = json(row.config);
  await db('integrations')
    .where({ id: row.id })
    .update({ config: JSON.stringify({ ...c, repliedTotal: (c.repliedTotal ?? 0) + replied }) });
  await notifyWorkspace(ws.id, ['owner', 'admin'], {
    type: 'review_new',
    title: `Answered ${replied} older Google review${replied === 1 ? '' : 's'}`,
    body: heldBack
      ? `${heldBack} more wait with a reply drafted: your ${allowance.name} plan includes ${allowance.max} replies to Google reviews a month.`
      : 'Every review you picked now has a reply on Google.',
    link: heldBack ? `/app/w/${ws.public_id}/billing/plans` : `/app/w/${ws.public_id}/reviews`,
  });
  return { replied, heldBack };
}

/** Owner posts (or edits) the reply to one Google review. */
export async function replyOnGoogle(ws, review, text) {
  if (review.source !== 'google' || !review.external_id)
    throw new AppError('NOT_GOOGLE', 'Only Google reviews can be answered from here.', 422);
  const s = await session(await connected(ws));
  const first = !review.replied_at;
  if (first) {
    const a = await replyAllowance(ws);
    if (a.left === 0) throw limitError(a.name, 'google_review_replies', a.max, a.used);
  }
  if (!(await postReply(review, text, s, { count: first }))) {
    const fresh = await db('reviews').where({ id: review.id }).first();
    throw new AppError(
      'GOOGLE_FAILED',
      `Google didn’t accept the reply: ${fresh.reply_error}`,
      502,
    );
  }
  await db('reviews').where({ id: review.id }).update({ reply_draft: text });
}

/** Publish an update on the Google listing. */
export async function postToGoogle(ws, { summary, url, imageUrl }) {
  const s = await session(await connected(ws));
  if (!s.location) throw new AppError('NO_LOCATION', 'Choose your Google location first.', 409);
  return s.driver.createPost(s.token, s.location, { summary, url, imageUrl });
}

/** Change the opening hours on Google. */
export async function setGoogleHours(ws, periods) {
  const row = await connected(ws);
  const s = await session(row);
  if (!s.location) throw new AppError('NO_LOCATION', 'Choose your Google location first.', 409);
  await s.driver.updateHours(s.token, s.location, periods);
  const c = json(row.config);
  c.location = { ...c.location, hours: periods };
  await db('integrations')
    .where({ id: row.id })
    .update({ config: JSON.stringify(c) });
  return publicGoogle(await rowFor(ws.id));
}

registerJob('reviews.google.answer', async ({ id, minRating }) => {
  const row = await db('integrations').where({ id, provider: PROVIDER }).first();
  if (!row || row.status === 'disconnected') return;
  await runAnswerExisting(row, minRating);
});

registerJob('reviews.google.sync', async ({ id }) => {
  const row = await db('integrations').where({ id, provider: PROVIDER }).first();
  if (!row || row.status === 'disconnected') return;
  try {
    await syncGoogle(row);
  } catch (err) {
    await db('integrations')
      .where({ id })
      .update({ status: 'error', last_error: String(err.message).slice(0, 500) });
    throw err;
  }
});

registerJob('reviews.google.tick', async () => {
  const every = (await getSetting('integrations')).googleBusiness?.syncEvery ?? 180;
  const due = new Date(Date.now() - every * 60e3);
  const rows = await db('integrations')
    .where({ provider: PROVIDER })
    .whereNot({ status: 'disconnected' })
    .where((q) => q.whereNull('last_synced_at').orWhere('last_synced_at', '<', due))
    .limit(200)
    .select('id');
  for (const r of rows)
    await enqueue(
      'reviews.google.sync',
      { id: r.id },
      { uniqueKey: `gbp:${r.id}:${Math.floor(Date.now() / 600e3)}` },
    );
});
