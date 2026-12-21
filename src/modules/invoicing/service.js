/**
 * Quotes and invoices a business sends its customers (D-179).
 *
 * - Lines carry qty, unit price (minor units) and an optional tax rate; totals are computed here.
 * - Each document has a public link `/d/:token`: the customer views it, signs (typed name + drawn
 *   signature, stored as a private PNG with the signer's IP and a SHA-256 of what they signed),
 *   accepts or declines a quote, and pays an invoice through the business's own payment account
 *   (`startPayment` purpose `document`) or bank transfer.
 * - Accepting a quote can turn it into an invoice in one click.
 * - Sent by email and, when the customer has an open chat (WhatsApp/SMS/web), in the chat too.
 * - Job `invoicing.tick` (hourly): overdue reminders (up to 3, every 3 days) and expired quotes.
 */
import crypto from 'node:crypto';
import { db } from '../../db/knex.js';
import { env } from '../../config/env.js';
import { AppError, notFound } from '../../lib/errors.js';
import { emit } from '../../lib/events.js';
import { newPublicId } from '../../lib/ids.js';
import { logger } from '../../lib/logger.js';
import { formatMoney } from '../../lib/money.js';
import { registerJob } from '../../jobs/registry.js';
import { brandedPdf, logoFromKey, PILL, pdfDay } from '../../lib/brandedPdf.js';
import { brandKit } from '../content/brandkit.js';
import { notifyWorkspace } from '../notifications/service.js';
import { registerPaymentHandler, startPayment } from '../payments/service.js';
import { resolveCustomer } from '../commerce/customers.js';

const base = () => env.APP_URL.replace(/\/$/, '');
const json = (v, d = null) => (v == null ? d : typeof v === 'string' ? JSON.parse(v) : v);
export const docUrl = (d) => `${base()}/d/${d.token}`;
const LABEL = { quote: 'Quote', invoice: 'Invoice' };
const PREFIX = { quote: 'Q', invoice: 'INV' };
export const docNumber = (d) => `${PREFIX[d.kind]}-${String(d.number).padStart(4, '0')}`;
const day = (d) => (d ? new Date(d).toISOString().slice(0, 10) : null);
const today = () => new Date().toISOString().slice(0, 10);

/** Totals in minor units. Tax per line (rate in %), discount off the subtotal. */
export function totalsOf(lines, discount = 0) {
  let subtotal = 0;
  let tax = 0;
  for (const l of lines) {
    const amount = Math.round(Number(l.qty) * Number(l.unitPrice));
    subtotal += amount;
    tax += Math.round((amount * Number(l.taxRate ?? 0)) / 100);
  }
  const off = Math.min(Math.max(0, Math.round(Number(discount) || 0)), subtotal);
  return { subtotal, discount: off, tax, total: subtotal - off + tax };
}

/** What a signature covers: if any of this changes after signing, the hash no longer matches. */
export function signedHash(d) {
  const body = JSON.stringify({
    kind: d.kind,
    number: d.number,
    currency: d.currency,
    customer: [d.customer_name, d.customer_email, d.customer_phone],
    lines: json(d.lines, []),
    totals: [d.subtotal, d.discount, d.tax, d.total],
    terms: d.terms ?? '',
    dates: [day(d.issue_date), day(d.due_date), day(d.valid_until)],
  });
  return crypto.createHash('sha256').update(body).digest('hex');
}

export function overdue(d) {
  return (
    d.kind === 'invoice' &&
    ['sent', 'viewed', 'accepted'].includes(d.status) &&
    d.due_date &&
    day(d.due_date) < today()
  );
}

