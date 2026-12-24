/**
 * Product reviews from verified buyers (D-200). A buyer reviews each product of a paid order from the order
 * page (/o/:token); the store's product page shows the published ones with the average. The owner can hide
 * a review or reply from Reviews → Products. With "approve first" on, new reviews wait as `pending`.
 */
import { z } from 'zod';
import { db } from '../../db/knex.js';
import { AppError } from '../../lib/errors.js';
import { newPublicId } from '../../lib/ids.js';
import { emit } from '../../lib/events.js';
import { commerceSettings } from './settings.js';

export const reviewInput = z.object({
  productId: z.string().min(1).max(26),
  rating: z.coerce.number().int().min(1).max(5),
  body: z.string().trim().max(2000).optional().default(''),
  name: z.string().trim().max(60).optional().default(''),
});

export function reviewSettings(ws) {
  return { enabled: true, approve: false, ...(commerceSettings(ws).productReviews ?? {}) };
}

/** Only paid orders that weren't cancelled or refunded can be reviewed. */
export function canReview(ws, o) {
  return (
    reviewSettings(ws).enabled &&
    o.payment_status === 'paid' &&
    !['cancelled', 'refunded'].includes(o.status)
  );
}

/** "Ada Okafor" → "Ada O." (never the full surname or a phone number). */
export function displayName(raw) {
  const parts = String(raw ?? '')
    .replace(/[\d+@]/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (!parts.length) return 'Verified buyer';
  const first = parts[0].slice(0, 30);
  return parts.length > 1 ? `${first} ${parts.at(-1)[0].toUpperCase()}.` : first;
}

/** The products of an order the buyer can review, each with their review so far. */
export async function reviewableItems(o) {
  const rows = await db('order_items as i')
    .join('products as p', 'p.id', 'i.product_id')
    .where('i.order_id', o.id)
    .whereNot('p.kind', 'utility')
    .select('p.id', 'p.public_id', 'p.name')
    .groupBy('p.id', 'p.public_id', 'p.name');
  if (!rows.length) return [];
  const mine = await db('product_reviews').where({ order_id: o.id });
  return rows.map((p) => {
    const r = mine.find((x) => Number(x.product_id) === Number(p.id));
    return {
      productId: p.public_id,
      name: p.name,
      review: r ? { rating: r.rating, body: r.body ?? '', status: r.status } : null,
    };
  });
}

/** Save (or update) the buyer's review of one product in their order. */
export async function submitReview(ws, o, input) {
  if (!canReview(ws, o))
    throw new AppError('CANNOT_REVIEW', 'You can review this order once it’s paid.', 422);
  const data = reviewInput.parse(input);
  const product = await db('order_items as i')
    .join('products as p', 'p.id', 'i.product_id')
    .where({ 'i.order_id': o.id, 'p.public_id': data.productId, 'p.workspace_id': ws.id })
    .whereNot('p.kind', 'utility')
    .first('p.id', 'p.name');
  if (!product) throw new AppError('NOT_IN_ORDER', 'That product isn’t in this order.', 422);
  const row = {
    rating: data.rating,
    body: data.body || null,
    name: displayName(data.name || o.customer_name),
    status: reviewSettings(ws).approve ? 'pending' : 'published',
    updated_at: new Date(),
  };
  const existing = await db('product_reviews')
    .where({ order_id: o.id, product_id: product.id })
    .first();
  if (existing) {
    await db('product_reviews')
      .where({ id: existing.id })
      // A review the owner hid stays hidden when the buyer edits it.
      .update({ ...row, status: existing.status === 'hidden' ? 'hidden' : row.status });
    return { updated: true, status: existing.status === 'hidden' ? 'hidden' : row.status };
  }
  await db('product_reviews').insert({
    ...row,
    public_id: newPublicId(),
    workspace_id: ws.id,
    product_id: product.id,
    order_id: o.id,
    contact_id: o.contact_id ?? null,
  });
  await emit('product_review.created', {
    workspaceId: ws.id,
    productId: product.id,
    rating: data.rating,
  }).catch(() => null);
  return { updated: false, status: row.status };
}

/** Average and count of published reviews per product id (db ids). */
export async function ratingsFor(productIds) {
  if (!productIds.length) return new Map();
  const rows = await db('product_reviews')
    .whereIn('product_id', productIds)
    .where('status', 'published')
    .groupBy('product_id')
    .select('product_id')
    .avg({ avg: 'rating' })
    .count({ n: '*' });
  return new Map(
    rows.map((r) => [
      Number(r.product_id),
      { average: Math.round(Number(r.avg) * 10) / 10, count: Number(r.n) },
    ]),
  );
}

/** What the product page shows: summary, star breakdown and the newest published reviews. */
export async function productReviews(productId, limit = 10) {
  const all = await db('product_reviews')
    .where({ product_id: productId, status: 'published' })
    .orderBy('created_at', 'desc');
  const count = all.length;
  const average = count
    ? Math.round((all.reduce((a, r) => a + r.rating, 0) / count) * 10) / 10
    : null;
  const breakdown = [5, 4, 3, 2, 1].map((stars) => ({
    stars,
    n: all.filter((r) => r.rating === stars).length,
  }));
  return {
    count,
    average,
    breakdown,
    reviews: all.slice(0, limit).map((r) => ({
      name: r.name,
      rating: r.rating,
      body: r.body,
      reply: r.reply,
      date: r.created_at,
    })),
  };
}

function serialize(r) {
  return {
    id: r.public_id,
    rating: r.rating,
    body: r.body,
    name: r.name,
    status: r.status,
    reply: r.reply,
    repliedAt: r.replied_at,
    createdAt: r.created_at,
    product: { id: r.product_public_id, name: r.product_name },
    order: { id: r.order_public_id, number: r.order_number },
  };
}

/** Dashboard list: newest first, optional status/product filters, plus counts. */
export async function listReviews(ws, { status, productId } = {}) {
  const base = () =>
    db('product_reviews as r')
      .join('products as p', 'p.id', 'r.product_id')
      .join('orders as o', 'o.id', 'r.order_id')
      .where('r.workspace_id', ws.id);
  const rows = await base()
    .modify((q) => status && q.where('r.status', status))
    .modify((q) => productId && q.where('p.public_id', productId))
    .orderBy('r.created_at', 'desc')
    .limit(200)
    .select(
      'r.*',
      'p.public_id as product_public_id',
      'p.name as product_name',
      'o.public_id as order_public_id',
      'o.number as order_number',
    );
  const counts = await base().groupBy('r.status').select('r.status').count({ n: '*' });
  const summary = await base()
    .where('r.status', 'published')
    .avg({ avg: 'r.rating' })
    .count({ n: '*' })
    .first();
  return {
    reviews: rows.map(serialize),
    counts: Object.fromEntries(counts.map((c) => [c.status, Number(c.n)])),
    average: summary?.n ? Math.round(Number(summary.avg) * 10) / 10 : null,
    published: Number(summary?.n ?? 0),
  };
}

/** Owner: publish, hide or reply. */
export async function updateReview(ws, publicId, patch) {
  const r = await db('product_reviews').where({ workspace_id: ws.id, public_id: publicId }).first();
  if (!r) throw new AppError('NOT_FOUND', 'Review not found', 404);
  const upd = { updated_at: new Date() };
  if (patch.status) upd.status = patch.status;
  if (patch.reply !== undefined) {
    upd.reply = patch.reply?.trim() || null;
    upd.replied_at = upd.reply ? new Date() : null;
  }
  await db('product_reviews').where({ id: r.id }).update(upd);
  const [row] = await db('product_reviews as r')
    .join('products as p', 'p.id', 'r.product_id')
    .join('orders as o', 'o.id', 'r.order_id')
    .where('r.id', r.id)
    .select(
      'r.*',
      'p.public_id as product_public_id',
      'p.name as product_name',
      'o.public_id as order_public_id',
      'o.number as order_number',
    );
  return serialize(row);
}
