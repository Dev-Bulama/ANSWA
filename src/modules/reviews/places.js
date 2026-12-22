/**
 * Google reviews without Business Profile access (D-145). The business searches for its listing
 * once (Places Text Search) and picks it; then a daily check (job reviews.places.sync, scheduler
 * reviews.places.tick) pulls the latest reviews (Place Details: Google returns up to 5) into
 * `reviews` (source google, external_id = the review's resource name) with an AI reply draft.
 *
 * Read-only: Google doesn't let anyone reply through the Places API, so the dashboard copies the
 * draft and opens the listing for the owner. When Google Business Profile (D-134) is connected it
 * takes over: Places checks stop, so reviews aren't stored twice.
 * State: `integrations` row, provider google_places, config { place, importedTotal }.
 */
import { db } from '../../db/knex.js';
import { env } from '../../config/env.js';
import { AppError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { newPublicId } from '../../lib/ids.js';
import { enqueue } from '../../jobs/queue.js';
import { registerJob } from '../../jobs/registry.js';
import { getSetting } from '../platform/settings.service.js';
import { notifyWorkspace } from '../notifications/service.js';
import { placesDriver, placesKey } from '../../adapters/places/index.js';
import { draftReply, reviewSettings, saveReviewSettings } from './service.js';

export const PROVIDER = 'google_places';
const json = (v, d = {}) => (v == null ? d : typeof v === 'string' ? JSON.parse(v) : v);
const demoAllowed = () => env.DEMO_MODE !== 'off';
const rowFor = (wsId) =>
  db('integrations').where({ workspace_id: wsId, provider: PROVIDER }).first();
const gbpConnected = async (wsId) =>
  Boolean(
    await db('integrations')
      .where({ workspace_id: wsId, provider: 'google_business' })
      .whereNot('status', 'disconnected')
      .first('id'),
  );

/** Links Google gives every listing: the reviews panel (owners reply there) and "write a review". */
export const reviewsUrl = (placeId) =>
  `https://search.google.com/local/reviews?placeid=${encodeURIComponent(placeId)}`;
export const writeReviewUrl = (placeId) =>
  `https://search.google.com/local/writereview?placeid=${encodeURIComponent(placeId)}`;

export async function placesAvailable() {
  const cfg = (await getSetting('integrations')).googlePlaces ?? {};
  return Boolean(cfg.enabled !== false && (await placesKey()));
}

export function publicPlaces(row) {
  if (!row || row.status === 'disconnected') return null;
  const c = json(row.config);
  return {
    status: row.status,
    demo: Boolean(c.demo),
    place: c.place
      ? {
          ...c.place,
          reviewsUrl: reviewsUrl(c.place.id),
          writeReviewUrl: writeReviewUrl(c.place.id),
        }
      : null,
    imported: c.importedTotal ?? 0,
    lastError: row.last_error,
    lastSyncedAt: row.last_synced_at,
  };
}

export async function placesOverview(ws) {
  return {
    available: await placesAvailable(),
    demo: demoAllowed(),
    businessProfile: await gbpConnected(ws.id),
    integration: publicPlaces(await rowFor(ws.id)),
  };
}

async function driverFor({ demo }) {
  if (!demo && !(await placesAvailable()))
    throw new AppError(
      'PLACES_OFF',
      'Google review import isn’t set up on this platform yet.',
      409,
    );
  return placesDriver({ demo });
}

/**
 * Google refused a Places call: say why instead of a bare 500. The usual causes are "Places API (New)"
 * not enabled in the key's project, the key restricted to the old Places API, or no billing account.
 */
export function placesProblem(err) {
  if (err instanceof AppError) return err;
  const msg = String(err?.message ?? '').replace(/^\d{3}\s*/, '');
  const status = err?.status;
  let hint = 'Please try again in a minute.';
  if (/billing/i.test(msg)) hint = 'The Google Cloud project needs a billing account.';
  else if (/not been used|disabled|SERVICE_DISABLED/i.test(msg))
    hint = 'Enable “Places API (New)” in the Google Cloud project that owns the key.';
  else if (/blocked|referer|API_KEY_SERVICE_BLOCKED|restrict/i.test(msg))
    hint = 'Allow “Places API (New)” in the key’s API restrictions.';
  else if (/key not valid|API_KEY_INVALID/i.test(msg)) hint = 'The Places API key isn’t valid.';
  logger.warn({ status, err: msg }, 'google places refused');
  return new AppError(
    'PLACES_REFUSED',
    `Google refused the request${msg ? `: ${msg.slice(0, 200)}` : ''}. ${hint}`,
    status && status >= 400 && status < 500 ? 422 : 502,
  );
}

/** Find the business on Google. Demo Mode (no key) returns a pretend listing. */
export async function searchPlaces(ws, query) {
  const demo = !(await placesAvailable());
  if (demo && !demoAllowed())
    throw new AppError(
      'PLACES_OFF',
      'Google review import isn’t set up on this platform yet.',
      409,
    );
  const driver = await driverFor({ demo });
  try {
    return { demo, places: await driver.search(query) };
  } catch (err) {
    throw placesProblem(err);
  }
}

/** Pick the listing; the first check runs straight away. */
export async function connectPlace(ws, { placeId, demo = false }) {
  if (await gbpConnected(ws.id))
    throw new AppError(
      'GBP_CONNECTED',
      'Your Google Business Profile is connected, so reviews already come in from there.',
      409,
    );
  if (demo && !demoAllowed()) throw new AppError('DEMO_OFF', 'Demo Mode is off.', 409);
  const driver = await driverFor({ demo });
  const d = await driver.details(placeId).catch((err) => {
    throw placesProblem(err);
  });
  if (!d?.id) throw new AppError('NOT_FOUND', 'Google didn’t find that listing.', 404);
  const place = {
    id: d.id,
    name: d.name,
    address: d.address,
    rating: d.rating,
    total: d.total,
    mapsUrl: d.mapsUrl,
  };
  const row = {
    status: 'connected',
    last_error: null,
    config: JSON.stringify({ demo, place, importedTotal: 0 }),
  };
  const existing = await rowFor(ws.id);
  if (existing) await db('integrations').where({ id: existing.id }).update(row);
  else await db('integrations').insert({ workspace_id: ws.id, provider: PROVIDER, ...row });
  // Review requests need a Google link: fill it in when the owner hasn't.
  if (!reviewSettings(ws).links.google)
    await saveReviewSettings(ws, { links: { google: writeReviewUrl(d.id) } });
  const fresh = await rowFor(ws.id);
  await syncPlaces(fresh).catch((err) => logger.warn({ err: err.message }, 'places sync failed'));
  return publicPlaces(await rowFor(ws.id));
}

export async function disconnectPlaces(ws) {
  const row = await rowFor(ws.id);
  if (row) await db('integrations').where({ id: row.id }).update({ status: 'disconnected' });
}

export async function syncPlacesNow(ws) {
  const row = await rowFor(ws.id);
  if (!row || row.status === 'disconnected')
    throw new AppError('NOT_CONNECTED', 'Choose your Google listing first.', 409);
  await syncPlaces(row);
  return publicPlaces(await rowFor(ws.id));
}

/** Store new reviews with an AI draft; tell the owner about low ones. */
export async function syncPlaces(row) {
  const ws = await db('workspaces').where({ id: row.workspace_id }).whereNull('deleted_at').first();
  const config = json(row.config);
  if (!ws || !config.place) return { imported: 0 };
  if (await gbpConnected(ws.id)) return { imported: 0, skipped: 'business_profile' };
  let d;
  try {
    d = await (await driverFor({ demo: Boolean(config.demo) })).details(config.place.id);
  } catch (err) {
    await db('integrations')
      .where({ id: row.id })
      .update({
        status: 'error',
        last_error: String(err.message).slice(0, 500),
        last_synced_at: new Date(),
      });
    throw err;
  }
  let imported = 0;
  const lowOnes = [];
  for (const r of d.reviews ?? []) {
    if (!r.id) continue;
    const exists = await db('reviews')
      .where({ workspace_id: ws.id, source: 'google', external_id: String(r.id).slice(0, 255) })
      .first('id');
    if (exists) continue;
    const review = {
      public_id: newPublicId(),
      workspace_id: ws.id,
      source: 'google',
      external_id: String(r.id).slice(0, 255),
      author: r.author ? String(r.author).slice(0, 120) : null,
      rating: Math.min(5, Math.max(1, Math.round(r.rating) || 1)),
      body: r.body || null,
      url: (r.url || reviewsUrl(config.place.id)).slice(0, 1000),
      posted_at: new Date(r.postedAt ?? Date.now()),
    };
    review.reply_draft = await draftReply(ws, review).catch(() => null);
    await db('reviews').insert(review);
    imported += 1;
    if (review.rating <= 3) lowOnes.push(review);
  }
  for (const r of lowOnes)
    await notifyWorkspace(ws.id, ['owner', 'admin'], {
      type: 'review_new',
      title: `New ${r.rating}★ Google review${r.author ? ` from ${r.author}` : ''}`,
      body: `${String(r.body ?? '').slice(0, 140)} A reply is drafted: copy it and answer on Google.`,
      link: `/app/w/${ws.public_id}/reviews`,
    });
  await db('integrations')
    .where({ id: row.id })
    .update({
      status: 'connected',
      last_error: null,
      last_synced_at: new Date(),
      config: JSON.stringify({
        ...config,
        place: {
          ...config.place,
          rating: d.rating ?? config.place.rating,
          total: d.total ?? config.place.total,
        },
        importedTotal: (config.importedTotal ?? 0) + imported,
      }),
    });
  return { imported };
}

registerJob('reviews.places.sync', async ({ id }) => {
  const row = await db('integrations').where({ id, provider: PROVIDER }).first();
  if (!row || row.status === 'disconnected') return;
  await syncPlaces(row);
});

registerJob('reviews.places.tick', async () => {
  const hours = (await getSetting('integrations')).googlePlaces?.syncHours ?? 24;
  const due = new Date(Date.now() - hours * 3600e3);
  const rows = await db('integrations')
    .where({ provider: PROVIDER })
    .whereNot({ status: 'disconnected' })
    .where((q) => q.whereNull('last_synced_at').orWhere('last_synced_at', '<', due))
    .limit(500)
    .select('id');
  for (const r of rows)
    await enqueue(
      'reviews.places.sync',
      { id: r.id },
      { uniqueKey: `places:${r.id}:${Math.floor(Date.now() / 3600e3)}` },
    );
});