export function serializeDocument(d, extra = {}) {
  return {
    id: d.public_id,
    kind: d.kind,
    number: docNumber(d),
    title: d.title,
    status: overdue(d) ? 'overdue' : d.status,
    rawStatus: d.status,
    customer: {
      name: d.customer_name,
      email: d.customer_email,
      phone: d.customer_phone,
      address: d.customer_address,
    },
    contactId: extra.contactPublicId ?? null,
    currency: d.currency,
    lines: json(d.lines, []),
    subtotal: Number(d.subtotal),
    discount: Number(d.discount),
    tax: Number(d.tax),
    total: Number(d.total),
    amountPaid: Number(d.amount_paid),
    balance: Math.max(0, Number(d.total) - Number(d.amount_paid)),
    issueDate: day(d.issue_date),
    dueDate: day(d.due_date),
    validUntil: day(d.valid_until),
    notes: d.notes,
    terms: d.terms,
    requireSignature: Boolean(d.require_signature),
    url: docUrl(d),
    sentAt: d.sent_at,
    viewedAt: d.viewed_at,
    acceptedAt: d.accepted_at,
    declinedAt: d.declined_at,
    declineReason: d.decline_reason,
    signedAt: d.signed_at,
    signerName: d.signer_name,
    signatureValid: d.signed_at ? d.signed_hash === signedHash(d) : null,
    paidAt: d.paid_at,
    paidNote: d.paid_note,
    convertedFrom: extra.convertedFrom ?? null,
    convertedTo: extra.convertedTo ?? null,
    createdAt: d.created_at,
  };
}

export async function getDocument(ws, publicId) {
  const d = await db('sales_documents').where({ workspace_id: ws.id, public_id: publicId }).first();
  if (!d) throw notFound('Document');
  return d;
}

export async function documentDetail(d) {
  const [contact, from, to] = await Promise.all([
    d.contact_id ? db('contacts').where({ id: d.contact_id }).first('public_id') : null,
    d.converted_from_id
      ? db('sales_documents')
          .where({ id: d.converted_from_id })
          .first('public_id', 'kind', 'number')
      : null,
    db('sales_documents').where({ converted_from_id: d.id }).first('public_id', 'kind', 'number'),
  ]);
  const ref = (x) => (x ? { id: x.public_id, number: docNumber(x) } : null);
  return serializeDocument(d, {
    contactPublicId: contact?.public_id ?? null,
    convertedFrom: ref(from),
    convertedTo: ref(to),
  });
}

export async function listDocuments(ws, { kind, status, q, limit = 100 } = {}) {
  const query = db('sales_documents').where({ workspace_id: ws.id }).orderBy('id', 'desc');
  if (kind) query.where({ kind });
  if (status === 'overdue')
    query
      .where({ kind: 'invoice' })
      .whereIn('status', ['sent', 'viewed', 'accepted'])
      .where('due_date', '<', today());
  else if (status === 'unpaid')
    query.where({ kind: 'invoice' }).whereIn('status', ['sent', 'viewed', 'accepted']);
  else if (status) query.where({ status });
  if (q)
    query.where((w) =>
      w
        .where('customer_name', 'like', `%${q}%`)
        .orWhere('customer_email', 'like', `%${q}%`)
        .orWhere('title', 'like', `%${q}%`),
    );
  const rows = await query.limit(Math.min(limit, 500));
  const invoices = await db('sales_documents')
    .where({ workspace_id: ws.id, kind: 'invoice' })
    .whereNotIn('status', ['draft', 'void'])
    .select('status', 'total', 'amount_paid', 'due_date', 'currency');
  const stats = {};
  for (const r of invoices) {
    const s = (stats[r.currency] ??= { outstanding: 0, overdue: 0, paid: 0 });
    const left = Number(r.total) - Number(r.amount_paid);
    if (r.status === 'paid') s.paid += Number(r.total);
    else {
      s.outstanding += left;
      if (r.due_date && day(r.due_date) < today()) s.overdue += left;
    }
  }
  return { documents: rows.map((r) => serializeDocument(r)), stats };
}

async function nextNumber(trx, wsId, kind) {
  const row = await trx('sales_documents')
    .where({ workspace_id: wsId, kind })
    .max({ n: 'number' })
    .first();
  return Number(row?.n ?? 0) + 1;
}

