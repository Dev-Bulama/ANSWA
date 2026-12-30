/**
 * D-222: kitchen printers. Receipt printers that fetch work from us over the internet, so a kitchen
 * ticket prints even when no screen is open:
 *   - Star CloudPRNT: the printer POSTs its status to its URL every few seconds; we answer
 *     `{ jobReady, mediaTypes, jobToken }`, it GETs the job (text/plain) and DELETEs to confirm.
 *   - Epson Server Direct Print: the printer POSTs `ConnectionType=GetRequest`; we answer with an
 *     ePOS-Print XML document (or nothing), then it POSTs `SetResponse` with the result.
 * New kitchen orders (paid, pay on delivery or free) queue one ticket per active printer; "Print" on the
 * Kitchen screen queues another. Tickets are plain text rendered when queued (`ticketText`).
 */
import crypto from 'node:crypto';
import { db } from '../../db/knex.js';
import { env } from '../../config/env.js';
import { on } from '../../lib/events.js';
import { AppError } from '../../lib/errors.js';
import { newPublicId } from '../../lib/ids.js';
import { formatMoney } from '../../lib/money.js';
import { formatWhen } from '../bookings/time.js';

export const PRINTER_KINDS = ['star', 'epson'];
const RESEND_MS = 2 * 60_000; // a fetched job that wasn't confirmed is sent again
const MAX_ATTEMPTS = 3;

// ---------------- ticket ----------------

/** Receipt printers print ASCII reliably; swap the characters we use for plain ones. */
export function ascii(s) {
  return String(s ?? '')
    .replace(/₦/g, 'N')
    .replace(/[×✕]/g, 'x')
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—]/g, '-')
    .replace(/…/g, '...')
    .normalize('NFKD')
    .replace(/[^\x20-\x7e\n]/g, '');
}

function wrap(text, width, indent = '') {
  const out = [];
  for (const para of String(text).split('\n')) {
    let line = '';
    for (const word of para.split(/\s+/).filter(Boolean)) {
      const next = line ? `${line} ${word}` : word;
      if (next.length > width && line) {
        out.push(line);
        line = indent + word;
      } else line = next.length > width ? next.slice(0, width) : next;
    }
    out.push(line);
  }
  return out;
}

const center = (s, w) => ' '.repeat(Math.max(0, Math.floor((w - s.length) / 2))) + s;

/** The kitchen ticket as plain text lines, `width` characters wide. */
export function ticketText({ ws, order, items, width = 48, reprint = false }) {
  const w = Math.max(24, Math.min(64, width));
  const rule = '-'.repeat(w);
  const where =
    order.fulfilment === 'table'
      ? `TABLE ${order.table_label}`
      : order.fulfilment === 'delivery'
        ? 'DELIVERY'
        : order.fulfilment === 'pickup'
          ? 'PICKUP'
          : '';
  const lines = [
    center(ascii(ws.name).slice(0, w), w),
    center(`ORDER #${order.number}${reprint ? ' (COPY)' : ''}`, w),
    center(where, w),
    center(formatWhen(new Date(order.created_at), ws.timezone || 'Africa/Lagos'), w),
    rule,
  ];
  for (const it of items) lines.push(...wrap(ascii(`${it.qty} x ${it.name}`), w, '    '));
  if (order.note) lines.push(rule, ...wrap(ascii(`NOTE: ${order.note}`), w));
  lines.push(rule);
  if (order.customer_name) lines.push(...wrap(ascii(order.customer_name), w));
  if (order.customer_phone && order.fulfilment !== 'table') lines.push(ascii(order.customer_phone));
  if (order.fulfilment === 'delivery' && order.address)
    lines.push(...wrap(ascii(order.address), w));
  const total = ascii(formatMoney(order.total, order.currency));
  lines.push(
    order.payment_status === 'paid'
      ? `PAID ${total}`
      : order.payment_status === 'pay_on_delivery'
        ? `COLLECT ${total}`
        : `UNPAID ${total}`,
  );
  return `${lines.join('\n')}\n\n\n`;
}

