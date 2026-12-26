/**
 * Delivering paid utility purchases (D-110).
 *
 * order.paid → job commerce.utility.fulfil → for each utility line:
 *   - delivery 'auto' with a connected provider (or the demo provider in Demo Mode): buy it from the
 *     business's wallet; delivered → send the token/confirmation; pending → re-check
 *     (commerce.utility.requery); failed → hand to the team.
 *   - delivery 'manual' (or no provider): the team is told to send the token from the order page.
 * The customer gets the token in the same chat (WhatsApp, SMS, widget…) and by email. When every line
 * is delivered and nothing needs shipping, the order is completed.
 *
 * The business's provider account is an `integrations` row (provider 'vtpass', encrypted keys).
 */
import { z } from 'zod';
import { db } from '../../db/knex.js';
import { env } from '../../config/env.js';
import { encrypt } from '../../lib/crypto.js';
import { AppError } from '../../lib/errors.js';
import { on } from '../../lib/events.js';
import { logger } from '../../lib/logger.js';
import { formatMoney } from '../../lib/money.js';
import { enqueue } from '../../jobs/queue.js';
import { registerJob } from '../../jobs/registry.js';
import { newRequestId, utilityDriver } from '../../adapters/utilities/index.js';
import { isAuthError, vtpassError } from '../../adapters/utilities/vtpass.js';
import { getSetting } from '../platform/settings.service.js';
import { notifyWorkspace } from '../notifications/service.js';
import { messageCustomer } from './customers.js';
import { orderUrl, setOrderStatus } from './orders.js';
import { deliveryText, utilityOf } from './utility.js';
import { makeReceiptFile } from './utility-receipt.js';

const json = (v) => (typeof v === 'string' ? JSON.parse(v) : (v ?? null));
const demoAllowed = () => env.DEMO_MODE !== 'off';

// ---------------- provider account ----------------

export const providerCredentials = z.object({
  apiKey: z.string().trim().min(8).max(200),
  publicKey: z.string().trim().min(8).max(200),
  secretKey: z.string().trim().min(8).max(200),
  sandbox: z.boolean().default(false),
});

export async function providerAccount(workspaceId) {
  return db('integrations')
    .where({ workspace_id: workspaceId, provider: 'vtpass' })
    .whereNot({ status: 'disconnected' })
    .first();
}

/** The account automatic delivery uses: the connected one, else the demo provider in Demo Mode. */
export async function deliveringAccountFor(workspaceId) {
  return deliveringAccount(workspaceId);
}
async function deliveringAccount(workspaceId) {
  const a = await providerAccount(workspaceId);
  if (a && a.status === 'connected') return a;
  return demoAllowed() ? { provider: 'demo' } : null;
}

export async function providerStatus(workspaceId) {
  const a = await providerAccount(workspaceId);
  const cfg = json(a?.config) ?? {};
  return {
    connected: Boolean(a),
    provider: a ? 'vtpass' : null,
    status: a?.status ?? null,
    sandbox: Boolean(cfg.sandbox),
    balance: cfg.balance ?? null,
    lastError: a?.last_error ?? null,
    checkedAt: a?.last_synced_at ?? null,
    demo: !a && demoAllowed(),
  };
}

export async function connectProvider(ws, input) {
  const cfg = await getSetting('utilities');
  if (!cfg.providers?.vtpass)
    throw new AppError('PROVIDER_DISABLED', 'Automatic delivery isn’t available yet.', 422);
  const creds = providerCredentials.parse(input);
  const draft = {
    provider: 'vtpass',
    config: JSON.stringify({ sandbox: creds.sandbox }),
    credentials_enc: encrypt(
      JSON.stringify({
        apiKey: creds.apiKey,
        publicKey: creds.publicKey,
        secretKey: creds.secretKey,
      }),
    ),
  };
  let info;
  try {
    info = await (await utilityDriver(draft)).check();
  } catch (err) {
    throw new AppError('PROVIDER_CHECK_FAILED', await connectHelp(draft, creds, err), 422);
  }
  const row = {
    ...draft,
    config: JSON.stringify({ sandbox: creds.sandbox, balance: info.balance ?? null }),
    status: 'connected',
    last_error: null,
    last_synced_at: new Date(),
  };
  const existing = await db('integrations')
    .where({ workspace_id: ws.id, provider: 'vtpass' })
    .first();
  if (existing) await db('integrations').where({ id: existing.id }).update(row);
  else await db('integrations').insert({ ...row, workspace_id: ws.id });
  return providerStatus(ws.id);
}

