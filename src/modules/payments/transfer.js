/**
 * Bank transfer payments (D-114).
 *
 * Two kinds share one table (`bank_transfers`) and one public page (`/t/:token`):
 *   - `payment`: a business's customer pays an order or booking deposit. The money settles through
 *     the normal `payments` row (method `transfer`), so orders, deposits, receipts and payment alerts
 *     work exactly as for card payments.
 *   - `invoice`: a business pays one of the platform's invoices to the platform's bank account.
 *     Staff confirm it in Admin → Billing, which records a manual `billing_payments` row.
 *
 * Two modes for business payments:
 *   - `manual`: the business's own bank accounts. The customer says "I've paid" (sender name and an
 *     optional receipt), automatic checks read the receipt, and someone on the team confirms it after
 *     checking their bank app. A receipt alone never confirms a payment: receipts are easy to fake.
 *   - `automatic`: a one-time account number from Paystack (Pay with Transfer) or Flutterwave
 *     (dynamic virtual account). The gateway's webhook confirms it like any card payment.
 */
import crypto from 'node:crypto';
import { z } from 'zod';
import { db } from '../../db/knex.js';
import { checkoutEmail } from '../../lib/checkoutEmail.js';
import { env } from '../../config/env.js';
import { AppError, notFound } from '../../lib/errors.js';
import { newPublicId } from '../../lib/ids.js';
import { logger } from '../../lib/logger.js';
import { formatMoney } from '../../lib/money.js';
import { emit, on } from '../../lib/events.js';
import { enqueue } from '../../jobs/queue.js';
import { registerJob } from '../../jobs/registry.js';
import { getSetting } from '../platform/settings.service.js';
import { paymentDriver } from '../../adapters/payments/index.js';
import { signedUrl, readStored } from '../../adapters/storage/index.js';
import { emitToWorkspace } from '../../realtime/io.js';

const base = () => env.APP_URL.replace(/\/$/, '');
const parse = (v, d = {}) => (typeof v === 'string' ? JSON.parse(v) : (v ?? d));
const HOUR = 3600_000;

// ---------------------------------------------------------------- business settings

export const DEFAULT_BANK_TRANSFER = {
  enabled: false,
  // The business's own accounts, shown to customers in manual mode.
  accounts: [], // [{ bankName, accountNumber, accountName }]
  instructions: '',
  // 'off' | 'paystack' | 'flutterwave': a one-time account number per payment from that gateway.
  automatic: 'off',
  // Unpaid transfer requests expire after this many hours (manual mode).
  expireHours: 24,
  // Read uploaded receipts with AI (amount, account, date, reference) when an AI key is available.
  aiCheck: true,
};

const accountSchema = z.object({
  bankName: z.string().trim().min(2, 'Bank name').max(80),
  accountNumber: z
    .string()
    .trim()
    .regex(/^[0-9A-Z -]{4,34}$/i, 'Account number: digits only'),
  accountName: z.string().trim().min(2, 'Account name').max(120),
});

export const bankTransferSchema = z
  .object({
    enabled: z.boolean(),
    accounts: z.array(accountSchema).max(3),
    instructions: z.string().trim().max(600),
    automatic: z.enum(['off', 'paystack', 'flutterwave']),
    expireHours: z.number().int().min(1).max(168),
    aiCheck: z.boolean(),
  })
  .partial();

export const transferSettings = (ws) => ({
  ...DEFAULT_BANK_TRANSFER,
  ...(parse(ws?.settings).bankTransfer ?? {}),
});

export async function saveTransferSettings(ws, patch) {
  const fresh = await db('workspaces').where({ id: ws.id }).first('settings');
  const all = parse(fresh?.settings);
  const next = { ...DEFAULT_BANK_TRANSFER, ...(all.bankTransfer ?? {}), ...patch };
  if (next.enabled && !next.accounts.length && next.automatic === 'off')
    throw new AppError(
      'NO_ACCOUNTS',
      'Add at least one bank account (or turn on automatic account numbers) before switching bank transfer on.',
      422,
    );
  if (next.automatic !== 'off') {
    const acct = await automaticAccount(ws.id, next.automatic);
    if (!acct && !demoTransfers())
      throw new AppError(
        'GATEWAY_NEEDED',
        `Connect your ${next.automatic === 'paystack' ? 'Paystack' : 'Flutterwave'} account first (Settings → Payments).`,
        422,
      );
  }
  all.bankTransfer = next;
  await db('workspaces')
    .where({ id: ws.id })
    .update({ settings: JSON.stringify(all) });
  return next;
}