function fields(ws, body) {
  const lines = (body.lines ?? []).map((l) => ({
    name: String(l.name).slice(0, 200),
    description: l.description ? String(l.description).slice(0, 500) : '',
    qty: Number(l.qty),
    unitPrice: Math.round(Number(l.unitPrice)),
    taxRate: Number(l.taxRate ?? 0),
  }));
  const t = totalsOf(lines, body.discount ?? 0);
  return {
    lines: JSON.stringify(lines),
    ...t,
    ...(body.currency ? { currency: body.currency.toUpperCase() } : {}),
    ...(body.title !== undefined ? { title: body.title || null } : {}),
    ...(body.notes !== undefined ? { notes: body.notes || null } : {}),
    ...(body.terms !== undefined ? { terms: body.terms || null } : {}),
    ...(body.issueDate ? { issue_date: body.issueDate } : {}),
    ...(body.dueDate !== undefined ? { due_date: body.dueDate || null } : {}),
    ...(body.validUntil !== undefined ? { valid_until: body.validUntil || null } : {}),
    ...(body.requireSignature !== undefined
      ? { require_signature: Boolean(body.requireSignature) }
      : {}),
  };
}

async function customerFields(ws, c = {}) {
  if (!c) return {};
  let contact = null;
  if (c.contactId)
    contact = await db('contacts').where({ workspace_id: ws.id, public_id: c.contactId }).first();
  const name = c.name ?? contact?.name ?? null;
  const email = c.email ?? contact?.email ?? null;
  const phone = c.phone ?? contact?.phone_e164 ?? null;
  if (!contact && (name || email || phone))
    contact = await resolveCustomer(ws, { name, email, phone }, 'invoice').catch(() => null);
  return {
    contact_id: contact?.id ?? null,
    customer_name: name,
    customer_email: email,
    customer_phone: phone,
    customer_address: c.address ?? null,
  };
}

export async function createDocument(ws, body, { userId = null } = {}) {
  const terms = (json(ws.settings, {}).invoicing ?? {}).defaultTerms ?? null;
  const cust = await customerFields(ws, body.customer);
  const id = await db.transaction(async (trx) => {
    const number = await nextNumber(trx, ws.id, body.kind);
    const days = body.kind === 'invoice' ? 7 : 14;
    const later = new Date(Date.now() + days * 86400_000).toISOString().slice(0, 10);
    const [rowId] = await trx('sales_documents').insert({
      public_id: newPublicId(),
      workspace_id: ws.id,
      kind: body.kind,
      number,
      currency: (body.currency ?? ws.currency ?? 'NGN').toUpperCase(),
      issue_date: today(),
      due_date: body.kind === 'invoice' ? later : null,
      valid_until: body.kind === 'quote' ? later : null,
      terms,
      require_signature: body.kind === 'quote',
      token: crypto.randomBytes(18).toString('base64url'),
      created_by: userId,
      status: 'draft',
      ...cust,
      ...fields(ws, body),
    });
    return rowId;
  });
  return db('sales_documents').where({ id }).first();
}

const LOCKED = ['paid', 'void'];

export async function updateDocument(ws, d, body) {
  if (LOCKED.includes(d.status) || (d.kind === 'quote' && d.status === 'accepted'))
    throw new AppError(
      'LOCKED',
      d.status === 'paid'
        ? 'This invoice is paid and can’t be changed.'
        : d.status === 'void'
          ? 'This document was cancelled.'
          : 'This quote was accepted. Turn it into an invoice to bill the customer.',
      409,
    );
  const patch = {
    ...(body.lines ? fields(ws, body) : fields(ws, { ...body, lines: json(d.lines, []) })),
    ...(body.customer ? await customerFields(ws, body.customer) : {}),
  };
  // Changing a signed document voids the signature: the customer signs the new version.
  if (d.signed_at)
    Object.assign(patch, {
      signed_at: null,
      signer_name: null,
      signer_ip: null,
      signed_hash: null,
      signature_file_id: null,
    });
  if (d.status === 'declined' || d.status === 'expired')
    patch.status = d.sent_at ? 'sent' : 'draft';
  await db('sales_documents').where({ id: d.id }).update(patch);
  return db('sales_documents').where({ id: d.id }).first();
}