/**
 * What to tell the business when VTpass refuses the keys (D-138). The usual causes: sandbox keys used
 * on live (or the other way round), the "API Authentication Type" set to Basic only, or a public/secret
 * key pair that was replaced (VTpass shows them once; generating again voids the old pair).
 */
async function connectHelp(draft, creds, err) {
  if (err.code === '027') return ipHelp(creds);
  if (!err.auth) return `VTpass refused the connection: ${err.message}`;
  // One extra call, only on failure: are these keys for the other VTpass environment?
  const other = { ...draft, config: JSON.stringify({ sandbox: !creds.sandbox }) };
  const otherWorks = await (
    await utilityDriver(other)
  )
    .check()
    .then(() => true)
    .catch(() => false);
  if (otherWorks)
    return creds.sandbox
      ? 'These are live VTpass keys. Turn off “Sandbox (test) keys” and connect again.'
      : 'These are sandbox (test) VTpass keys. Turn on “Sandbox (test) keys”, or use the keys from your live VTpass profile.';
  return [
    'VTpass rejected these keys (invalid credentials). In VTpass, open Profile → API Keys and:',
    '1) set API Authentication Type to “API Keys” (or “All”) and save;',
    '2) copy the API key, then click to generate a new public and secret key and copy both straight away (VTpass shows them once, and generating again cancels the old pair);',
    '3) paste all three here. Live keys only work on live, sandbox keys only with “Sandbox” on.',
  ].join(' ');
}

/**
 * Code 027 (IP not whitelisted): say which address VTpass actually saw. On shared hosting the outgoing
 * IP is often not the website's IP; VTpass also whitelists live and sandbox separately.
 */
async function ipHelp(creds) {
  // VTpass calls go out over IPv4 only (D-147), so the IPv4 address is the one VTpass sees.
  const { outgoingIps } = await import('../../lib/egress.js');
  const { v4 } = await outgoingIps();
  const mode = creds.sandbox ? 'sandbox (test)' : 'live';
  return [
    `VTpass refused the connection: this server's IP address isn't whitelisted on your ${mode} VTpass account (VTpass code 027).`,
    v4
      ? `This server connects to VTpass from ${v4} (IPv4). If VTpass says ${v4} is already approved, ask them to check it's on the ${mode} API access of the same account these keys belong to, or add it under Profile → API Keys.`
      : 'Ask your host for the server’s outgoing IPv4 address (it can differ from your website’s IP) and send it to VTpass support.',
    `Make sure VTpass whitelisted it for ${mode} keys: live and sandbox are whitelisted separately.`,
  ].join(' ');
}

export async function disconnectProvider(ws) {
  await db('integrations').where({ workspace_id: ws.id, provider: 'vtpass' }).delete();
  return providerStatus(ws.id);
}

/** Plans (data bundles, TV packages) the provider sells for a service ID, to fill variants. */
export async function providerPlans(ws, serviceId) {
  const account = await deliveringAccount(ws.id);
  if (!account)
    throw new AppError('NO_PROVIDER', 'Connect your VTpass account first to load its plans.', 409);
  try {
    return await (await utilityDriver(account)).plans(serviceId);
  } catch (err) {
    throw new AppError('PROVIDER_ERROR', `Couldn’t load plans: ${err.message}`, 502);
  }
}