const demoTransfers = () => env.DEMO_MODE !== 'off';

/** Bank transfer is on and has somewhere for the money to go. */
export function transferAvailable(ws) {
  const s = transferSettings(ws);
  return Boolean(s.enabled && (s.accounts.length || s.automatic !== 'off'));
}

async function automaticAccount(workspaceId, provider) {
  return db('payment_accounts')
    .where({ workspace_id: workspaceId, provider, status: 'active' })
    .first();
}

// ---------------------------------------------------------------- helpers

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
/** Short, unambiguous code the payer writes in the transfer description ("PAY-7KQ2MX"). */
export function newCode() {
  const bytes = crypto.randomBytes(6);
  return `PAY-${[...bytes].map((b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('')}`;
}

export const transferUrl = (t) => `${base()}/t/${t.token}`;

export async function transferByToken(token) {
  if (!/^[A-Za-z0-9_-]{16,40}$/.test(String(token))) return null;
  return db('bank_transfers').where({ token }).first();
}

export async function transferById(publicId, where = {}) {
  const t = await db('bank_transfers')
    .where({ public_id: String(publicId), ...where })
    .first();
  if (!t) throw notFound('Transfer');
  return t;
}

// ---------------------------------------------------------------- starting a transfer

/**
 * Create a pending payment paid by bank transfer (order or booking deposit). Returns the `payments`
 * row; its `checkout_url` is the transfer page, so chat, booking and order flows link to it as usual.
 * @param {object} ws
 * @param {{purpose:'order'|'booking_deposit', orderId?:number, bookingId?:number, amount:number,
 *   currency:string, email?:string|null, phone?:string|null, name?:string|null,
 *   description:string, returnUrl:string}} p
 */
export async function startTransfer(ws, p) {
  const s = transferSettings(ws);
  if (!transferAvailable(ws))
    throw new AppError('NO_TRANSFER', 'This business doesn’t take bank transfers yet.', 409);
  const reference = `${{ order: 'ORD', document: 'INV' }[p.purpose] ?? 'DEP'}-${newPublicId()}`;
  const token = crypto.randomBytes(18).toString('base64url');
  const code = newCode();
  let mode = 'manual';
  let provider = 'transfer';
  let account = null;
  let accounts = s.accounts.map((a) => ({ ...a }));
  let expiresAt = new Date(Date.now() + s.expireHours * HOUR);
  let raw = null;

  if (s.automatic !== 'off') {
    account =
      (await automaticAccount(ws.id, s.automatic)) ??
      (demoTransfers() ? { id: null, provider: 'demo', workspace_id: ws.id } : null);
    if (account) {
      try {
        const driver = await paymentDriver(account);
        if (typeof driver.transferAccount !== 'function') throw new Error('not supported');
        // Paystack accounts last at most 8 hours; keep the window short so stale numbers aren't reused.
        const want = new Date(Date.now() + Math.min(s.expireHours, 8) * HOUR);
        const out = await driver.transferAccount({
          reference,
          amount: p.amount,
          currency: p.currency,
          email: checkoutEmail(p.email, reference),
          name: p.name,
          businessName: ws.name,
          expiresAt: want,
        });
        mode = 'automatic';
        provider = account.provider;
        accounts = [
          {
            bankName: out.bankName,
            accountNumber: out.accountNumber,
            accountName: out.accountName,
          },
        ];
        expiresAt = out.expiresAt ? new Date(out.expiresAt) : want;
        raw = { providerRef: out.providerRef ?? null };
      } catch (err) {
        logger.warn({ err: err.message, ws: ws.id }, 'automatic transfer account failed');
        if (!s.accounts.length)
          throw new AppError(
            'TRANSFER_ACCOUNT_FAILED',
            `We couldn’t get an account number for this payment: ${err.message}`,
            502,
          );
        account = null; // fall back to the business's own accounts
      }
    }
  }
  if (!accounts.length)
    throw new AppError('NO_TRANSFER', 'This business doesn’t take bank transfers yet.', 409);

  const [paymentId] = await db('payments').insert({
    public_id: newPublicId(),
    workspace_id: ws.id,
    account_id: mode === 'automatic' ? (account?.id ?? null) : null,
    provider,
    method: 'transfer',
    reference,
    purpose: p.purpose,
    order_id: p.orderId ?? null,
    booking_id: p.bookingId ?? null,
    document_id: p.documentId ?? null,
    amount: p.amount,
    currency: p.currency,
    status: 'pending',
    checkout_url: `${base()}/t/${token}`,
  });
  await db('bank_transfers').insert({
    public_id: newPublicId(),
    workspace_id: ws.id,
    kind: 'payment',
    payment_id: paymentId,
    token,
    mode,
    provider: mode === 'automatic' ? provider : null,
    code,
    amount: p.amount,
    currency: p.currency,
    accounts: JSON.stringify(accounts),
    return_url: String(p.returnUrl ?? '').slice(0, 500) || null,
    description: String(p.description ?? '').slice(0, 300),
    status: 'awaiting',
    expires_at: expiresAt,
    checks: raw ? JSON.stringify({ gateway: raw }) : null,
  });
  const payment = await db('payments').where({ id: paymentId }).first();
  await emit('payment.started', { workspaceId: ws.id, paymentId });
  return payment;
}