// ---------------- printers ----------------

export function printerUrl(p) {
  return `${env.APP_URL.replace(/\/$/, '')}/print/${p.kind}/${p.token}`;
}

export function serializePrinter(p) {
  const seen = p.last_seen_at ? new Date(p.last_seen_at) : null;
  return {
    id: p.public_id,
    name: p.name,
    kind: p.kind,
    width: p.width,
    copies: p.copies,
    active: Boolean(p.active),
    url: printerUrl(p),
    lastSeenAt: seen,
    online: Boolean(seen && Date.now() - seen.getTime() < 2 * 60_000),
    lastStatus: p.last_status,
  };
}

export async function listPrinters(ws) {
  const rows = await db('kitchen_printers').where({ workspace_id: ws.id }).orderBy('id');
  return rows.map(serializePrinter);
}

async function printerById(ws, publicId) {
  const p = await db('kitchen_printers')
    .where({ workspace_id: ws.id, public_id: publicId })
    .first();
  if (!p) throw new AppError('NOT_FOUND', 'Printer not found.', 404);
  return p;
}

export async function addPrinter(ws, { name, kind, width = 48, copies = 1 }) {
  const count = await db('kitchen_printers').where({ workspace_id: ws.id }).count({ n: '*' });
  if (Number(count[0].n) >= 10)
    throw new AppError('TOO_MANY_PRINTERS', 'You can add up to 10 printers.', 422);
  const row = {
    public_id: newPublicId(),
    workspace_id: ws.id,
    name,
    kind,
    width,
    copies,
    token: crypto.randomBytes(18).toString('base64url'),
  };
  await db('kitchen_printers').insert(row);
  return serializePrinter(await printerById(ws, row.public_id));
}

export async function updatePrinter(ws, publicId, patch) {
  const p = await printerById(ws, publicId);
  const set = {};
  for (const k of ['name', 'width', 'copies', 'active'])
    if (patch[k] !== undefined) set[k] = patch[k];
  if (Object.keys(set).length) await db('kitchen_printers').where({ id: p.id }).update(set);
  return serializePrinter(await printerById(ws, publicId));
}

export async function removePrinter(ws, publicId) {
  const p = await printerById(ws, publicId);
  await db('kitchen_printers').where({ id: p.id }).delete();
}

async function queue(p, body, { orderId = null, kind = 'order' } = {}) {
  for (let i = 0; i < Math.max(1, p.copies); i += 1)
    await db('print_jobs').insert({
      workspace_id: p.workspace_id,
      printer_id: p.id,
      order_id: orderId,
      kind,
      body,
    });
}

export async function testPrint(ws, publicId) {
  const p = await printerById(ws, publicId);
  const w = p.width;
  const body = `${[
    center(ascii(ws.name).slice(0, w), w),
    center('TEST PRINT', w),
    '-'.repeat(w),
    ...wrap(`Printer "${ascii(p.name)}" is connected. New kitchen orders will print here.`, w),
    '-'.repeat(w),
  ].join('\n')}\n\n\n`;
  await queue(p, body, { kind: 'test' });
  return { queued: true };
}

/**
 * Queue an order's ticket on every active printer (or one). `auto` = from a new-order event: only
 * once per printer, so a payment arriving after the order was placed doesn't print it twice.
 */
export async function printOrder(ws, order, { printerId = null, auto = false } = {}) {
  let printers = await db('kitchen_printers').where({ workspace_id: ws.id, active: true });
  if (printerId) printers = printers.filter((p) => p.public_id === printerId);
  if (!printers.length) return { queued: 0 };
  const items = await db('order_items').where({ order_id: order.id }).select('name', 'qty');
  let queued = 0;
  for (const p of printers) {
    const earlier = await db('print_jobs')
      .where({ printer_id: p.id, order_id: order.id, kind: 'order' })
      .first('id');
    if (auto && earlier) continue;
    await queue(p, ticketText({ ws, order, items, width: p.width, reprint: Boolean(earlier) }), {
      orderId: order.id,
    });
    queued += 1;
  }
  return { queued };
}