/** Check a meter / smartcard before the customer pays (auto delivery only). Never throws. */
export async function verifyAccount(ws, product, details) {
  const u = utilityOf(product);
  if (!u || u.delivery !== 'auto' || !u.serviceId) return { ok: true, name: null };
  if (!['electricity', 'cable'].includes(u.service)) return { ok: true, name: null };
  const account = await deliveringAccount(ws.id);
  if (!account) return { ok: true, name: null };
  try {
    const r = await (
      await utilityDriver(account)
    ).verify({
      serviceId: u.serviceId,
      account: details.account,
      meterType: details.meterType,
    });
    return r.ok ? { ok: true, name: r.name ?? null } : { ok: false, message: r.message };
  } catch (err) {
    logger.info({ err: err.message }, 'utility verify failed; continuing without a name');
    return { ok: true, name: null };
  }
}

// ---------------- fulfilment ----------------

async function load(orderId) {
  const order = await db('orders').where({ id: orderId }).first();
  if (!order) return {};
  const ws = await db('workspaces').where({ id: order.workspace_id }).first();
  return { order, ws };
}

async function event(order, type, detail, userId = null) {
  await db('order_events').insert({
    workspace_id: order.workspace_id,
    order_id: order.id,
    type,
    detail: String(detail).slice(0, 500),
    user_id: userId,
  });
}

async function setItem(item, patch) {
  await db('order_items').where({ id: item.id }).update(patch);
  return db('order_items').where({ id: item.id }).first();
}

/** Ask the team to deliver a line by hand (manual products, or automatic delivery that failed). */
async function needsTeam(ws, order, item, reason) {
  const d = json(item.details);
  await notifyWorkspace(ws.id, ['owner', 'admin', 'agent'], {
    type: 'order_new',
    title: `Send ${d.service === 'electricity' ? 'the token' : 'the recharge'} for order #${order.number}`,
    body: `${item.name} · ${formatMoney(d.amount, order.currency)}${reason ? ` · ${reason}` : ''}`,
    link: `/app/w/${ws.public_id}/orders/${order.public_id}`,
  });
}

export async function fulfilOrder(orderId) {
  const { order, ws } = await load(orderId);
  if (!order || order.payment_status !== 'paid') return;
  const items = await db('order_items')
    .where({ order_id: order.id })
    .whereIn('fulfil_status', ['pending']);
  // Paid with the gateway's test keys: no real money, so nothing is bought automatically (D-205).
  const lastPaid = await db('payments')
    .where({ order_id: order.id, status: 'succeeded' })
    .orderBy('id', 'desc')
    .first('test_mode');
  const testPaid = Boolean(lastPaid?.test_mode);
  for (const item of items) {
    if (testPaid) {
      await waitForTeam(ws, order, item, 'test_payment');
      continue;
    }
    const product = item.product_id
      ? await db('products').where({ id: item.product_id }).first()
      : null;
    const u = utilityOf(product) ?? { delivery: 'manual' };
    if (u.delivery !== 'auto') {
      await waitForTeam(ws, order, item, 'manual');
      continue;
    }
    await buy(ws, order, item, product);
  }
}

const WAITING = {
  manual: 'product set to “My team sends”',
  no_provider: 'no VTU provider connected',
  no_service_id: 'no provider service ID on the product',
  test_payment: 'paid with TEST payment keys: no real money arrived',
};

/**
 * A paid line the team has to send (D-169): say why on the order, alert the team, and tell the
 * customer their payment arrived and the recharge is on its way, so nobody waits in silence.
 */
async function waitForTeam(ws, order, item, reason) {
  const prev = json(item.delivery) ?? {};
  await setItem(item, {
    fulfil_status: 'awaiting',
    delivery: JSON.stringify({ waiting: reason, at: new Date(), told: prev.told ?? false }),
  });
  if (prev.waiting !== reason) await needsTeam(ws, order, item, WAITING[reason]);
  const d = json(item.details) ?? {};
  await tellCustomerOnce(
    ws,
    order,
    item,
    reason === 'test_payment'
      ? `We’ve got your order #${order.number}. The team will confirm your payment and send your ${item.name.split(' · ')[0]} shortly.`
      : `Payment received ✅ We’re sending your ${item.name.split(' · ')[0]}${d.account ? ` to ${d.account}` : ''} now (order #${order.number}). It will arrive here shortly.`,
  );
}