/** An open chat with this customer we can message in (WhatsApp, SMS, Messenger, web…). */
async function openConversation(d) {
  if (!d.contact_id) return null;
  return db('conversations')
    .where({ workspace_id: d.workspace_id, contact_id: d.contact_id })
    .whereNot('status', 'closed')
    .orderBy('last_message_at', 'desc')
    .orderBy('id', 'desc')
    .first('id');
}

function messageText(ws, d) {
  const amount = formatMoney(d.total, d.currency);
  return d.kind === 'quote'
    ? `Here is your quote ${docNumber(d)} from ${ws.name} for ${amount}. You can review and accept it here: ${docUrl(d)}`
    : `Here is your invoice ${docNumber(d)} from ${ws.name} for ${amount}${d.due_date ? `, due ${pdfDay(d.due_date)}` : ''}. View and pay here: ${docUrl(d)}`;
}

export async function sendDocument(ws, d, { email = true, chat = true, reminder = false } = {}) {
  if (d.status === 'void') throw new AppError('LOCKED', 'This document was cancelled.', 409);
  if (!json(d.lines, []).length)
    throw new AppError('EMPTY', 'Add at least one line before sending.', 422);
  if (!d.customer_email && !d.contact_id)
    throw new AppError('NO_CUSTOMER', 'Add the customer’s email or phone number first.', 422);
  const sent = { email: false, chat: false };
  if (chat) {
    const conv = await openConversation(d);
    if (conv) {
      const { messageCustomer } = await import('../commerce/customers.js');
      const out = await messageCustomer({
        workspace: ws,
        conversationId: conv.id,
        text: reminder
          ? `A reminder: invoice ${docNumber(d)} for ${formatMoney(Number(d.total) - Number(d.amount_paid), d.currency)} is due. Pay here: ${docUrl(d)}`
          : messageText(ws, d),
      });
      sent.chat = out.chat;
    }
  }
  if (email && d.customer_email) {
    const { sendTemplate } = await import('../mail/mailer.js');
    await sendTemplate(
      'sales_document',
      d.customer_email,
      {
        name: d.customer_name || 'there',
        business: ws.name,
        kind: LABEL[d.kind].toLowerCase(),
        number: docNumber(d),
        total: formatMoney(Number(d.total) - Number(d.amount_paid), d.currency),
        due: d.due_date
          ? `Due ${pdfDay(d.due_date)}.`
          : d.valid_until
            ? `Valid until ${pdfDay(d.valid_until)}.`
            : '',
        intro: reminder
          ? 'this is a friendly reminder that the invoice below is still open.'
          : d.kind === 'quote'
            ? 'here is the quote you asked for.'
            : 'here is your invoice.',
        buttonUrl: docUrl(d),
        buttonLabel: d.kind === 'quote' ? 'Review and accept' : 'View and pay',
      },
      { workspaceId: ws.id },
    );
    sent.email = true;
  }
  if (!sent.email && !sent.chat)
    throw new AppError(
      'NOT_SENT',
      'We couldn’t reach this customer: add an email address, or copy the link and send it yourself.',
      422,
      { details: { url: docUrl(d) } },
    );
  await db('sales_documents')
    .where({ id: d.id })
    .update({
      ...(reminder
        ? { reminders_sent: Number(d.reminders_sent) + 1, last_reminder_at: new Date() }
        : { sent_at: d.sent_at ?? new Date() }),
      ...(d.status === 'draft' ? { status: 'sent' } : {}),
    });
  return { sent, document: await db('sales_documents').where({ id: d.id }).first() };
}