// New kitchen orders print by themselves.
async function autoPrint({ workspaceId, orderId }) {
  const order = await db('orders').where({ id: orderId }).first();
  if (!order || order.fulfilment === 'none') return;
  if (!['paid', 'pay_on_delivery'].includes(order.payment_status)) return;
  const ws = await db('workspaces').where({ id: workspaceId }).first();
  await printOrder(ws, order, { auto: true });
}
const safely = (fn) => async (e) => {
  try {
    await fn(e);
  } catch {
    /* a printer problem never breaks an order */
  }
};
on('order.created', safely(autoPrint));
on('order.paid', safely(autoPrint));

// ---------------- what the printers call ----------------

export async function printerByToken(kind, token) {
  if (!PRINTER_KINDS.includes(kind) || !token) return null;
  return db('kitchen_printers')
    .where({ kind, token: String(token).slice(0, 48) })
    .first();
}

export async function seen(p, status) {
  await db('kitchen_printers')
    .where({ id: p.id })
    .update({
      last_seen_at: new Date(),
      last_status: status ? String(status).slice(0, 200) : null,
    });
}

/** The next job to hand a printer: pending first, then one fetched but never confirmed. */
export async function nextJob(p) {
  if (!p.active) return null;
  return db('print_jobs')
    .where({ printer_id: p.id })
    .where((q) =>
      q
        .where({ status: 'pending' })
        .orWhere((x) =>
          x.where({ status: 'sent' }).where('sent_at', '<', new Date(Date.now() - RESEND_MS)),
        ),
    )
    .orderBy('id')
    .first();
}

export async function markSent(job) {
  await db('print_jobs')
    .where({ id: job.id })
    .update({ status: 'sent', sent_at: new Date(), attempts: job.attempts + 1 });
}

export async function markDone(p, jobId, ok, error = null) {
  const job = await db('print_jobs')
    .where({ id: Number(jobId) || 0, printer_id: p.id })
    .first();
  if (!job) return;
  if (ok)
    await db('print_jobs')
      .where({ id: job.id })
      .update({ status: 'printed', printed_at: new Date(), error: null });
  else
    await db('print_jobs')
      .where({ id: job.id })
      .update({
        status: job.attempts >= MAX_ATTEMPTS ? 'failed' : 'pending',
        error: error ? String(error).slice(0, 200) : 'Printer reported a problem',
      });
}

const xml = (s) =>
  String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

/** Epson Server Direct Print answer: one ePOS-Print document for the job. */
export function epsonDocument(job) {
  const text = xml(job.body).replace(/\n/g, '&#10;');
  return (
    '<?xml version="1.0" encoding="utf-8"?>' +
    '<PrintRequestInfo Version="2.00"><ePOSPrint><Parameter>' +
    '<devid>local_printer</devid><timeout>10000</timeout>' +
    `<printjobid>${job.id}</printjobid></Parameter><PrintData>` +
    '<epos-print xmlns="http://www.epson-pos.com/schemas/2011/03/epos-print">' +
    `<text lang="en"/><text>${text}</text><cut type="feed"/>` +
    '</epos-print></PrintData></ePOSPrint></PrintRequestInfo>'
  );
}

/** Read Epson's SetResponse file: `[{ jobId, ok, code }]`. */
export function parseEpsonResponse(file) {
  const out = [];
  const re = /<response\b([^>]*)>[\s\S]*?<\/response>|<response\b([^>]*)\/>/gi;
  const ids = [...String(file ?? '').matchAll(/<printjobid>(\d+)<\/printjobid>/gi)].map(
    (m) => m[1],
  );
  let i = 0;
  for (const m of String(file ?? '').matchAll(re)) {
    const attrs = m[1] ?? m[2] ?? '';
    const ok = /success="true"/i.test(attrs);
    const code = (attrs.match(/code="([^"]*)"/i) ?? [])[1] ?? '';
    out.push({ jobId: ids[i] ?? null, ok, code });
    i += 1;
  }
  return out;
}