/**
 * A transfer request for one of the platform's invoices (reused while it's still open).
 */
export async function startInvoiceTransfer(ws, invoice, { returnPath = 'billing' } = {}) {
  if (invoice.status !== 'open')
    throw new AppError('INVOICE_CLOSED', 'This invoice is already settled.', 409);
  const cfg = (await getSetting('billing')).bankTransfer ?? {};
  const accounts = (cfg.accounts ?? []).filter(
    (a) => !a.currency || a.currency === invoice.currency,
  );
  if (!cfg.enabled || !accounts.length)
    throw new AppError(
      'NO_TRANSFER',
      'Paying by bank transfer isn’t available for this invoice. Please pay by card.',
      409,
    );
  const open = await db('bank_transfers')
    .where({ kind: 'invoice', invoice_id: invoice.id })
    .whereIn('status', ['awaiting', 'claimed'])
    .orderBy('id', 'desc')
    .first();
  if (open) return open;
  const token = crypto.randomBytes(18).toString('base64url');
  await db('bank_transfers').insert({
    public_id: newPublicId(),
    workspace_id: ws.id,
    kind: 'invoice',
    invoice_id: invoice.id,
    token,
    mode: 'manual',
    code: invoice.number.slice(0, 20),
    amount: invoice.total,
    currency: invoice.currency,
    accounts: JSON.stringify(accounts.map(({ currency: _c, ...a }) => a)),
    return_url: `${base()}/app/w/${ws.public_id}/${returnPath}`.slice(0, 500),
    description: `Invoice ${invoice.number}`,
    status: 'awaiting',
    // Invoice transfers don't expire: the invoice's own due date and dunning decide.
    expires_at: null,
  });
  return db('bank_transfers').where({ token }).first();
}

// ---------------------------------------------------------------- the payer says "I've paid"

export const claimSchema = z.object({
  senderName: z.string().trim().min(2, 'The name on the account you paid from').max(160),
  senderBank: z.string().trim().max(80).optional().default(''),
  note: z.string().trim().max(500).optional().default(''),
  receipt: z
    .object({
      filename: z.string().max(200).optional().default('receipt'),
      data: z.string().max(8_000_000), // base64
    })
    .nullable()
    .optional(),
});

const RECEIPT_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'application/pdf'];