/** Mark a draft as sent without messaging anyone (the owner shares the link themselves). */
export async function markSent(d) {
  if (d.status !== 'draft') return d;
  await db('sales_documents').where({ id: d.id }).update({ status: 'sent', sent_at: new Date() });
  return db('sales_documents').where({ id: d.id }).first();
}

export async function voidDocument(d) {
  if (d.status === 'paid') throw new AppError('LOCKED', 'A paid invoice can’t be cancelled.', 409);
  await db('sales_documents').where({ id: d.id }).update({ status: 'void' });
  return db('sales_documents').where({ id: d.id }).first();
}

export async function deleteDocument(d) {
  if (d.status !== 'draft')
    throw new AppError('LOCKED', 'Only drafts can be deleted. Cancel it instead.', 409);
  await db('sales_documents').where({ id: d.id }).delete();
}

/** Payment received outside the platform (cash, POS, transfer the owner checked). */
export async function recordPayment(ws, d, { amount, note }) {
  if (d.kind !== 'invoice') throw new AppError('NOT_INVOICE', 'Only invoices take payments.', 422);
  if (['void', 'draft'].includes(d.status))
    throw new AppError('LOCKED', 'Send the invoice before recording a payment.', 409);
  const paid = Math.min(Number(d.total), Number(d.amount_paid) + Math.round(amount));
  await db('sales_documents')
    .where({ id: d.id })
    .update({
      amount_paid: paid,
      paid_note: note ? String(note).slice(0, 200) : d.paid_note,
      ...(paid >= Number(d.total) ? { status: 'paid', paid_at: new Date() } : {}),
    });
  const fresh = await db('sales_documents').where({ id: d.id }).first();
  if (fresh.status === 'paid') emit('document.paid', { workspaceId: ws.id, documentId: d.id });
  return fresh;
}

/** Copy an (accepted) quote into a new draft invoice. */
export async function convertToInvoice(ws, quote, { userId = null } = {}) {
  if (quote.kind !== 'quote') throw new AppError('NOT_QUOTE', 'Only quotes can be converted.', 422);
  const existing = await db('sales_documents').where({ converted_from_id: quote.id }).first();
  if (existing) return existing;
  const inv = await createDocument(
    ws,
    {
      kind: 'invoice',
      currency: quote.currency,
      title: quote.title,
      lines: json(quote.lines, []),
      discount: Number(quote.discount),
      notes: quote.notes,
      terms: quote.terms,
      requireSignature: false,
    },
    { userId },
  );
  await db('sales_documents').where({ id: inv.id }).update({
    converted_from_id: quote.id,
    contact_id: quote.contact_id,
    customer_name: quote.customer_name,
    customer_email: quote.customer_email,
    customer_phone: quote.customer_phone,
    customer_address: quote.customer_address,
  });
  return db('sales_documents').where({ id: inv.id }).first();
}

// ---------------- public (customer) side ----------------

export async function documentByToken(token) {
  if (!token || token.length > 48) return null;
  return db('sales_documents').where({ token }).first();
}

export async function markViewed(d) {
  if (d.viewed_at || d.status === 'draft') return;
  await db('sales_documents')
    .where({ id: d.id })
    .update({ viewed_at: new Date(), ...(d.status === 'sent' ? { status: 'viewed' } : {}) });
  const ws = await db('workspaces').where({ id: d.workspace_id }).first();
  await notifyWorkspace(ws.id, ['owner', 'admin', 'agent'], {
    type: 'document_update',
    title: `${d.customer_name || 'Your customer'} opened ${LABEL[d.kind].toLowerCase()} ${docNumber(d)}`,
    link: `/app/w/${ws.public_id}/orders/documents/${d.public_id}`,
  }).catch(() => {});
}

function decodeSignature(dataUrl) {
  const m = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl ?? ''));
  if (!m) throw new AppError('BAD_SIGNATURE', 'Please draw your signature in the box.', 422);
  const buf = Buffer.from(m[1], 'base64');
  if (buf.length < 200 || buf.length > 300_000)
    throw new AppError('BAD_SIGNATURE', 'Please draw your signature in the box.', 422);
  return buf;
}