/** VTpass airtime service IDs by network, for airtime products saved without one. */
const AIRTIME_IDS = [
  [/\bmtn\b/i, 'mtn'],
  [/\bglo\b/i, 'glo'],
  [/\bairtel\b/i, 'airtel'],
  [/\b(9 ?mobile|etisalat|t2)\b/i, 'etisalat'],
];
export function serviceIdFor(d, product) {
  if (d?.serviceId) return d.serviceId;
  if (d?.service !== 'airtime') return null;
  const name = `${product?.name ?? ''} ${d?.plan ?? ''}`;
  return AIRTIME_IDS.find(([re]) => re.test(name))?.[1] ?? null;
}

/** Buy one line from the provider (or re-check it if we already asked). */
async function buy(ws, order, item, product = null) {
  const d = json(item.details);
  const account = await deliveringAccount(ws.id);
  const prod =
    product ??
    (item.product_id ? await db('products').where({ id: item.product_id }).first() : null);
  const serviceId = serviceIdFor(d, prod ?? { name: item.name });
  if (!account || !serviceId) {
    await waitForTeam(ws, order, item, !account ? 'no_provider' : 'no_service_id');
    return;
  }
  const driver = await utilityDriver(account);
  let r;
  let fresh = item;
  try {
    if (item.fulfil_ref) r = await driver.requery(item.fulfil_ref);
    else {
      fresh = await setItem(item, {
        fulfil_status: 'processing',
        fulfil_ref: newRequestId(),
        fulfil_attempts: item.fulfil_attempts + 1,
      });
      r = await driver.purchase({
        requestId: fresh.fulfil_ref,
        serviceId,
        service: d.service,
        account: d.account,
        meterType: d.meterType,
        variationCode: d.variationCode,
        amount: d.amount,
        phone: order.customer_phone || (d.service === 'airtime' ? d.account : '08000000000'),
      });
    }
  } catch (err) {
    logger.warn({ err: err.message, item: item.id }, 'utility purchase call failed');
    const refused = err.status >= 400 && err.status < 500 && err.status !== 429;
    if (refused && account.id && isAuthError(err))
      await db('integrations')
        .where({ id: account.id })
        .update({ last_error: vtpassError(err).message.slice(0, 500) });
    // The provider answered "no" (bad keys, bad request): nothing was bought, so it failed. Network
    // trouble or a server error: it may have gone through; re-check by request id.
    const why = vtpassError(err);
    r = refused
      ? { status: 'failed', message: why.message, accountProblem: why.accountProblem }
      : { status: 'pending', message: err.message };
  }
  if (r.status === 'delivered' && account.id)
    await db('integrations').where({ id: account.id }).update({ last_error: null });
  await settle(ws, order, fresh, r, account.provider);
}

async function settle(ws, order, item, r, provider) {
  if (r.status === 'delivered')
    return deliverItem(ws, order, item, {
      token: r.token,
      units: r.units,
      reference: r.reference,
      by: provider === 'demo' ? 'demo' : 'auto',
    });
  if (r.status === 'pending') {
    const cfg = await getSetting('utilities');
    const attempt = Number(item.fulfil_attempts ?? 0);
    if (attempt <= (cfg.requeryAttempts ?? 6)) {
      await setItem(item, { fulfil_status: 'processing', fulfil_attempts: attempt + 1 });
      await enqueue(
        'commerce.utility.requery',
        { itemId: item.id },
        { delayMs: (cfg.requeryMinutes ?? 2) * 60_000 },
      );
      return;
    }
  }
  const prev = json(item.delivery) ?? {};
  const cfg = await getSetting('utilities');
  const retries = Number(prev.autoRetries ?? 0);
  // An account problem (low wallet, IP, keys): try again by itself until the owner fixes it (D-170).
  const again = r.accountProblem && retries < (cfg.autoRetries ?? 24);
  await setItem(item, {
    fulfil_status: 'failed',
    delivery: JSON.stringify({
      error: r.message ?? 'The provider couldn’t complete it',
      at: new Date(),
      told: prev.told ?? false,
      autoRetries: retries,
      retrying: again,
    }),
  });
  if (again)
    await enqueue(
      'commerce.utility.autoretry',
      { itemId: item.id },
      { delayMs: (cfg.autoRetryMinutes ?? 5) * 60_000 },
    );
  // Alert the team once per line, with VTpass's reason, not on every automatic retry.
  if (retries === 0) {
    await event(
      order,
      'utility',
      `Automatic delivery failed: ${item.name}${r.message ? ` (${r.message})` : ''}`,
    );
    await needsTeam(
      ws,
      order,
      item,
      `automatic delivery failed${r.message ? `: ${r.message}` : ''}${again ? ' (retrying every few minutes)' : ''}`,
    );
  }
  await tellCustomerOnce(
    ws,
    order,
    item,
    `We’re finishing your ${item.name.split(' · ')[0]} (order #${order.number}). It’s taking a little longer than usual; we’ll send it here shortly.`,
  );
}