export async function claimTransfer(t, input, { userId = null } = {}) {
  if (t.status === 'claimed')
    throw new AppError('ALREADY_CLAIMED', 'We already have your payment details.', 409);
  if (t.status !== 'awaiting')
    throw new AppError('TRANSFER_CLOSED', `This transfer is ${t.status}.`, 409);
  if (t.mode === 'automatic')
    throw new AppError(
      'AUTOMATIC',
      'This account number confirms itself as soon as the money arrives. No need to send proof.',
      409,
    );
  const body = claimSchema.parse(input);
  const patch = {
    status: 'claimed',
    sender_name: body.senderName,
    sender_bank: body.senderBank || null,
    sender_note: body.note || null,
    claimed_at: new Date(),
  };
  if (body.receipt?.data) {
    const buffer = Buffer.from(body.receipt.data.replace(/^data:[^,]+,/, ''), 'base64');
    const { storeUpload } = await import('../system/files.service.js');
    const file = await storeUpload({
      buffer,
      filename: body.receipt.filename,
      allowed: RECEIPT_TYPES,
      maxBytes: 5 * 1024 * 1024,
      workspaceId: t.workspace_id,
      userId,
      purpose: 'transfer-receipt',
      visibility: 'private',
    });
    patch.receipt_file = file.id;
    patch.receipt_mime = file.mime;
    patch.receipt_hash = crypto.createHash('sha256').update(buffer).digest('hex');
  }
  const n = await db('bank_transfers').where({ id: t.id, status: 'awaiting' }).update(patch);
  if (!n) throw new AppError('TRANSFER_CLOSED', 'This transfer was already updated.', 409);
  const fresh = await db('bank_transfers').where({ id: t.id }).first();
  // Fast checks now (duplicate receipt, sender); the AI read runs as a job.
  await db('bank_transfers')
    .where({ id: t.id })
    .update({ checks: JSON.stringify(await basicChecks(fresh)), checked_at: new Date() });
  if (fresh.receipt_file) await enqueue('payments.transfer.check', { transferId: t.id });
  // A booking waiting for its deposit stays held while the team checks the transfer.
  if (fresh.payment_id) {
    const p = await db('payments').where({ id: fresh.payment_id }).first();
    if (p?.booking_id)
      await db('bookings')
        .where({ id: p.booking_id, status: 'pending_deposit' })
        .update({ hold_expires_at: null });
  }
  await announceClaim(fresh);
  return db('bank_transfers').where({ id: t.id }).first();
}

async function announceClaim(t) {
  const amount = formatMoney(t.amount, t.currency);
  if (t.kind === 'invoice') {
    const ws = await db('workspaces').where({ id: t.workspace_id }).first('name');
    const { notify } = await import('../notifications/service.js');
    const staff = await db('users')
      .whereNotNull('platform_role')
      .whereNull('deleted_at')
      .pluck('id');
    for (const userId of staff)
      await notify({
        userId,
        type: 'billing',
        title: `Bank transfer to confirm: ${amount}`,
        body: `${ws?.name ?? 'A workspace'} says they paid ${t.description} (${t.sender_name}).`,
        link: '/app/admin/billing?tab=transfers',
        urgent: true,
      });
    return;
  }
  const ws = await db('workspaces').where({ id: t.workspace_id }).first();
  const { notifyWorkspace } = await import('../notifications/service.js');
  await notifyWorkspace(ws.id, ['owner', 'admin'], {
    type: 'transfer_claimed',
    title: `Check your bank: ${amount} transfer`,
    body: `${t.sender_name} says they paid ${t.description}. Confirm it once you see the money.`,
    link: `/app/w/${ws.public_id}/orders/transfers`,
    urgent: true,
  });
  emitToWorkspace(ws.id, 'transfer.claimed', { id: t.public_id, amount });
  await emit('payment.transfer_claimed', { workspaceId: ws.id, transferId: t.id });
}

// ---------------------------------------------------------------- automatic checks