/** The customer signs: typed name + drawn signature (PNG), IP and a hash of what they signed. */
export async function signDocument(d, { name, signature, ip }) {
  if (['void', 'draft', 'expired', 'declined'].includes(d.status))
    throw new AppError('LOCKED', 'This document can’t be signed any more.', 409);
  if (d.kind === 'quote' && d.valid_until && day(d.valid_until) < today()) {
    await db('sales_documents').where({ id: d.id }).update({ status: 'expired' });
    throw new AppError('EXPIRED', 'This quote has expired. Ask for a new one.', 409);
  }
  if (d.signed_at) return d;
  const buf = decodeSignature(signature);
  const { storeUpload } = await import('../system/files.service.js');
  const file = await storeUpload({
    buffer: buf,
    filename: `signature-${docNumber(d)}.png`,
    allowed: ['image/png'],
    maxBytes: 300_000,
    workspaceId: d.workspace_id,
    purpose: 'signature',
  });
  await db('sales_documents')
    .where({ id: d.id })
    .update({
      signed_at: new Date(),
      signer_name: String(name).trim().slice(0, 160),
      signer_ip: ip ? String(ip).slice(0, 64) : null,
      signature_file_id: (await db('files').where({ public_id: file.id }).first('id'))?.id ?? null,
      signed_hash: signedHash(d),
    });
  return db('sales_documents').where({ id: d.id }).first();
}

export async function acceptQuote(d, { name, signature, ip }) {
  if (d.kind !== 'quote') throw new AppError('NOT_QUOTE', 'This isn’t a quote.', 422);
  if (d.status === 'accepted') return d;
  const signed =
    d.require_signature || signature ? await signDocument(d, { name, signature, ip }) : d;
  await db('sales_documents')
    .where({ id: d.id })
    .update({
      status: 'accepted',
      accepted_at: new Date(),
      ...(signed.signer_name ? {} : { signer_name: String(name ?? '').slice(0, 160) || null }),
    });
  const ws = await db('workspaces').where({ id: d.workspace_id }).first();
  emit('document.accepted', { workspaceId: ws.id, documentId: d.id });
  await notifyWorkspace(ws.id, ['owner', 'admin', 'agent'], {
    type: 'document_update',
    title: `Quote ${docNumber(d)} accepted by ${name || d.customer_name || 'the customer'}`,
    body: formatMoney(d.total, d.currency),
    link: `/app/w/${ws.public_id}/orders/documents/${d.public_id}`,
  }).catch(() => {});
  return db('sales_documents').where({ id: d.id }).first();
}

export async function declineQuote(d, { reason }) {
  if (d.kind !== 'quote' || !['sent', 'viewed'].includes(d.status))
    throw new AppError('LOCKED', 'This quote can’t be declined now.', 409);
  await db('sales_documents')
    .where({ id: d.id })
    .update({
      status: 'declined',
      declined_at: new Date(),
      decline_reason: reason ? String(reason).slice(0, 500) : null,
    });
  const ws = await db('workspaces').where({ id: d.workspace_id }).first();
  await notifyWorkspace(ws.id, ['owner', 'admin', 'agent'], {
    type: 'document_update',
    title: `Quote ${docNumber(d)} declined`,
    body: reason ? String(reason).slice(0, 200) : undefined,
    link: `/app/w/${ws.public_id}/orders/documents/${d.public_id}`,
  }).catch(() => {});
  return db('sales_documents').where({ id: d.id }).first();
}

