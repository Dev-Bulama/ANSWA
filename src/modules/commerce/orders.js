/**
 * Orders: created from a cart at checkout, paid through the payments module,
 * moved through statuses by the team (each change can message the customer),
 * with a public status page and a PDF receipt.
 */
import { db } from '../../db/knex.js';
import { canReview, reviewableItems } from './reviews.js';
import { itemFileId, orderDownloads } from './downloads.js';
import { env } from '../../config/env.js';
import { AppError, notFound } from '../../lib/errors.js';
import { emit } from '../../lib/events.js';
import { enqueue } from '../../jobs/queue.js';
import { newPublicId } from '../../lib/ids.js';
import { formatMoney } from '../../lib/money.js';
import { brandedPdf, logoFromKey, PILL, pdfDay } from '../../lib/brandedPdf.js';
import { brandKit } from '../content/brandkit.js';
import { notifyWorkspace } from '../notifications/service.js';
import { registerPaymentHandler, startPayment, serializePayment } from '../payments/service.js';
import { adjustStock } from './catalog.js';
import { newToken, totals } from './cart.js';
import { commerceSettings } from './settings.js';
import { assertKitchenOpen, cleanTable, kitchenOf, readyText } from './kitchen.js';
import { messageCustomer, resolveCustomer } from './customers.js';

const json = (v) => (typeof v === 'string' ? JSON.parse(v) : (v ?? null));
const base = () => env.APP_URL.replace(/\/$/, '');
export const orderUrl = (o) => `${base()}/o/${o.token}`;

export const STATUS_LABEL = {
  pending_payment: 'Waiting for payment',
  paid: 'Paid',
  processing: 'Being prepared',
  ready: 'Ready for pickup',
  out_for_delivery: 'Out for delivery',
  completed: 'Completed',
  cancelled: 'Cancelled',
  refunded: 'Refunded',
};

const NEXT = {
  pending_payment: ['paid', 'processing', 'cancelled'],
  paid: ['processing', 'ready', 'out_for_delivery', 'completed', 'cancelled', 'refunded'],
  processing: ['ready', 'out_for_delivery', 'completed', 'cancelled'],
  ready: ['completed', 'cancelled'],
  out_for_delivery: ['completed', 'cancelled'],
  completed: ['refunded'],
  cancelled: [],
  refunded: [],
};

async function event(order, type, detail = null, userId = null) {
  await db('order_events').insert({
    workspace_id: order.workspace_id,
    order_id: order.id,
    type,
    detail: detail ? String(detail).slice(0, 500) : null,
    user_id: userId,
  });
}

/**
 * Place an order from a cart.
 * details: {name, phone, email, fulfilment, zoneId, address, note, payOnDelivery}
 */
