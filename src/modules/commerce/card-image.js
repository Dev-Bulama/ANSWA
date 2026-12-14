/**
 * Product photos for chat cards (D-137). WhatsApp, Messenger and Telegram download a card's
 * image from a public link and quietly drop the whole message when the file is WebP, HEIC,
 * PNG with odd colour profiles, or bigger than they like. Cards therefore link to
 * /pc/<product>.<version>.<sig>.jpg: the product's first photo turned into a small JPEG.
 * The link is signed (no listing of products) and changes when the photo changes (no stale
 * caches on the provider side). Conversions are cached in memory for an hour.
 */
import sharp from 'sharp';
import { db } from '../../db/knex.js';
import { env } from '../../config/env.js';
import { hmac, safeEqual, sha256 } from '../../lib/crypto.js';
import { readStored } from '../../adapters/storage/index.js';
import { safeFetch } from '../../lib/ssrf.js';

const json = (v) => (typeof v === 'string' ? JSON.parse(v) : (v ?? null));
const secret = () => `card-image:${env.SESSION_SECRET || 'dev-insecure-session-secret'}`;
const refKey = (ref) => ref?.storageKey ?? ref?.url ?? null;

/** Short fingerprint of the photo, so a new photo gets a new link. */
const versionOf = (ref) => sha256(String(refKey(ref))).slice(0, 10);
const sign = (id, v) => hmac(secret(), `${id}.${v}`).slice(0, 20);

/**
 * Public JPEG link for a product's first photo, or null when it has none.
 * @param {{ id: string, imageRefs?: any[] }} p serialized product
 */
export function cardImagePath(p) {
  const ref = (p.imageRefs ?? [])[0];
  if (!refKey(ref)) return null;
  const v = versionOf(ref);
  return `/pc/${p.id}.${v}.${sign(p.id, v)}.jpg`;
}

const cache = new Map();
const TTL = 3600_000;
const MAX = 60;

function remember(key, buf) {
  if (cache.size >= MAX) cache.delete(cache.keys().next().value);
  cache.set(key, { buf, at: Date.now() });
}

/** Turn any image into a JPEG WhatsApp accepts (≤ 1024 px, well under 5 MB). */
export function toCardJpeg(data) {
  return sharp(data, { failOn: 'none' })
    .rotate()
    .flatten({ background: '#ffffff' })
    .resize({ width: 1024, height: 1024, fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality: 82, mozjpeg: true })
    .toBuffer();
}

/** The JPEG for a /pc/ file name, or null (bad signature, product gone, photo changed). */
export async function cardImage(file) {
  const m = /^([0-9A-Za-z]{10,40})\.([0-9a-f]{10})\.([0-9a-f]{20})\.jpg$/.exec(String(file));
  if (!m) return null;
  const [, id, v, sig] = m;
  if (!safeEqual(sig, sign(id, v))) return null;
  const hit = cache.get(file);
  if (hit && Date.now() - hit.at < TTL) return hit.buf;
  const p = await db('products')
    .where({ public_id: id, status: 'active' })
    .whereNull('deleted_at')
    .first('images');
  const ref = (json(p?.images) ?? [])[0];
  if (!refKey(ref) || versionOf(ref) !== v) return null;
  let data = null;
  if (ref.storageKey) data = await readStored(ref.storageKey);
  else {
    const r = await safeFetch(ref.url, { timeoutMs: 10_000, maxBytes: 15 * 1024 * 1024 });
    if (r.status >= 200 && r.status < 300 && !r.truncated) data = r.body;
  }
  if (!data) return null;
  const buf = await toCardJpeg(data);
  remember(file, buf);
  return buf;
}

/** GET /pc/:file (public, no session): the card photo providers download. */
export function registerCardImages(router) {
  router.get('/pc/:file', async (req, res, next) => {
    try {
      const data = await cardImage(req.params.file);
      if (!data) return next();
      res.set('Content-Type', 'image/jpeg');
      res.set('Cache-Control', 'public, max-age=86400');
      res.set('X-Content-Type-Options', 'nosniff');
      res.send(data);
    } catch (err) {
      next(err);
    }
  });
}
