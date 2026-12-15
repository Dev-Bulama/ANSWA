/**
 * WhatsApp catalogue (D-143). The business keeps its products here; Meta's catalogue mirrors them:
 *   - feed: /s/:slug/catalog.csv is a Meta catalogue data feed (id, title, description,
 *     availability, condition, price, link, image_link, brand). In Commerce Manager the business adds
 *     it once as a scheduled data feed, so Meta re-reads it daily: no Meta catalogue permissions
 *     needed on our side, and it works whatever WhatsApp provider the number uses;
 *   - the WhatsApp channel stores the catalogue id (`channels.config.catalogId`) after the business
 *     connects that catalogue to its WhatsApp number;
 *   - product answers then go out as WhatsApp product / product-list messages (the customer browses
 *     and builds a cart inside WhatsApp), with the normal product cards as the fallback;
 *   - a cart sent from WhatsApp (`order` message) becomes our cart, and the customer gets the
 *     checkout link straight away.
 * The retailer id is the product's SKU when it has one, else its public id (variants: their SKU).
 */
import { db } from '../../db/knex.js';
import { env } from '../../config/env.js';
import { AppError, notFound } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import * as catalog from './catalog.js';
import { cardImagePath } from './card-image.js';
import { commerceSettings } from './settings.js';
import { cartForConversation, setItem } from './cart.js';

const json = (v, d = null) => (v == null ? d : typeof v === 'string' ? JSON.parse(v) : v);
const base = () => env.APP_URL.replace(/\/$/, '');
/** Providers that pass Cloud API product messages through unchanged. */
export const CATALOG_PROVIDERS = ['meta', 'dialog360', 'gupshup_partner', 'demo'];

export const retailerId = (p) => String(p.sku || p.public_id).slice(0, 100);

const csvCell = (v) => {
  const s = String(v ?? '').replace(/\r?\n/g, ' ');
  return /[",]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const decimals = (cur) => (['JPY', 'KRW', 'XOF', 'XAF', 'UGX', 'RWF'].includes(cur) ? 0 : 2);
export const feedPrice = (minor, cur = 'NGN') =>
  `${(Number(minor) / 10 ** decimals(cur)).toFixed(decimals(cur))} ${cur}`;

/** Meta catalogue data feed for a workspace's active products. */
export async function catalogCsv(ws) {
  const rows = await db('products')
    .where({ workspace_id: ws.id, status: 'active' })
    .whereNull('deleted_at')
    .whereNot('kind', 'utility')
    .orderBy('id')
    .limit(5000);
  const products = await catalog.hydrate(rows);
  const head = [
    'id',
    'title',
    'description',
    'availability',
    'condition',
    'price',
    'link',
    'image_link',
    'brand',
  ];
  const lines = [head.join(',')];
  for (const p of products) {
    const row = rows.find((r) => r.public_id === p.id);
    const img = cardImagePath(p);
    if (!img) continue; // Meta rejects items without a photo
    const inStock = p.stockTotal == null || p.stockTotal > 0;
    lines.push(
      [
        retailerId(row),
        p.name.slice(0, 150),
        String(row.description || p.name).slice(0, 5000),
        inStock ? 'in stock' : 'out of stock',
        'new',
        feedPrice(row.price, row.currency),
        `${base()}/s/${ws.slug}?p=${p.id}`,
        `${base()}${img}`,
        ws.name.slice(0, 100),
      ]
        .map(csvCell)
        .join(','),
    );
  }
  return `${lines.join('\n')}\n`;
}

export function catalogOf(channel) {
  const c = json(channel?.config, {}) ?? {};
  return channel?.type === 'whatsapp' &&
    CATALOG_PROVIDERS.includes(channel.provider) &&
    c.catalogId &&
    c.catalogMessages !== false
    ? String(c.catalogId)
    : null;
}

/** Save the Meta catalogue id on a WhatsApp channel (null to stop using it). */
export async function setChannelCatalog(
  ws,
  channelPublicId,
  { catalogId, catalogMessages = true },
) {
  const ch = await db('channels')
    .where({ workspace_id: ws.id, public_id: String(channelPublicId) })
    .whereNot('status', 'disconnected')
    .first();
  if (!ch) throw notFound('Channel');
  if (ch.type !== 'whatsapp')
    throw new AppError('NOT_WHATSAPP', 'Catalogues are for WhatsApp numbers.', 422);
  if (catalogId && !CATALOG_PROVIDERS.includes(ch.provider))
    throw new AppError(
      'NO_CATALOG',
      'This WhatsApp connection can’t send catalogue messages. Product cards are used instead.',
      422,
    );
  const config = { ...(json(ch.config, {}) ?? {}), catalogId: catalogId || null, catalogMessages };
  await db('channels')
    .where({ id: ch.id })
    .update({ config: JSON.stringify(config) });
  return {
    catalogId: config.catalogId,
    catalogMessages,
    feedUrl: `${base()}/s/${ws.slug}/catalog.csv`,
  };
}

export async function catalogInfo(ws, channel) {
  const c = json(channel.config, {}) ?? {};
  return {
    supported: CATALOG_PROVIDERS.includes(channel.provider),
    catalogId: c.catalogId ?? null,
    catalogMessages: c.catalogMessages !== false,
    feedUrl: `${base()}/s/${ws.slug}/catalog.csv`,
    shopOn: commerceSettings(ws).enabled,
  };
}

/** Retailer ids for product cards (product public ids), in the same order; unknown ones dropped. */
export async function retailerIdsFor(workspaceId, productPublicIds) {
  if (!productPublicIds.length) return [];
  const rows = await db('products')
    .where({ workspace_id: workspaceId })
    .whereIn('public_id', productPublicIds)
    .select('public_id', 'sku');
  const by = new Map(rows.map((r) => [r.public_id, retailerId(r)]));
  return productPublicIds.map((id) => by.get(id)).filter(Boolean);
}

/** Find our product (and variant) for a retailer id. */
async function byRetailerId(workspaceId, rid) {
  const v = await db('product_variants')
    .join('products', 'products.id', 'product_variants.product_id')
    .where({ 'products.workspace_id': workspaceId, 'product_variants.sku': rid })
    .whereNull('products.deleted_at')
    .first('products.public_id as productId', 'product_variants.public_id as variantId');
  if (v) return v;
  const p = await db('products')
    .where({ workspace_id: workspaceId })
    .whereNull('deleted_at')
    .where((q) => q.where({ sku: rid }).orWhere({ public_id: rid }))
    .first('public_id');
  return p ? { productId: p.public_id, variantId: null } : null;
}

/**
 * A WhatsApp cart: put the items in the conversation's cart. Returns { added, missing } so the
 * caller can go straight to checkout.
 */
export async function orderFromWhatsApp(conv, order) {
  let cart = await cartForConversation(conv, 'whatsapp');
  // A new WhatsApp cart replaces whatever was in the chat cart.
  if ((json(cart.items, []) ?? []).length)
    await db('carts').where({ id: cart.id }).update({ items: '[]' });
  cart = await db('carts').where({ id: cart.id }).first();
  const missing = [];
  let added = 0;
  for (const it of order.items ?? []) {
    const ref = await byRetailerId(conv.workspace_id, it.retailerId);
    if (!ref) {
      missing.push(it.retailerId);
      continue;
    }
    try {
      cart = await setItem(cart, { ...ref, qty: Math.max(1, Math.min(99, it.qty)), add: true });
      added += 1;
    } catch (err) {
      logger.info({ err: err.message, rid: it.retailerId }, 'whatsapp order item skipped');
      missing.push(it.retailerId);
    }
  }
  return { added, missing };
}