const digits = (s) => String(s ?? '').replace(/\D/g, '');
const words = (s) =>
  String(s ?? '')
    .toLowerCase()
    .replace(/[^a-z\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 2);

/** Checks that need no AI: duplicate receipt, sender name present. */
async function basicChecks(t) {
  const checks = [];
  if (t.receipt_hash) {
    const dup = await db('bank_transfers')
      .where({ receipt_hash: t.receipt_hash })
      .whereNot({ id: t.id })
      .whereNot({ status: 'rejected' })
      .first('public_id', 'workspace_id');
    checks.push({
      key: 'duplicate',
      ok: !dup,
      label: dup
        ? 'This exact receipt was already sent for another payment. It may be reused.'
        : 'Receipt hasn’t been used before',
    });
  } else
    checks.push({
      key: 'receipt',
      ok: null,
      label: 'No receipt uploaded: check your bank app for the sender’s name and amount',
    });
  const gateway = parse(t.checks, null)?.gateway;
  return gateway ? { gateway, list: checks } : { list: checks };
}

let receiptReader = readReceiptWithAi;
/** Tests swap the AI receipt reader. */
export function setReceiptReader(fn) {
  receiptReader = fn ?? readReceiptWithAi;
}

/**
 * Ask a vision-capable model to read the receipt. Returns null when no AI key is available (Demo
 * Mode), the file isn't an image, or the model can't read it.
 */
async function readReceiptWithAi(t, buffer, mime) {
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(mime)) return null;
  const { resolveChat } = await import('../ai/resolve.js');
  const { recordUsage, chatCostMicros } = await import('../ai/metering.js');
  const ai = await getSetting('ai');
  const ws = await db('workspaces').where({ id: t.workspace_id }).first();
  const provider = ai.defaults.provider;
  let resolved;
  try {
    resolved = await resolveChat(ws, { provider, model: ai.defaults.model });
  } catch {
    return null;
  }
  if (resolved.keySource === 'mock') return null;
  const b64 = buffer.toString('base64');
  const image =
    resolved.provider === 'anthropic'
      ? { type: 'image', source: { type: 'base64', media_type: mime, data: b64 } }
      : resolved.provider === 'openai'
        ? { type: 'image_url', image_url: { url: `data:${mime};base64,${b64}` } }
        : null;
  if (!image) return null;
  const text =
    'Read this bank transfer receipt or screenshot. Reply with JSON only, no prose: ' +
    '{"isReceipt":boolean,"amount":number|null (major units, e.g. 15000.50),"currency":string|null,' +
    '"recipientAccount":string|null,"recipientName":string|null,"senderName":string|null,' +
    '"date":"YYYY-MM-DD"|null,"narration":string|null,"status":"successful"|"pending"|"failed"|"unknown"}';
  const out = await resolved.driver.chat({
    model: resolved.model,
    system: 'You extract fields from payment receipts. Output strict JSON.',
    messages: [
      {
        role: 'user',
        content:
          resolved.provider === 'anthropic'
            ? [image, { type: 'text', text }]
            : [{ type: 'text', text }, image],
      },
    ],
    maxTokens: 400,
  });
  const u = out.usage ?? {};
  await recordUsage({
    workspaceId: ws.id,
    botId: null,
    kind: 'chat',
    provider: resolved.provider,
    model: resolved.model,
    input: u.input ?? 0,
    output: u.output ?? 0,
    costMicros: chatCostMicros(ai, resolved.model, u.input ?? 0, u.output ?? 0),
    keySource: resolved.keySource,
  }).catch(() => {});
  const m = String(out.text ?? '').match(/\{[\s\S]*\}/);
  if (!m) return null;
  try {
    return JSON.parse(m[0]);
  } catch {
    return null;
  }
}

/** Compare what the receipt says with what we expected. Pure: exported for tests. */
export function compareReceipt(t, read) {
  const list = [];
  if (!read) return list;
  if (read.isReceipt === false) {
    list.push({ key: 'ai_receipt', ok: false, label: 'This doesn’t look like a payment receipt' });
    return list;
  }
  if (read.amount != null) {
    const got = Math.round(Number(read.amount) * 100);
    const ok = got >= Number(t.amount);
    list.push({
      key: 'amount',
      ok,
      label: ok
        ? `Amount on the receipt matches (${formatMoney(got, t.currency)})`
        : `Receipt shows ${formatMoney(got, t.currency)}, expected ${formatMoney(t.amount, t.currency)}`,
    });
  }
  const accounts = parse(t.accounts, []);
  if (read.recipientAccount) {
    const tail = digits(read.recipientAccount).slice(-4);
    const ok = Boolean(tail) && accounts.some((a) => digits(a.accountNumber).endsWith(tail));
    list.push({
      key: 'account',
      ok,
      label: ok
        ? 'Paid into your account'
        : `Receipt shows account ••${tail || '?'}, not one of yours`,
    });
  }
  if (read.date) {
    const when = new Date(`${read.date}T12:00:00Z`);
    const created = new Date(t.created_at ?? Date.now());
    const ok =
      !Number.isNaN(when.getTime()) &&
      when.getTime() >= created.getTime() - 2 * 86400_000 &&
      when.getTime() <= Date.now() + 86400_000;
    list.push({
      key: 'date',
      ok,
      label: ok ? `Dated ${read.date}` : `Receipt is dated ${read.date}: older than this order`,
    });
  }
  if (read.status && read.status !== 'unknown') {
    const ok = read.status === 'successful';
    list.push({
      key: 'status',
      ok,
      label: ok ? 'Receipt says successful' : `Receipt says ${read.status}`,
    });
  }
  const narr = String(read.narration ?? '').toUpperCase();
  if (narr) {
    const ok = narr.replace(/\s/g, '').includes(t.code.replace(/\s/g, '').toUpperCase());
    list.push({
      key: 'code',
      ok: ok ? true : null,
      label: ok ? `Description includes ${t.code}` : `Description doesn’t mention ${t.code}`,
    });
  }
  if (read.senderName && t.sender_name) {
    const a = new Set(words(read.senderName));
    const ok = words(t.sender_name).some((w) => a.has(w));
    list.push({
      key: 'sender',
      ok: ok ? true : null,
      label: ok
        ? 'Sender name matches what they told us'
        : `Receipt sender is “${String(read.senderName).slice(0, 60)}”`,
    });
  }
  return list;
}