export async function placeOrder(ws, cart, details, { channel = 'shop', userId = null } = {}) {
  if (cart.status !== 'open')
    throw new AppError('CART_CLOSED', 'This cart was already checked out.', 409);
  const settings = commerceSettings(ws);
  const fulfilment = details.fulfilment ?? 'delivery';
  const t = await totals(ws, cart, { fulfilment, zoneId: details.zoneId });
  if (!t.lines.length) throw new AppError('CART_EMPTY', 'Your cart is empty.', 422);
  if (t.warnings.length) throw new AppError('OUT_OF_STOCK', t.warnings[0], 422);
  if (t.minOrderError) throw new AppError('MIN_ORDER', t.minOrderError, 422);
  if (t.couponError) throw new AppError('COUPON_INVALID', t.couponError, 422);
  // D-221: customers can't order food while the kitchen is closed (the team still can).
  if (!userId) assertKitchenOpen(ws, t.lines);
  const table = fulfilment === 'table' ? cleanTable(details.table) : null;
  if (t.needsDelivery && fulfilment === 'table') {
    if (!kitchenOf(ws).dineIn.enabled)
      throw new AppError('NO_DINE_IN', 'Ordering at the table isn’t available.', 422);
    if (!table)
      throw new AppError('VALIDATION_FAILED', 'Please check the highlighted fields', 422, {
        details: { fields: { table: 'Which table are you at?' } },
      });
  }
  if (t.needsDelivery) {
    if (fulfilment === 'pickup' && !settings.pickup.enabled)
      throw new AppError('NO_PICKUP', 'Pickup isn’t available.', 422);
    if (fulfilment === 'delivery') {
      if (!settings.delivery)
        throw new AppError('NO_DELIVERY', 'Delivery isn’t available. Choose pickup.', 422);
      const zones = await db('delivery_zones')
        .where({ workspace_id: ws.id, active: true })
        .count({ n: '*' })
        .first();
      if (Number(zones.n) && !t.zone)
        throw new AppError('VALIDATION_FAILED', 'Please check the highlighted fields', 422, {
          details: { fields: { zoneId: 'Choose a delivery area' } },
        });
      if (!details.address)
        throw new AppError('VALIDATION_FAILED', 'Please check the highlighted fields', 422, {
          details: { fields: { address: 'Where should we deliver?' } },
        });
    }
  }
  const contact = await resolveCustomer(
    ws,
    { contactId: cart.contact_id, name: details.name, phone: details.phone, email: details.email },
    channel === 'shop' ? 'shop' : channel,
  );
  // Tokens and airtime are delivered right after payment, so they're never pay-on-delivery.
  const payOnDelivery = Boolean(details.payOnDelivery && settings.payOnDelivery && !t.hasUtility);

  const order = await db.transaction(async (trx) => {
    const [{ n }] = await trx('orders')
      .where({ workspace_id: ws.id })
      .max({ n: 'number' })
      .forUpdate();
    const number = Math.max(1000, Number(n ?? 1000)) + 1;
    const row = {
      public_id: newPublicId(),
      workspace_id: ws.id,
      number,
      token: newToken(),
      contact_id: contact?.id ?? null,
      conversation_id: cart.conversation_id,
      cart_id: cart.id,
      channel,
      status: t.total === 0 ? 'paid' : 'pending_payment',
      payment_status: t.total === 0 ? 'paid' : payOnDelivery ? 'pay_on_delivery' : 'unpaid',
      fulfilment: t.needsDelivery ? fulfilment : 'none',
      delivery_zone_id: t.zone
        ? (await trx('delivery_zones').where({ public_id: t.zone.id }).first('id')).id
        : null,
      customer_name: details.name ?? contact?.name ?? null,
      customer_phone: details.phone ?? contact?.phone_e164 ?? null,
      customer_email: details.email ?? contact?.email ?? null,
      address: fulfilment === 'delivery' ? (details.address ?? null) : null,
      table_label: t.needsDelivery ? table : null,
      note: details.note ?? null,
      subtotal: t.subtotal,
      discount: t.discount,
      delivery_fee: t.deliveryFee,
      total: t.total,
      currency: t.currency,
      coupon_code: t.couponCode,
      paid_at: t.total === 0 ? new Date() : null,
    };
    if (payOnDelivery) row.status = 'processing';
    const [id] = await trx('orders').insert(row);
    for (const l of t.lines) {
      const p = await trx('products')
        .where({ workspace_id: ws.id, public_id: l.productId })
        .first();
      const v = l.variantId
        ? await trx('product_variants').where({ public_id: l.variantId }).first()
        : null;
      if (!(await adjustStock(trx, p, v, -l.qty)))
        throw new AppError('OUT_OF_STOCK', `${l.name} just sold out.`, 422);
      await trx('order_items').insert({
        workspace_id: ws.id,
        order_id: id,
        product_id: p.id,
        variant_id: v?.id ?? null,
        name: l.name,
        unit_price: l.unit,
        qty: l.qty,
        total: l.total,
        details: l.utility ? JSON.stringify(l.utility) : null,
        fulfil_status: l.utility ? 'pending' : null,
      });
    }
    if (t.couponCode)
      await trx('coupons').where({ workspace_id: ws.id, code: t.couponCode }).increment('used', 1);
    await trx('carts').where({ id: cart.id }).update({ status: 'ordered' });
    if (cart.conversation_id)
      await trx('product_inquiries')
        .where({ conversation_id: cart.conversation_id })
        .update({ converted: true });
    return trx('orders').where({ id }).first();
  });
  await event(order, 'created', `${channel} · ${formatMoney(order.total, order.currency)}`, userId);
  await notifyWorkspace(ws.id, ['owner', 'admin', 'agent'], {
    type: 'order_new',
    title: `New order #${order.number} · ${formatMoney(order.total, order.currency)}`,
    body: `${order.customer_name ?? 'A customer'} · ${t.count} item${t.count === 1 ? '' : 's'}${payOnDelivery ? ' · pay on delivery' : ''}`,
    link: `/app/w/${ws.public_id}/orders/${order.public_id}`,
  });
  emit('order.created', { workspaceId: ws.id, orderId: order.id, contactId: order.contact_id });
  // Free (fully discounted) utility orders are delivered straight away.
  if (t.hasUtility && order.payment_status === 'paid')
    await enqueue('commerce.utility.fulfil', { orderId: order.id });
  return order;
}