/** Start paying the invoice's balance with the business's payment account (or bank transfer). */
export async function payDocument(d, { method = null } = {}) {
  if (d.kind !== 'invoice') throw new AppError('NOT_INVOICE', 'Only invoices can be paid.', 422);
  if (d.status === 'paid') throw new AppError('PAID', 'This invoice is already paid.', 409);
  if (['void', 'draft'].includes(d.status))
    throw new AppError('LOCKED', 'This invoice can’t be paid.', 409);
  if (d.require_signature && !d.signed_at)
    throw new AppError('SIGN_FIRST', 'Please sign the invoice before paying.', 409);
  const ws = await db('workspaces').where({ id: d.workspace_id }).first();
  const out = await startPayment(ws, {
    purpose: 'document',
    documentId: d.id,
    amount: Number(d.total) - Number(d.amount_paid),
    currency: d.currency,
    email: d.customer_email,
    phone: d.customer_phone,
    name: d.customer_name,
    description: `${LABEL[d.kind]} ${docNumber(d)}`,
    returnUrl: docUrl(d),
    method,
  });
  return out;
}

registerPaymentHandler('document', async (payment) => {
  if (payment.status !== 'succeeded' || !payment.document_id) return;
  const d = await db('sales_documents').where({ id: payment.document_id }).first();
  if (!d || d.status === 'paid') return;
  const ws = await db('workspaces').where({ id: d.workspace_id }).first();
  const paid = Math.min(Number(d.total), Number(d.amount_paid) + Number(payment.amount));
  await db('sales_documents')
    .where({ id: d.id })
    .update({
      amount_paid: paid,
      ...(paid >= Number(d.total) ? { status: 'paid', paid_at: new Date() } : {}),
    });
  if (paid >= Number(d.total)) emit('document.paid', { workspaceId: ws.id, documentId: d.id });
  if (d.contact_id)
    await db('contacts')
      .where({ id: d.contact_id, workspace_id: ws.id })
      .whereNot('lifecycle', 'customer')
      .update({ lifecycle: 'customer' });
});

// ---------------- PDF ----------------

export async function documentPdf(d) {
  const ws = await db('workspaces').where({ id: d.workspace_id }).first();
  const kit = brandKit(ws);
  const logoKey = kit.logoFileId
    ? (await db('files').where({ id: kit.logoFileId, workspace_id: ws.id }).first('storage_key'))
        ?.storage_key
    : null;
  const sigKey = d.signature_file_id
    ? (await db('files').where({ id: d.signature_file_id }).first('storage_key'))?.storage_key
    : null;
  const money = (v) => formatMoney(v, d.currency);
  const lines = json(d.lines, []);
  const balance = Number(d.total) - Number(d.amount_paid);
  const pill =
    d.status === 'paid'
      ? PILL.paid
      : d.status === 'void'
        ? PILL.grey('CANCELLED')
        : overdue(d)
          ? PILL.overdue
          : d.kind === 'quote'
            ? PILL.grey(
                d.status === 'accepted'
                  ? 'ACCEPTED'
                  : d.status === 'declined'
                    ? 'DECLINED'
                    : 'QUOTE',
              )
            : PILL.due;
  return brandedPdf({
    brand: { name: ws.name, color: kit.colors?.[0], logo: await logoFromKey(logoKey) },
    title: LABEL[d.kind],
    number: docNumber(d),
    pill,
    parties: [
      {
        title: d.kind === 'quote' ? 'Prepared for' : 'Billed to',
        rows: [
          d.customer_name || 'Customer',
          d.customer_phone,
          d.customer_email,
          d.customer_address,
        ],
      },
      { title: 'From', rows: [ws.name, kit.location, kit.phone] },
    ],
    details: [
      ['Number', docNumber(d)],
      ['Date', pdfDay(d.issue_date)],
      d.due_date && ['Due', pdfDay(d.due_date)],
      d.valid_until && ['Valid until', pdfDay(d.valid_until)],
      d.title && ['For', d.title],
    ].filter(Boolean),
    summary: {
      label:
        d.kind === 'quote' ? 'Quote total' : d.status === 'paid' ? 'Amount paid' : 'Amount due',
      amount: money(d.kind === 'quote' || d.status === 'paid' ? d.total : balance),
      sub: d.paid_at ? `Paid on ${pdfDay(d.paid_at)}` : '',
    },
    columns: ['Item', 'Qty', 'Unit price', 'Amount'],
    lines: lines.map((l) => ({
      description: l.description ? `${l.name}\n${l.description}` : l.name,
      qty: String(l.qty),
      unit: money(l.unitPrice),
      amount: money(Math.round(l.qty * l.unitPrice)),
    })),
    totals: [
      { label: 'Subtotal', value: money(d.subtotal) },
      Number(d.discount) && { label: 'Discount', value: `-${money(d.discount)}` },
      Number(d.tax) && { label: 'Tax', value: money(d.tax) },
      { label: 'Total', value: money(d.total), total: true },
      Number(d.amount_paid) &&
        d.status !== 'paid' && { label: 'Paid so far', value: `-${money(d.amount_paid)}` },
      Number(d.amount_paid) &&
        d.status !== 'paid' && { label: 'Balance', value: money(balance), total: true },
    ].filter(Boolean),
    note: {
      title: d.notes || (d.kind === 'quote' ? 'Review and accept online:' : 'View and pay online:'),
      text: d.terms ? `Terms: ${d.terms}` : '',
      link: docUrl(d),
    },
    signature: d.signed_at
      ? {
          title: d.kind === 'quote' ? 'Accepted and signed' : 'Signed',
          image: sigKey ? await logoFromKey(sigKey).catch(() => null) : null,
          lines: [
            `${d.signer_name} · ${new Date(d.signed_at).toUTCString()}`,
            `Electronic signature · IP ${d.signer_ip ?? 'unknown'} · document fingerprint ${String(d.signed_hash).slice(0, 16)}…`,
          ],
        }
      : null,
    footer: [ws.name, kit.location, kit.phone].filter(Boolean).join('  ·  '),
  });
}