/** Overall read of the checks: 'looks_good' | 'warning' | 'unchecked'. Never a confirmation. */
export function verdict(checks) {
  const list = checks?.list ?? [];
  if (list.some((c) => c.ok === false)) return 'warning';
  if (list.some((c) => ['amount', 'account'].includes(c.key) && c.ok)) return 'looks_good';
  return 'unchecked';
}

export async function checkReceipt(transferId) {
  const t = await db('bank_transfers').where({ id: transferId }).first();
  if (!t?.receipt_file || t.status !== 'claimed') return;
  const current = parse(t.checks, {});
  const list = (current.list ?? []).filter((c) => !c.ai);
  let aiOn = true;
  if (t.kind === 'payment') {
    const ws = await db('workspaces').where({ id: t.workspace_id }).first('settings');
    aiOn = transferSettings(ws).aiCheck;
  }
  if (aiOn) {
    try {
      const file = await db('files').where({ public_id: t.receipt_file }).first();
      const buffer = file ? await readStored(file.storage_key, file.driver) : null;
      const read = buffer ? await receiptReader(t, buffer, t.receipt_mime) : null;
      const found = compareReceipt(t, read).map((c) => ({ ...c, ai: true }));
      list.push(
        ...(found.length
          ? found
          : [
              {
                key: 'ai',
                ok: null,
                ai: true,
                label: 'Couldn’t read the receipt automatically: check it yourself',
              },
            ]),
      );
      if (read) current.read = read;
    } catch (err) {
      logger.warn({ err: err.message, transfer: t.public_id }, 'receipt check failed');
    }
  }
  await db('bank_transfers')
    .where({ id: t.id })
    .update({ checks: JSON.stringify({ ...current, list }), checked_at: new Date() });
}

registerJob('payments.transfer.check', async ({ transferId }) => checkReceipt(transferId));

// ---------------------------------------------------------------- confirm / reject

/**
 * The team (or staff, for invoices) saw the money: settle the payment or the invoice.
 * @param {object} t bank_transfers row
 * @param {{ userId?: number|null, via?: 'owner'|'admin'|'auto' }} opts
 */
export async function confirmTransfer(t, { userId = null, via = 'owner' } = {}) {
  if (t.status === 'confirmed') return t;
  if (!['awaiting', 'claimed', 'expired'].includes(t.status))
    throw new AppError('TRANSFER_CLOSED', `This transfer is ${t.status}.`, 409);
  const n = await db('bank_transfers')
    .where({ id: t.id })
    .whereIn('status', ['awaiting', 'claimed', 'expired'])
    .update({ status: 'confirmed', decided_at: new Date(), decided_by: userId, decided_via: via });
  if (!n) return db('bank_transfers').where({ id: t.id }).first();
  if (t.kind === 'payment') {
    const { settlePayment } = await import('./service.js');
    const payment = await db('payments').where({ id: t.payment_id }).first();
    if (payment && payment.status !== 'succeeded') {
      // A rejected or expired transfer can still be confirmed if the money turns up later.
      if (payment.status !== 'pending')
        await db('payments').where({ id: payment.id }).update({ status: 'pending' });
      await settlePayment(
        { ...payment, status: 'pending' },
        { status: 'succeeded', raw: { transfer: t.public_id, confirmedBy: userId, via } },
        { verified: true },
      );
    }
  } else {
    const { recordManualPayment } = await import('../billing/service.js');
    const invoice = await db('invoices').where({ id: t.invoice_id }).first();
    if (invoice?.status === 'open')
      await recordManualPayment(invoice, {
        method: 'transfer',
        reference: `bt_${t.public_id.toLowerCase()}`,
        note: `Bank transfer from ${t.sender_name ?? 'customer'}`,
        userId,
      });
  }
  return db('bank_transfers').where({ id: t.id }).first();
}

