/**
 * Product photos for chat cards (D-137). WhatsApp, Messenger and Telegram download a card's
 * image from a public link and quietly drop the whole message when the file is WebP, HEIC,
 * PNG with odd colour profiles, or bigger than they like. Cards therefore link to
 * /pc/<product>.<version>.<sig>.jpg: the product's first photo turned into a small JPEG.
 * The link is signed (no listing of products) and changes when the photo changes (no stale
 * caches on the provider side). Rendered once per photo (on save, or while the answer is being
 * sent), kept on local disk and in memory.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { db } from '../../db/knex.js';
import { env } from '../../config/env.js';
import { hmac, safeEqual, sha256 } from '../../lib/crypto.js';
import { readStored, localDriver } from '../../adapters/storage/index.js';
import { on } from '../../lib/events.js';
import { enqueue } from '../../jobs/queue.js';
import { registerJob } from '../../jobs/registry.js';
import { safeFetch } from '../../lib/ssrf.js';

const json = (v) => (typeof v === 'string' ? JSON.parse(v) : (v ?? null));
const secret = () => `card-image:${env.SESSION_SECRET || 'dev-insecure-session-secret'}`;
const PUBLIC_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../../public');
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

/**
 * Turn any image into a JPEG WhatsApp accepts and fetches fast: ≤ 800 px (cards show it small),
 * typically 40–90 KB.
 */
export function toCardJpeg(data) {
  return sharp(data, { failOn: 'none' })
    .rotate()
    .flatten({ background: '#ffffff' })
    .resize({ width: 800, height: 800, fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality: 78, mozjpeg: true })
    .toBuffer();
}

const parseFile = (file) => {
  const m = /^([0-9A-Za-z]{10,40})\.([0-9a-f]{10})\.([0-9a-f]{20})\.jpg$/.exec(String(file));
  return m ? { id: m[1], v: m[2], sig: m[3] } : null;
};
// Rendered photos live on local disk: a cache we can always rebuild, and the fastest read.
const diskKey = (id, v) => `card-images/${id}-${v}.jpg`;
const pending = new Map();

/** Render (or load) the JPEG for a product photo version, once per process at a time. */
async function render(id, v) {
  const disk = await localDriver()
    .get(diskKey(id, v))
    .catch(() => null);
  if (disk) return disk;
  const p = await db('products')
    .where({ public_id: id, status: 'active' })
    .whereNull('deleted_at')
    .first('images');
  const ref = (json(p?.images) ?? [])[0];
  if (!refKey(ref) || versionOf(ref) !== v) return null;
  let data = null;
  if (ref.storageKey) data = await readStored(ref.storageKey);
  else if (/^\/img\/[\w/.-]+$/.test(ref.url) && !ref.url.includes('..'))
    // Our own pictures (sample products, D-201): read from disk, never over the network.
    data = await fs.readFile(path.join(PUBLIC_DIR, ref.url)).catch(() => null);
  else {
    const r = await safeFetch(ref.url, { timeoutMs: 10_000, maxBytes: 15 * 1024 * 1024 });
    if (r.status >= 200 && r.status < 300 && !r.truncated) data = r.body;
  }
  if (!data) return null;
  const buf = await toCardJpeg(data);
  await localDriver()
    .put(diskKey(id, v), buf)
    .catch(() => {});
  return buf;
}

async function load(id, v, key) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL) return hit.buf;
  if (!pending.has(key))
    pending.set(
      key,
      render(id, v).finally(() => pending.delete(key)),
    );
  const buf = await pending.get(key);
  if (buf) remember(key, buf);
  return buf;
}

/** The JPEG for a /pc/ file name, or null (bad signature, product gone, photo changed). */
export async function cardImage(file) {
  const f = parseFile(file);
  if (!f || !safeEqual(f.sig, sign(f.id, f.v))) return null;
  return load(f.id, f.v, `${f.id}.${f.v}`);
}

/**
 * Have the card photos ready before the provider asks for them (D-137): WhatsApp fetches the
 * photo while delivering, so a slow first render delays the card. Never throws.
 * @param {string[]} urls card image links (only our /pc/ links are warmed)
 */
export async function warmCardImages(urls) {
  await Promise.allSettled(
    urls
      .map((u) => /\/pc\/([^/?#]+)$/.exec(String(u ?? ''))?.[1])
      .filter(Boolean)
      .map((file) => cardImage(file)),
  );
}

/** Render a product's card photo as soon as it is saved, so the first card is quick too. */
export async function warmProduct(productId) {
  const p = await db('products').where({ id: productId }).first('public_id', 'images');
  if (!p) return;
  const path = cardImagePath({ id: p.public_id, imageRefs: json(p.images) ?? [] });
  if (path) await warmCardImages([path]);
}

registerJob('commerce.card_image', ({ productId }) => warmProduct(productId));
for (const ev of ['product.created', 'product.updated'])
  on(ev, ({ workspaceId, productId }) =>
    enqueue('commerce.card_image', { productId }, { workspaceId }).catch(() => {}),
  );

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