// ---------------- jobs ----------------

/** Overdue reminders (every 3 days, at most 3) and expired quotes. */
export async function tick() {
  await db('sales_documents')
    .where({ kind: 'quote' })
    .whereIn('status', ['sent', 'viewed'])
    .where('valid_until', '<', today())
    .update({ status: 'expired' });
  const due = await db('sales_documents')
    .where({ kind: 'invoice' })
    .whereIn('status', ['sent', 'viewed'])
    .where('due_date', '<', today())
    .where('reminders_sent', '<', 3)
    .where((w) =>
      w
        .whereNull('last_reminder_at')
        .orWhere('last_reminder_at', '<', new Date(Date.now() - 3 * 86400_000)),
    )
    .limit(200);
  let sent = 0;
  for (const d of due) {
    const ws = await db('workspaces').where({ id: d.workspace_id }).first();
    if ((json(ws.settings, {}).invoicing ?? {}).reminders === false) continue;
    try {
      await sendDocument(ws, d, { reminder: true });
      sent += 1;
    } catch (err) {
      logger.info({ err: err.message, doc: d.public_id }, 'invoice reminder skipped');
      await db('sales_documents')
        .where({ id: d.id })
        .update({ reminders_sent: Number(d.reminders_sent) + 1, last_reminder_at: new Date() });
    }
  }
  return { sent };
}

registerJob('invoicing.tick', async () => tick());

// ---------------- settings ----------------

export function invoicingSettings(ws) {
  const s = json(ws.settings, {}).invoicing ?? {};
  return { defaultTerms: s.defaultTerms ?? '', reminders: s.reminders !== false };
}

export async function saveInvoicingSettings(ws, patch) {
  const fresh = await db('workspaces').where({ id: ws.id }).first('settings');
  const all = json(fresh.settings, {});
  all.invoicing = { ...invoicingSettings({ settings: all }), ...patch };
  await db('workspaces')
    .where({ id: ws.id })
    .update({ settings: JSON.stringify(all) });
  ws.settings = all;
  return invoicingSettings({ settings: all });
}