export const rejectSchema = z.object({
  reason: z.string().trim().min(3, 'Tell them why').max(300),
});

export async function rejectTransfer(t, { reason, userId = null, via = 'owner' }) {
  if (!['awaiting', 'claimed'].includes(t.status))
    throw new AppError('TRANSFER_CLOSED', `This transfer is ${t.status}.`, 409);
  await db('bank_transfers').where({ id: t.id }).update({
    status: 'rejected',
    reject_reason: reason,
    decided_at: new Date(),
    decided_by: userId,
    decided_via: via,
  });
  if (t.kind === 'payment') {
    const payment = await db('payments').where({ id: t.payment_id }).first();
    if (payment?.status === 'pending') {
      const { settlePayment } = await import('./service.js');
      await settlePayment(payment, { status: 'failed', raw: { transfer: t.public_id, reason } });
    }
    if (payment?.booking_id)
      // Give them an hour to sort it out before the slot is released.
      await db('bookings')
        .where({ id: payment.booking_id, status: 'pending_deposit' })
        .update({ hold_expires_at: new Date(Date.now() + HOUR) });
    await tellPayer(t, payment, reason);
  } else {
    const ws = await db('workspaces').where({ id: t.workspace_id }).first();
    const { notifyWorkspace } = await import('../notifications/service.js');
    await notifyWorkspace(ws.id, ['owner', 'admin'], {
      type: 'billing',
      title: 'We couldn’t find your bank transfer',
      body: `${t.description}: ${reason}`,
      link: `/app/w/${ws.public_id}/billing`,
    });
  }
  return db('bank_transfers').where({ id: t.id }).first();
}

/** Tell the customer their transfer wasn't found (chat and/or email), with a link to try again. */
async function tellPayer(t, payment, reason) {
  if (!payment) return;
  const ws = await db('workspaces').where({ id: payment.workspace_id }).first();
  const { messageCustomer } = await import('../commerce/customers.js');
  let conversationId = null;
  let order = null;
  if (payment.order_id) {
    order = await db('orders').where({ id: payment.order_id }).first();
    conversationId = order?.conversation_id ?? null;
  } else if (payment.booking_id) {
    const b = await db('bookings').where({ id: payment.booking_id }).first();
    conversationId = b?.conversation_id ?? null;
  }
  const again = t.return_url ?? transferUrl(t);
  const detail = `We couldn’t confirm your bank transfer of ${formatMoney(t.amount, t.currency)} for ${t.description}: ${reason}.`;
  try {
    await messageCustomer({
      workspace: ws,
      conversationId,
      text: `${detail} You can try again here: ${again}`,
      email: order?.customer_email ?? null,
      template: order ? 'order_update' : null,
      vars: order
        ? {
            number: order.number,
            status: 'Payment not received',
            headline: `Order #${order.number}: payment not received`,
            detail,
            buttonUrl: again,
            buttonLabel: 'Pay again',
          }
        : {},
    });
  } catch (err) {
    logger.warn({ err: err.message }, 'transfer rejection message failed');
  }
}

// ---------------------------------------------------------------- expiry

/** Unclaimed manual transfers past their time: close them (and their payment). */
export async function expireTransfers(now = new Date()) {
  const rows = await db('bank_transfers')
    .where({ status: 'awaiting' })
    .whereNotNull('expires_at')
    .where('expires_at', '<=', now)
    .limit(200);
  for (const t of rows) {
    await db('bank_transfers')
      .where({ id: t.id, status: 'awaiting' })
      .update({ status: 'expired' });
    // Automatic accounts may still receive a late payment: the webhook settles it regardless.
    if (t.payment_id && t.mode === 'manual')
      await db('payments')
        .where({ id: t.payment_id, status: 'pending' })
        .update({ status: 'expired' });
  }
  return rows.length;
}

registerJob('payments.transfers.expire', async () => {
  await expireTransfers();
});