/** One "it's on its way" message per line, however many times it's retried (D-170). */
async function tellCustomerOnce(ws, order, item, text) {
  const fresh = await db('order_items').where({ id: item.id }).first('delivery');
  const d = json(fresh?.delivery) ?? {};
  if (d.told) return;
  await db('order_items')
    .where({ id: item.id })
    .update({ delivery: JSON.stringify({ ...d, told: true }) });
  await messageCustomer({ workspace: ws, conversationId: order.conversation_id, text }).catch(
    (err) => logger.warn({ err: err.message }, 'customer update not sent'),
  );
}

/**
 * Hand a line over to the customer: save what was delivered, message them, and complete the order
 * once everything is delivered (and nothing needs shipping).
 */
export async function deliverItem(
  ws,
  order,
  item,
  { token, units, reference, note, by, userId = null },
) {
  if (item.fulfil_status === 'delivered')
    throw new AppError('ALREADY_DELIVERED', 'This was already delivered.', 409);
  const d = json(item.details);
  const delivery = {
    token: token ? String(token).trim() : null,
    units: units ? String(units).trim() : null,
    reference: reference ?? null,
    note: note ? String(note).trim() : null,
    by,
    at: new Date(),
  };
  const fresh = await setItem(item, {
    fulfil_status: 'delivered',
    delivery: JSON.stringify(delivery),
  });
  await event(
    order,
    'utility',
    `Delivered${by === 'auto' ? ' automatically' : by === 'demo' ? ' (demo)' : ''}: ${item.name}`,
    userId,
  );
  const text = deliveryText(fresh, d, delivery, order.currency);
  // A branded image receipt goes with the message where the chat can show images (D-148).
  const receipt = await makeReceiptFile(ws, order, fresh, delivery);
  if (receipt.error)
    await event(order, 'utility', `Receipt image couldn’t be made: ${receipt.error}`, userId);
  // No image (or a chat that can't show one): the PDF receipt link always works (D-160).
  const receiptLine = receipt.id ? '' : `\nReceipt: ${orderUrl(order)}/receipt.pdf`;
  const sent = await messageCustomer({
    workspace: ws,
    conversationId: order.conversation_id,
    text: `${text}\n\nOrder #${order.number} · ${orderUrl(order)}${receiptLine}`,
    fileIds: receipt.id ? [receipt.id] : [],
    email: order.customer_email,
    template: 'order_update',
    vars: {
      number: order.number,
      status: 'Delivered',
      headline: `Order #${order.number}: delivered`,
      detail: text,
      buttonUrl: orderUrl(order),
      buttonLabel: 'View your order',
    },
  });
  if (sent.chat || sent.email)
    await event(
      order,
      'notified',
      [sent.chat && 'chat', sent.email && 'email'].filter(Boolean).join(' + '),
    );
  await maybeComplete(ws, order.id, userId);
  return fresh;
}