/** Payment link for an unpaid order (reuses a pending one). */
export async function orderPayment(ws, order, { method = null } = {}) {
  if (order.payment_status === 'paid')
    throw new AppError('ALREADY_PAID', 'This order is already paid.', 409);
  const pending = await db('payments')
    .where({ order_id: order.id, status: 'pending' })
    .modify((q) => {
      if (method) q.where({ method: method === 'transfer' ? 'transfer' : 'checkout' });
    })
    .whereNotNull('checkout_url')
    .orderBy('id', 'desc')
    .first();
  if (pending && Date.now() - new Date(pending.created_at).getTime() < 6 * 3600_000) return pending;
  return startPayment(ws, {
    purpose: 'order',
    orderId: order.id,
    amount: Number(order.total),
    currency: order.currency,
    email: order.customer_email,
    phone: order.customer_phone,
    name: order.customer_name,
    description: `Order #${order.number} · ${ws.name}`,
    returnUrl: orderUrl(order),
    method: method === 'transfer' ? 'transfer' : undefined,
  });
}

const CUSTOMER_TEXT = {
  paid: (o, s) =>
    s?.downloads
      ? `Payment received ✅ Order #${o.number} is confirmed. Your download${s.downloads > 1 ? 's are' : ' is'} ready here: ${orderUrl(o)}`
      : `Payment received ✅ Order #${o.number} is confirmed.${s?.eta ? ` ${s.eta}` : ''} Track it here: ${orderUrl(o)}`,
  processing: (o, s) =>
    o.fulfilment === 'table'
      ? `We’re preparing your order #${o.number} for table ${o.table_label}.${s?.eta ? ` ${s.eta}` : ''}`
      : `We’re preparing your order #${o.number}.${s?.eta ? ` ${s.eta}` : ''} We’ll let you know when it’s ${o.fulfilment === 'delivery' ? 'on its way' : 'ready'}.`,
  ready: (o, s) =>
    o.fulfilment === 'table'
      ? `Your order #${o.number} is ready and on its way to table ${o.table_label}. Enjoy your meal!`
      : `Your order #${o.number} is ready for pickup${s.pickup.address ? ` at ${s.pickup.address}` : ''}. See you soon!`,
  out_for_delivery: (o) => `Your order #${o.number} is on its way! 🚚`,
  completed: (o, s) =>
    !s?.reviewable
      ? `Order #${o.number} is complete. Thank you for shopping with us!`
      : `Order #${o.number} is complete. Thank you for shopping with us! How did you like it? Rate your items here: ${orderUrl(o)}#review`,
  cancelled: (o, s, note) =>
    `Your order #${o.number} was cancelled.${note ? ` ${note}` : ''} Reply here if you have any questions.`,
  refunded: (o) =>
    `We’ve refunded order #${o.number}. It can take a few days to show on your statement.`,
};