/** Webhook settled an automatic transfer: close the request too. */
async function onSettled({ paymentId }) {
  const t = await db('bank_transfers').where({ payment_id: paymentId }).first();
  if (!t || ['confirmed', 'rejected'].includes(t.status)) return;
  const p = await db('payments').where({ id: paymentId }).first('status');
  if (p?.status === 'succeeded')
    await db('bank_transfers')
      .where({ id: t.id })
      .update({ status: 'confirmed', decided_at: new Date(), decided_via: 'auto' });
}
on('payment.succeeded', onSettled);

// ---------------------------------------------------------------- views

/** Where the money is for (order, booking deposit, invoice), for queues and the public page. */
export async function transferContext(t) {
  if (t.kind === 'invoice') {
    const inv = await db('invoices').where({ id: t.invoice_id }).first('number', 'public_id');
    const ws = await db('workspaces').where({ id: t.workspace_id }).first('name', 'public_id');
    return {
      type: 'invoice',
      label: `Invoice ${inv?.number ?? ''}`.trim(),
      invoiceId: inv?.public_id ?? null,
      workspace: ws ? { id: ws.public_id, name: ws.name } : null,
    };
  }
  const p = t.payment_id ? await db('payments').where({ id: t.payment_id }).first() : null;
  if (p?.order_id) {
    const o = await db('orders')
      .where({ id: p.order_id })
      .first('public_id', 'number', 'customer_name', 'customer_phone');
    return {
      type: 'order',
      label: `Order #${o?.number ?? ''}`,
      orderId: o?.public_id ?? null,
      customer: o?.customer_name ?? o?.customer_phone ?? null,
      paymentStatus: p.status,
    };
  }
  if (p?.booking_id) {
    const b = await db('bookings')
      .where({ id: p.booking_id })
      .first('public_id', 'customer_name', 'customer_phone');
    return {
      type: 'booking',
      label: 'Booking deposit',
      bookingId: b?.public_id ?? null,
      customer: b?.customer_name ?? b?.customer_phone ?? null,
      paymentStatus: p.status,
    };
  }
  return { type: 'payment', label: t.description, paymentStatus: p?.status ?? null };
}

export async function serializeTransfer(t, { withReceipt = true } = {}) {
  const checks = parse(t.checks, {});
  let receipt = null;
  if (withReceipt && t.receipt_file) {
    const file = await db('files').where({ public_id: t.receipt_file }).first('storage_key');
    if (file) receipt = { url: signedUrl(file.storage_key, 3600), mime: t.receipt_mime };
  }
  return {
    id: t.public_id,
    kind: t.kind,
    mode: t.mode,
    provider: t.provider,
    code: t.code,
    amount: Number(t.amount),
    currency: t.currency,
    amountLabel: formatMoney(t.amount, t.currency),
    accounts: parse(t.accounts, []),
    description: t.description,
    status: t.status,
    senderName: t.sender_name,
    senderBank: t.sender_bank,
    senderNote: t.sender_note,
    claimedAt: t.claimed_at,
    receipt,
    checks: checks.list ?? [],
    verdict: verdict(checks),
    expiresAt: t.expires_at,
    decidedAt: t.decided_at,
    decidedVia: t.decided_via,
    rejectReason: t.reject_reason,
    url: transferUrl(t),
    for: await transferContext(t),
    createdAt: t.created_at,
  };
}

/** The business's queue (or staff's, with `kind: 'invoice'` and no workspace). */
export async function listTransfers({ workspaceId = null, kind = 'payment', status = 'open' }) {
  const q = db('bank_transfers').where({ kind });
  if (workspaceId) q.where({ workspace_id: workspaceId });
  if (status === 'open') q.where({ status: 'claimed' });
  else if (status === 'awaiting') q.where({ status: 'awaiting' });
  else if (status !== 'all') q.where({ status });
  const rows = await q.orderBy('id', 'desc').limit(100);
  return Promise.all(rows.map((t) => serializeTransfer(t)));
}

export async function transferCounts(workspaceId) {
  const rows = await db('bank_transfers')
    .where({ workspace_id: workspaceId, kind: 'payment' })
    .whereIn('status', ['awaiting', 'claimed'])
    .groupBy('status')
    .select('status')
    .count({ n: '*' });
  const c = Object.fromEntries(rows.map((r) => [r.status, Number(r.n)]));
  return { claimed: c.claimed ?? 0, awaiting: c.awaiting ?? 0 };
}