async function maybeComplete(ws, orderId, userId) {
  const order = await db('orders').where({ id: orderId }).first();
  if (!['paid', 'processing'].includes(order.status)) return;
  const items = await db('order_items').where({ order_id: order.id });
  const productIds = items.map((i) => i.product_id).filter(Boolean);
  const physical = productIds.length
    ? await db('products').whereIn('id', productIds).where({ kind: 'physical' }).first('id')
    : null;
  if (physical) return;
  if (items.some((i) => i.fulfil_status && i.fulfil_status !== 'delivered')) return;
  if (items.every((i) => !i.fulfil_status)) return;
  await setOrderStatus(ws, order, 'completed', { userId, notifyCustomer: false });
}

/**
 * Team action: send the receipt image for a delivered line to the customer's chat again. Throws with
 * the reason when the image can't be made, so the team sees what's wrong (D-160).
 */
export async function resendReceipt(ws, order, item) {
  if (item.fulfil_status !== 'delivered')
    throw new AppError('NOT_DELIVERED', 'Send this first; the receipt follows the delivery.', 409);
  if (!order.conversation_id)
    throw new AppError(
      'NO_CHAT',
      'This order wasn’t placed in a chat. Share the receipt from the order page instead.',
      409,
    );
  const delivery = json(item.delivery) ?? {};
  const receipt = await makeReceiptFile(ws, order, item, delivery);
  if (!receipt.id)
    throw new AppError(
      'RECEIPT_FAILED',
      receipt.error
        ? `The receipt image couldn’t be made: ${receipt.error}`
        : 'This chat can’t show images. The customer can download the receipt from the order page.',
      receipt.error ? 500 : 409,
    );
  const sent = await messageCustomer({
    workspace: ws,
    conversationId: order.conversation_id,
    text: `Your receipt for order #${order.number}.`,
    fileIds: [receipt.id],
  });
  if (!sent.chat)
    throw new AppError('CHAT_CLOSED', 'The chat isn’t open for messages right now.', 409);
  await event(order, 'notified', 'receipt image · chat');
  return true;
}

/** Team action: try automatic delivery again (after topping up the wallet, say). */
export async function retryItem(ws, order, item) {
  if (order.payment_status !== 'paid')
    throw new AppError('NOT_PAID', 'This order isn’t paid yet.', 409);
  if (item.fulfil_status === 'delivered')
    throw new AppError('ALREADY_DELIVERED', 'This was already delivered.', 409);
  // A failed provider request is final there: start a new one.
  const fresh = await setItem(item, {
    fulfil_status: 'pending',
    fulfil_ref: item.fulfil_status === 'failed' ? null : item.fulfil_ref,
    fulfil_attempts: 0,
  });
  await buy(ws, order, fresh);
  return db('order_items').where({ id: item.id }).first();
}

on('order.paid', async ({ orderId }) => {
  const has = await db('order_items')
    .where({ order_id: orderId, fulfil_status: 'pending' })
    .first('id');
  if (has) await enqueue('commerce.utility.fulfil', { orderId });
});

registerJob('commerce.utility.fulfil', async ({ orderId }) => fulfilOrder(orderId));

// A purchase refused for an account problem, tried again on its own (D-170). Each try is a new
// VTpass request: a refused one charged nothing.
registerJob('commerce.utility.autoretry', async ({ itemId }) => {
  const item = await db('order_items').where({ id: itemId }).first();
  if (!item || item.fulfil_status !== 'failed') return;
  const d = json(item.delivery) ?? {};
  if (!d.retrying) return;
  const { order, ws } = await load(item.order_id);
  if (!order || order.payment_status !== 'paid') return;
  await db('order_items')
    .where({ id: item.id })
    .update({ delivery: JSON.stringify({ ...d, autoRetries: Number(d.autoRetries ?? 0) + 1 }) });
  const fresh = await setItem(item, { fulfil_status: 'pending', fulfil_ref: null });
  await buy(ws, order, fresh);
});

registerJob('commerce.utility.requery', async ({ itemId }) => {
  const item = await db('order_items').where({ id: itemId }).first();
  if (!item || item.fulfil_status !== 'processing') return;
  const { order, ws } = await load(item.order_id);
  if (!order) return;
  await buy(ws, order, item);
});