/** Move an order to a new status (validated), record it and tell the customer. */
export async function setOrderStatus(
  ws,
  order,
  status,
  { userId = null, note = null, notifyCustomer = true } = {},
) {
  if (order.status === status) return order;
  if (!NEXT[order.status]?.includes(status))
    throw new AppError(
      'BAD_STATUS',
      `An order that is “${STATUS_LABEL[order.status]}” can’t be marked “${STATUS_LABEL[status]}”.`,
      422,
    );
  const patch = { status };
  if (status === 'paid')
    Object.assign(patch, { payment_status: 'paid', paid_at: order.paid_at ?? new Date() });
  if (status === 'completed') {
    patch.completed_at = new Date();
    if (order.payment_status === 'pay_on_delivery')
      Object.assign(patch, { payment_status: 'paid', paid_at: new Date() });
  }
  if (status === 'cancelled') patch.cancelled_at = new Date();
  if (status === 'refunded') patch.payment_status = 'refunded';
  await db.transaction(async (trx) => {
    await trx('orders').where({ id: order.id }).update(patch);
    // Cancelled before it went out: put the stock back.
    if (status === 'cancelled' && !['completed', 'out_for_delivery'].includes(order.status)) {
      const items = await trx('order_items').where({ order_id: order.id });
      for (const it of items) {
        const p = it.product_id ? await trx('products').where({ id: it.product_id }).first() : null;
        const v = it.variant_id
          ? await trx('product_variants').where({ id: it.variant_id }).first()
          : null;
        if (p) await adjustStock(trx, p, v, it.qty);
      }
    }
  });
  const fresh = await db('orders').where({ id: order.id }).first();
  await event(fresh, 'status', `${STATUS_LABEL[status]}${note ? `: ${note}` : ''}`, userId);
  if (notifyCustomer && CUSTOMER_TEXT[status]) {
    const s = { ...commerceSettings(ws) };
    // D-197: eBooks / audiobooks are ready the moment payment lands.
    if (status === 'paid') s.downloads = (await orderDownloads(fresh)).length;
    // D-221: how long the food takes, when the business set a preparation time.
    if (['paid', 'processing'].includes(status) && fresh.fulfilment !== 'none')
      s.eta = readyText(ws, fresh.fulfilment);
    // D-200: ask for a review only when something in the order can be reviewed.
    if (status === 'completed')
      s.reviewable = canReview(ws, fresh) && (await reviewableItems(fresh)).length > 0;
    const sent = await messageCustomer({
      workspace: ws,
      conversationId: fresh.conversation_id,
      text: CUSTOMER_TEXT[status](fresh, s, note),
      email: fresh.customer_email,
      template: 'order_update',
      vars: {
        number: fresh.number,
        status: STATUS_LABEL[status],
        headline: `Order #${fresh.number}: ${STATUS_LABEL[status]}`,
        detail: CUSTOMER_TEXT[status](fresh, s, note).replace(/ Track it here: \S+/, ''),
        buttonUrl: orderUrl(fresh),
        buttonLabel: 'View your order',
      },
    });
    if (sent.chat || sent.email)
      await event(
        fresh,
        'notified',
        [sent.chat && 'chat', sent.email && 'email'].filter(Boolean).join(' + '),
      );
  }
  emit('order.status_changed', {
    workspaceId: ws.id,
    orderId: fresh.id,
    status,
    contactId: fresh.contact_id,
  });
  if (status === 'paid')
    emit('order.paid', { workspaceId: ws.id, orderId: fresh.id, contactId: fresh.contact_id });
  return fresh;
}

// A successful payment marks the order paid (and tells the customer + team).
registerPaymentHandler('order', async (payment) => {
  if (payment.status !== 'succeeded' || !payment.order_id) return;
  const order = await db('orders').where({ id: payment.order_id }).first();
  if (!order || order.payment_status === 'paid') return;
  const ws = await db('workspaces').where({ id: order.workspace_id }).first();
  // The payment must cover what the order costs now (D-205): a cheaper payment started earlier, or
  // an order changed after the payment link was made, doesn't mark it paid.
  if (payment.currency !== order.currency || Number(payment.amount) < Number(order.total)) {
    await event(
      order,
      'payment',
      `Payment ${payment.reference} (${formatMoney(payment.amount, payment.currency)}) doesn’t cover the order total ${formatMoney(order.total, order.currency)}: not marked paid`,
    );
    return;
  }
  await event(
    order,
    'payment',
    `${payment.provider} · ${formatMoney(payment.amount, payment.currency)} · ${payment.reference}${payment.test_mode ? ' · TEST payment (no real money)' : ''}`,
  );
  if (order.status === 'pending_payment') await setOrderStatus(ws, order, 'paid');
  else
    await db('orders')
      .where({ id: order.id })
      .update({ payment_status: 'paid', paid_at: new Date() });
  if (order.customer_email)
    await sendReceipt(ws, await db('orders').where({ id: order.id }).first());
  // The team's "order paid" notification (in-app + urgent push) comes from payment alerts (D-087).
  if (order.contact_id)
    await db('contacts')
      .where({ id: order.contact_id, workspace_id: ws.id })
      .whereNot('lifecycle', 'customer')
      .update({ lifecycle: 'customer' });
});

