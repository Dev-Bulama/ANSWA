/**
 * Carts: one open cart per conversation (chat) or per browser (hosted shop),
 * addressed by a random token in checkout links. Totals apply the coupon and
 * the delivery zone; stock is checked here and reserved when the order is placed.
 */
import crypto from 'node:crypto';
import { db } from '../../db/knex.js';
import { AppError, notFound } from '../../lib/errors.js';
import { newPublicId } from '../../lib/ids.js';
import { formatMoney } from '../../lib/money.js';
import { scoped } from '../../lib/tenantRepo.js';
import { buyAction, hydrate, imageUrls, lineKind, unlimitedStock } from './catalog.js';
import { commerceSettings } from './settings.js';
import { lineName, validateInputs } from './utility.js';

const json = (v) => (typeof v === 'string' ? JSON.parse(v) : (v ?? null));
export const newToken = () => crypto.randomBytes(18).toString('base64url');

export async function cartByToken(token) {
  const cart = await db('carts')
    .where({ token: String(token) })
    .first();
  if (!cart) throw notFound('Cart');
  return cart;
}

/** The open cart for a conversation (created on demand). */
export async function cartForConversation(conv, channel) {
  const existing = await db('carts')
    .where({ conversation_id: conv.id, status: 'open' })
    .orderBy('id', 'desc')
    .first();
  if (existing) return existing;
  return createCart(conv.workspace_id, {
    conversationId: conv.id,
    contactId: conv.contact_id,
    channel,
  });
}

export async function createCart(
  workspaceId,
  { conversationId = null, contactId = null, channel = 'shop' } = {},
) {
  const row = {
    public_id: newPublicId(),
    workspace_id: workspaceId,
    conversation_id: conversationId,
    contact_id: contactId,
    token: newToken(),
    channel,
    items: JSON.stringify([]),
  };
  await db('carts').insert(row);
  return db('carts').where({ token: row.token }).first();
}

async function loadLine(workspaceId, productPublicId, variantPublicId) {
  const p = await db('products')
    .where({ workspace_id: workspaceId, public_id: productPublicId, status: 'active' })
    .whereNull('deleted_at')
    .first();
  if (!p) throw new AppError('PRODUCT_UNAVAILABLE', 'That product isn’t available any more.', 422);
  let v = null;
  if (variantPublicId) {
    v = await db('product_variants')
      .where({ product_id: p.id, public_id: variantPublicId })
      .first();
    if (!v) throw new AppError('PRODUCT_UNAVAILABLE', 'That option isn’t available any more.', 422);
  }
  return { p, v };
}

/**
 * Add (or change) a line. qty 0 removes it. Checks stock.
 * Utility products (D-110) take `inputs` ({account, meterType, amount}) and always add their own line
 * (one purchase each); remove one with its `key` and qty 0.
 */
export async function setItem(
  cart,
  { productId, variantId = null, qty, add = false, inputs = null, key = null },
) {
  if (cart.status !== 'open')
    throw new AppError('CART_CLOSED', 'This cart was already checked out.', 409);
  if (key && Number(qty) === 0) {
    const items = (json(cart.items) ?? []).filter((x) => x.key !== key);
    await db('carts')
      .where({ id: cart.id })
      .update({ items: JSON.stringify(items), last_activity_at: new Date() });
    return db('carts').where({ id: cart.id }).first();
  }
  const { p, v } = await loadLine(cart.workspace_id, productId, variantId);
  const variants = await db('product_variants')
    .where({ product_id: p.id })
    .count({ n: '*' })
    .first();
  if (!variantId && Number(variants.n) > 0)
    throw new AppError('CHOOSE_OPTION', `Choose an option for ${p.name} first.`, 422);
  if (Number(qty) > 0 && p.kind !== 'utility') {
    const [full] = await hydrate([p]);
    if (buyAction(full) !== 'cart')
      throw new AppError(
        'NOT_FOR_CART',
        `${p.name} isn’t bought online: ask us about it and we’ll help.`,
        422,
      );
  }
  const items = json(cart.items) ?? [];
  if (p.kind === 'utility') {
    if (!Number(qty)) return cart;
    const utility = validateInputs(p, v, inputs ?? {});
    items.push({
      productId,
      variantId: variantId ?? null,
      qty: 1,
      key: crypto.randomBytes(6).toString('hex'),
      utility,
    });
    await db('carts')
      .where({ id: cart.id })
      .update({ items: JSON.stringify(items), last_activity_at: new Date() });
    return db('carts').where({ id: cart.id }).first();
  }
  const i = items.findIndex(
    (x) => x.productId === productId && (x.variantId ?? null) === (variantId ?? null),
  );
  const next = Math.max(0, Math.min(999, (add && i >= 0 ? items[i].qty : 0) + Number(qty)));
  const left =
    p.track_stock && !unlimitedStock(v) ? (v ? (v.stock ?? 0) : (p.stock ?? 0)) : Infinity;
  if (next > left)
    throw new AppError(
      'OUT_OF_STOCK',
      left > 0 ? `Only ${left} of ${p.name} left.` : `${p.name} is out of stock.`,
      422,
      { cta: ['restock'] },
    );
  if (i >= 0) {
    if (next === 0) items.splice(i, 1);
    else items[i].qty = next;
  } else if (next > 0) items.push({ productId, variantId: variantId ?? null, qty: next });
  await db('carts')
    .where({ id: cart.id })
    .update({ items: JSON.stringify(items), last_activity_at: new Date() });
  return db('carts').where({ id: cart.id }).first();
}