async function sendReceipt(ws, order) {
  const { sendTemplate } = await import('../mail/mailer.js');
  const items = await db('order_items').where({ order_id: order.id });
  const rows = items
    .map(
      (i) =>
        `<tr><td style="padding:4px 0">${i.qty} × ${escape(i.name)}</td><td style="padding:4px 0;text-align:right">${formatMoney(i.total, order.currency)}</td></tr>`,
    )
    .join('');
  await sendTemplate(
    'order_receipt',
    order.customer_email,
    {
      name: order.customer_name ?? 'there',
      business: ws.name,
      number: order.number,
      items: `<table style="width:100%;border-collapse:collapse">${rows}</table>`,
      total: formatMoney(order.total, order.currency),
      paymentStatus: order.payment_status === 'paid' ? 'Paid' : 'Payment pending',
      fulfilment:
        order.fulfilment === 'pickup'
          ? 'Pickup'
          : order.fulfilment === 'delivery'
            ? `Delivery to ${order.address ?? ''}`
            : '',
      buttonUrl: orderUrl(order),
      buttonLabel: 'View order & receipt',
    },
    { workspaceId: ws.id },
  );
}
const escape = (s) =>
  String(s).replace(
    /[&<>"]/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c],
  );

export async function orderDetail(order) {
  const [items, events, payments, contact, zone] = await Promise.all([
    db('order_items').where({ order_id: order.id }).orderBy('id'),
    db('order_events as e')
      .leftJoin('users as u', 'u.id', 'e.user_id')
      .where('e.order_id', order.id)
      .orderBy('e.id')
      .select('e.*', 'u.name as user_name'),
    db('payments').where({ order_id: order.id }).orderBy('id', 'desc'),
    order.contact_id
      ? db('contacts').where({ id: order.contact_id }).first('public_id', 'name')
      : null,
    order.delivery_zone_id
      ? db('delivery_zones').where({ id: order.delivery_zone_id }).first('name', 'eta')
      : null,
  ]);
  const conv = order.conversation_id
    ? await db('conversations').where({ id: order.conversation_id }).first('public_id')
    : null;
  // The newest bank transfer for this order (D-114), so the team can confirm it from the order.
  const btRow = payments.length
    ? await db('bank_transfers')
        .whereIn(
          'payment_id',
          payments.map((p) => p.id),
        )
        .orderBy('id', 'desc')
        .first()
    : null;
  const { serializeTransfer } = await import('../payments/transfer.js');
  const dl = {};
  for (const i of items) dl[i.id] = await itemFileId(i);
  return {
    ...serializeOrder(order, { contact }),
    transfer: btRow ? await serializeTransfer(btRow) : null,
    items: items.map((i) => ({
      id: i.id,
      utility: i.details ? json(i.details) : null,
      delivery: i.delivery ? json(i.delivery) : null,
      fulfilStatus: i.fulfil_status,
      name: i.name,
      qty: i.qty,
      unit: Number(i.unit_price),
      total: Number(i.total),
      unitLabel: formatMoney(i.unit_price, order.currency),
      totalLabel: formatMoney(i.total, order.currency),
      download: Boolean(dl[i.id]),
      downloads: Number(i.downloads ?? 0),
    })),
    events: events.map((e) => ({
      type: e.type,
      detail: e.detail,
      by: e.user_name ?? null,
      at: e.created_at,
    })),
    payments: payments.map(serializePayment),
    zone: zone ? { name: zone.name, eta: zone.eta } : null,
    conversationId: conv?.public_id ?? null,
    next: NEXT[order.status],
    statusUrl: orderUrl(order),
  };
}

export function serializeOrder(o, { contact = null, itemCount = null } = {}) {
  return {
    id: o.public_id,
    number: o.number,
    status: o.status,
    statusLabel: STATUS_LABEL[o.status],
    paymentStatus: o.payment_status,
    fulfilment: o.fulfilment,
    table: o.table_label ?? null,
    channel: o.channel,
    // Copied from an online store (D-163): the order number the customer saw there.
    externalRef: o.external_ref ?? null,
    customer: {
      name: o.customer_name,
      phone: o.customer_phone,
      email: o.customer_email,
      contactId: contact?.public_id ?? null,
    },
    address: o.address,
    note: o.note,
    subtotal: Number(o.subtotal),
    discount: Number(o.discount),
    deliveryFee: Number(o.delivery_fee),
    total: Number(o.total),
    currency: o.currency,
    totalLabel: formatMoney(o.total, o.currency),
    subtotalLabel: formatMoney(o.subtotal, o.currency),
    discountLabel: formatMoney(o.discount, o.currency),
    deliveryLabel: formatMoney(o.delivery_fee, o.currency),
    couponCode: o.coupon_code,
    itemCount,
    paidAt: o.paid_at,
    createdAt: o.created_at,
  };
}

export async function getOrder(repo, publicId) {
  const o = await repo.table('orders').where({ public_id: publicId }).first();
  if (!o) throw notFound('Order');
  return o;
}

/** Latest orders for a contact (for "Where is my order?"). */
export async function recentOrdersForContact(workspaceId, contactId, limit = 3) {
  if (!contactId) return [];
  return db('orders')
    .where({ workspace_id: workspaceId, contact_id: contactId })
    .orderBy('id', 'desc')
    .limit(limit);
}

// ---------------- receipt PDF ----------------
const PAID_VIA = {
  paystack: 'Paystack',
  flutterwave: 'Flutterwave',
  stripe: 'card',
  demo: 'card',
  transfer: 'bank transfer',
};

/**
 * The order's receipt (paid) or invoice (unpaid) PDF, branded as the business: its Brand Kit logo,
 * first brand colour, phone and location (D-139).
 */
export async function receiptPdf(ws, order) {
  const [items, fresh, payment] = await Promise.all([
    db('order_items').where({ order_id: order.id }).orderBy('id'),
    db('workspaces').where({ id: ws.id }).first(),
    db('payments')
      .where({ order_id: order.id, status: 'succeeded' })
      .orderBy('id', 'desc')
      .first()
      .catch(() => null),
  ]);
  const kit = brandKit(fresh ?? ws);
  const logoKey = kit.logoFileId
    ? (await db('files').where({ id: kit.logoFileId, workspace_id: ws.id }).first('storage_key'))
        ?.storage_key
    : null;
  const money = (v) => formatMoney(v, order.currency);
  const paid = order.payment_status === 'paid';
  const name = (fresh ?? ws).name;
  return brandedPdf({
    brand: { name, color: kit.colors?.[0], logo: await logoFromKey(logoKey) },
    title: paid ? 'Receipt' : 'Invoice',
    number: `Order #${order.number}`,
    pill: paid
      ? PILL.paid
      : ['cancelled', 'refunded'].includes(order.status)
        ? PILL.grey(STATUS_LABEL[order.status].toUpperCase())
        : PILL.due,
    parties: [
      {
        title:
          order.fulfilment === 'delivery' && order.address ? 'Billed & delivered to' : 'Billed to',
        rows: [
          order.customer_name || 'Customer',
          order.customer_phone,
          order.customer_email,
          order.fulfilment === 'delivery' && order.address,
        ],
      },
      { title: 'From', rows: [name, kit.location, kit.phone] },
    ],
    details: [
      ['Order no.', `#${order.number}`],
      ['Date', pdfDay(order.created_at)],
      ['Status', STATUS_LABEL[order.status] ?? order.status],
      order.fulfilment && ['Fulfilment', order.fulfilment === 'delivery' ? 'Delivery' : 'Pickup'],
      paid && order.paid_at && ['Paid on', pdfDay(order.paid_at)],
    ].filter(Boolean),
    summary: {
      label: paid ? 'Amount paid' : 'Amount due',
      amount: money(order.total),
      sub: paid && order.paid_at ? `Paid on ${pdfDay(order.paid_at)}` : '',
    },
    columns: ['Item', 'Qty', 'Unit price', 'Amount'],
    lines: items.map((i) => ({
      description: i.name,
      qty: String(i.qty),
      unit: money(i.unit_price),
      amount: money(i.total),
    })),
    totals: [
      { label: 'Subtotal', value: money(order.subtotal) },
      Number(order.discount) && {
        label: `Discount${order.coupon_code ? ` (${order.coupon_code})` : ''}`,
        value: `-${money(order.discount)}`,
      },
      order.fulfilment === 'delivery' && { label: 'Delivery', value: money(order.delivery_fee) },
      { label: 'Total', value: money(order.total), total: true },
    ].filter(Boolean),
    note: paid
      ? {
          title: 'Thank you for your order.',
          text: payment
            ? `Paid by ${PAID_VIA[payment.method === 'transfer' ? 'transfer' : payment.provider] ?? payment.provider} · reference ${payment.reference}. Track your order:`
            : 'Track your order:',
          link: orderUrl(order),
        }
      : {
          title: 'Complete your order',
          text: 'Pay or check your order here:',
          link: orderUrl(order),
        },
    footer: [name, kit.location, kit.phone].filter(Boolean).join('  ·  '),
  });
}