export async function applyCoupon(cart, code) {
  const ws = await db('workspaces').where({ id: cart.workspace_id }).first();
  if (code) {
    const t = await totals(ws, { ...cart, coupon_code: code });
    if (t.couponError) throw new AppError('COUPON_INVALID', t.couponError, 422);
  }
  await db('carts')
    .where({ id: cart.id })
    .update({
      coupon_code: code ? String(code).toUpperCase() : null,
      last_activity_at: new Date(),
    });
  return db('carts').where({ id: cart.id }).first();
}

/**
 * Price a cart. Options: fulfilment ('delivery'|'pickup'), zoneId (public id).
 * Returns lines, subtotal, discount, deliveryFee, total (minor units) and labels.
 */
export async function totals(ws, cart, { fulfilment = 'delivery', zoneId = null } = {}) {
  const repo = scoped(db, Number(ws.id));
  const items = json(cart.items) ?? [];
  const lines = [];
  const warnings = [];
  let currency = ws.currency ?? 'NGN';
  for (const it of items) {
    const p = await repo
      .table('products')
      .where({ public_id: it.productId })
      .whereNull('deleted_at')
      .first();
    if (!p || p.status !== 'active') {
      warnings.push('An item in your cart is no longer available and was left out.');
      continue;
    }
    const v = it.variantId
      ? await repo
          .table('product_variants')
          .where({ public_id: it.variantId, product_id: p.id })
          .first()
      : null;
    const u = p.kind === 'utility' ? it.utility : null;
    if (p.kind === 'utility' && !u) continue; // added before it became a utility
    const unit = u ? u.amount + u.fee : Number(v?.price ?? p.price);
    currency = p.currency;
    const kind = lineKind(p, v);
    const left = p.track_stock && !unlimitedStock(v) ? (v ? (v.stock ?? 0) : (p.stock ?? 0)) : null;
    if (left != null && it.qty > left)
      warnings.push(left > 0 ? `Only ${left} of ${p.name} left.` : `${p.name} is out of stock.`);
    lines.push({
      productId: p.public_id,
      variantId: v?.public_id ?? null,
      name: u ? lineName(p, v, u) : v ? `${p.name} (${v.name})` : p.name,
      image: imageUrls(p.images)[0] ?? null,
      qty: it.qty,
      unit,
      total: unit * it.qty,
      unitLabel: formatMoney(unit, p.currency),
      totalLabel: formatMoney(unit * it.qty, p.currency),
      available: left,
      kind,
      key: it.key ?? null,
      utility: u,
      feeLabel: u?.fee ? formatMoney(u.fee, p.currency) : null,
    });
  }
  const subtotal = lines.reduce((a, l) => a + l.total, 0);
  const settings = commerceSettings(ws);
  const needsDelivery = lines.some((l) => l.kind === 'physical');
  const hasUtility = lines.some((l) => l.kind === 'utility');

  // Delivery
  let zone = null;
  let deliveryFee = 0;
  if (needsDelivery && fulfilment === 'delivery') {
    if (zoneId)
      zone = await repo.table('delivery_zones').where({ public_id: zoneId, active: true }).first();
    if (zone)
      deliveryFee =
        zone.free_over != null && subtotal >= Number(zone.free_over) ? 0 : Number(zone.fee);
  }

  // Coupon
  let discount = 0;
  let couponError = null;
  let coupon = null;
  if (cart.coupon_code) {
    coupon = await repo
      .table('coupons')
      .where({ code: String(cart.coupon_code).toUpperCase() })
      .first();
    const now = new Date();
    if (!coupon || !coupon.active) couponError = 'That code isn’t valid.';
    else if (coupon.starts_at && new Date(coupon.starts_at) > now)
      couponError = 'That code isn’t active yet.';
    else if (coupon.expires_at && new Date(coupon.expires_at) < now)
      couponError = 'That code has expired.';
    else if (coupon.max_uses != null && coupon.used >= coupon.max_uses)
      couponError = 'That code has been used up.';
    else if (subtotal < Number(coupon.min_order))
      couponError = `Spend at least ${formatMoney(coupon.min_order, currency)} to use this code.`;
    else if (coupon.type === 'percent')
      discount = Math.round((subtotal * Math.min(100, Number(coupon.value))) / 100);
    else if (coupon.type === 'fixed') discount = Math.min(subtotal, Number(coupon.value));
    else if (coupon.type === 'free_delivery') {
      discount = deliveryFee;
    }
    if (couponError) coupon = null;
  }
  const total = Math.max(0, subtotal - discount + deliveryFee);
  return {
    lines,
    count: lines.reduce((a, l) => a + l.qty, 0),
    subtotal,
    discount,
    deliveryFee,
    total,
    currency,
    labels: {
      subtotal: formatMoney(subtotal, currency),
      discount: formatMoney(discount, currency),
      deliveryFee: formatMoney(deliveryFee, currency),
      total: formatMoney(total, currency),
    },
    couponCode: coupon ? coupon.code : null,
    couponError,
    needsDelivery,
    hasUtility,
    zone: zone ? { id: zone.public_id, name: zone.name, eta: zone.eta } : null,
    minOrderError:
      settings.minOrder && subtotal < settings.minOrder
        ? `The minimum order is ${formatMoney(settings.minOrder, currency)}.`
        : null,
    warnings,
  };
}

/** Short text summary for chat replies. */
export function cartSummaryText(t) {
  if (!t.lines.length) return 'Your cart is empty.';
  return [
    ...t.lines.map((l) => `• ${l.qty} × ${l.name}: ${l.totalLabel}`),
    `Subtotal: ${t.labels.subtotal}`,
  ].join('\n');
}
