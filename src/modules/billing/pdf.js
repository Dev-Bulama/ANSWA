/**
 * Invoice / receipt PDF for platform invoices (pdfkit), branded from platform settings:
 * logo (Admin → Settings → Branding), primary colour, legal entity, address, support email,
 * website. Inter is embedded so ₦ (and other currency signs) render: the core PDF fonts lack ₦.
 */
import { fileURLToPath } from 'node:url';
import PDFDocument from 'pdfkit';
import sharp from 'sharp';
import { readStored } from '../../adapters/storage/index.js';
import { env } from '../../config/env.js';
import { db } from '../../db/knex.js';
import { formatMoney } from '../../lib/money.js';
import { getSetting } from '../platform/settings.service.js';

const FONT = {
  regular: fileURLToPath(new URL('../../../assets/fonts/Inter-Regular.otf', import.meta.url)),
  bold: fileURLToPath(new URL('../../../assets/fonts/Inter-Bold.otf', import.meta.url)),
};
const json = (v) => (typeof v === 'string' ? JSON.parse(v) : (v ?? null));
const day = (d) =>
  d
    ? new Date(d).toLocaleDateString('en-GB', {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
        timeZone: 'UTC',
      })
    : '';
const HEX = /^#[0-9a-f]{6}$/i;

/** Mix a hex colour with white (amount 0..1 of white). */
function tint(hex, amount) {
  const n = parseInt(hex.slice(1), 16);
  const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) =>
    Math.round(c + (255 - c) * amount),
  );
  return `#${ch.map((c) => c.toString(16).padStart(2, '0')).join('')}`;
}

/** The platform logo as PNG (max 600 px wide), or null. Only our own stored files are read. */
async function logoPng(url) {
  if (!url) return null;
  try {
    let p = url;
    if (/^https?:\/\//i.test(url)) {
      const u = new URL(url);
      if (u.host !== new URL(env.APP_URL).host) return null;
      p = u.pathname;
    }
    const m = /^\/files\/(public\/[A-Za-z0-9/_.-]+)$/.exec(p);
    if (!m) return null;
    const buf = await readStored(m[1]);
    if (!buf) return null;
    return await sharp(buf, { density: 300 })
      .resize({ width: 600, height: 200, fit: 'inside', withoutEnlargement: true })
      .png()
      .toBuffer();
  } catch {
    return null;
  }
}

async function paymentNote(invoice) {
  if (!invoice.id) return null;
  const p = await db('billing_payments')
    .where({ invoice_id: invoice.id, status: 'succeeded' })
    .orderBy('id', 'desc')
    .first()
    .catch(() => null);
  if (!p) return null;
  const raw = json(p.raw) ?? {};
  const via =
    raw.label ??
    (p.method === 'transfer'
      ? 'bank transfer'
      : p.gateway === 'demo'
        ? 'card'
        : `${p.gateway[0].toUpperCase()}${p.gateway.slice(1)}`);
  return `Paid by ${via} · reference ${p.reference}`;
}

const STATUS = {
  paid: ['PAID', '#047857', '#d1fae5'],
  open: ['PAYMENT DUE', '#b45309', '#fef3c7'],
  overdue: ['OVERDUE', '#b91c1c', '#fee2e2'],
  void: ['VOID', '#4b5563', '#e5e7eb'],
  uncollectible: ['UNPAID', '#4b5563', '#e5e7eb'],
  draft: ['DRAFT', '#4b5563', '#e5e7eb'],
};

export async function invoicePdf(invoice) {
  const seller = json(invoice.seller) ?? {};
  const customer = json(invoice.customer) ?? {};
  const lines = json(invoice.lines) ?? [];
  const cur = invoice.currency;
  const money = (v) => formatMoney(v, cur);
  const paid = invoice.status === 'paid';
  const overdue =
    invoice.status === 'open' && invoice.due_at && new Date(invoice.due_at) < new Date();
  const [brand, logo, paidVia] = await Promise.all([
    getSetting('branding').catch(() => ({})),
    getSetting('branding')
      .then((b) => logoPng(b.logoUrl))
      .catch(() => null),
    paid ? paymentNote(invoice) : null,
  ]);
  const primary = HEX.test(brand?.primaryColor ?? '') ? brand.primaryColor : '#4f46e5';
  const brandName = seller.brand || brand?.name || seller.name || '';
  const site = env.APP_URL.replace(/\/+$/, '');

  const doc = new PDFDocument({
    size: 'A4',
    margin: 0,
    bufferPages: true,
    info: {
      Title: `${paid ? 'Receipt' : 'Invoice'} ${invoice.number}`,
      Author: brandName,
    },
  });
  doc.registerFont('R', FONT.regular);
  doc.registerFont('B', FONT.bold);
  const chunks = [];
  doc.on('data', (c) => chunks.push(c));
  const done = new Promise((r) => doc.on('end', r));

  const W = 595.28;
  const L = 48;
  const R = W - 48;
  const INK = '#111827';
  const MUTED = '#6b7280';
  const SOFT = '#374151';
  const LINE = '#e5e7eb';
  const text = (s, x, y, o = {}) =>
    doc
      .font(o.bold ? 'B' : 'R')
      .fontSize(o.size ?? 9.5)
      .fillColor(o.color ?? INK)
      .text(String(s ?? ''), x, y, { lineBreak: o.wrap !== false, ...o.opts });

  // Brand band and header.
  doc.rect(0, 0, W, 6).fill(primary);
  let y = 40;
  if (logo) {
    doc.image(logo, L, y, { fit: [170, 46] });
  } else {
    text(brandName, L, y + 6, { bold: true, size: 22, color: primary });
  }
  text(paid ? 'RECEIPT' : 'INVOICE', L, y, {
    bold: true,
    size: 24,
    color: INK,
    opts: { width: R - L, align: 'right', characterSpacing: 1 },
  });
  text(invoice.number, L, y + 30, {
    size: 10,
    color: MUTED,
    opts: { width: R - L, align: 'right' },
  });
  const [label, fg, bg] = overdue ? STATUS.overdue : (STATUS[invoice.status] ?? STATUS.open);
  doc.font('B').fontSize(8);
  const pillW = doc.widthOfString(label, { characterSpacing: 0.8 }) + 18;
  doc.roundedRect(R - pillW, y + 48, pillW, 17, 8.5).fill(bg);
  text(label, R - pillW, y + 52.5, {
    bold: true,
    size: 8,
    color: fg,
    opts: { width: pillW, align: 'center', characterSpacing: 0.8 },
  });

  // Parties and details.
  y = 128;
  doc.moveTo(L, y).lineTo(R, y).lineWidth(0.75).strokeColor(LINE).stroke();
  y += 18;
  const colW = (R - L - 30) / 3;
  const block = (title, x, rows) => {
    text(title.toUpperCase(), x, y, {
      bold: true,
      size: 7.5,
      color: primary,
      opts: { characterSpacing: 0.8 },
    });
    let yy = y + 14;
    rows.filter(Boolean).forEach(([s, o = {}]) => {
      text(s, x, yy, { color: SOFT, ...o, opts: { width: colW } });
      yy = doc.y + 2;
    });
    return yy;
  };
  const yA = block('Billed to', L, [
    customer.name && [customer.name, { bold: true, color: INK }],
    customer.contact && customer.contact !== customer.name && [customer.contact],
    customer.address && [customer.address],
    customer.email && [customer.email],
    customer.taxId && [`Tax ID: ${customer.taxId}`],
  ]);
  const yB = block('From', L + colW + 15, [
    (seller.name || brandName) && [seller.name || brandName, { bold: true, color: INK }],
    seller.address && [seller.address],
    seller.email && [seller.email],
    seller.taxId && [`${seller.taxName ?? 'Tax'} ID: ${seller.taxId}`],
  ]);
  const detail = [
    ['Invoice no.', invoice.number],
    ['Issued', day(invoice.created_at)],
    invoice.period_start && ['Period', `${day(invoice.period_start)} – ${day(invoice.period_end)}`],
    paid ? ['Paid on', day(invoice.paid_at)] : invoice.due_at && ['Due', day(invoice.due_at)],
  ].filter(Boolean);
  const xC = L + 2 * (colW + 15);
  text('DETAILS', xC, y, {
    bold: true,
    size: 7.5,
    color: primary,
    opts: { characterSpacing: 0.8 },
  });
  let yC = y + 14;
  for (const [k, v] of detail) {
    text(k, xC, yC, { color: MUTED, size: 9 });
    text(v, xC, yC, { size: 9, bold: true, opts: { width: colW, align: 'right' } });
    yC += 15;
  }
  y = Math.max(yA, yB, yC) + 16;

  // Amount summary.
  doc.roundedRect(L, y, R - L, 54, 6).fill(tint(primary, 0.92));
  text(paid ? 'Amount paid' : 'Amount due', L + 16, y + 12, { size: 9, color: SOFT });
  text(money(paid ? invoice.amount_paid || invoice.total : invoice.total), L + 16, y + 25, {
    bold: true,
    size: 18,
    color: primary,
  });
  const sub = paid
    ? `Paid on ${day(invoice.paid_at)}`
    : invoice.due_at
      ? `Due by ${day(invoice.due_at)}`
      : '';
  if (sub)
    text(sub, L, y + 21, { size: 9.5, color: SOFT, opts: { width: R - L - 16, align: 'right' } });
  y += 54 + 24;

  // Line items.
  const cols = [
    { k: 'Description', x: L + 10, w: 255, align: 'left' },
    { k: 'Qty', x: L + 270, w: 40, align: 'right' },
    { k: 'Unit price', x: L + 315, w: 85, align: 'right' },
    { k: 'Amount', x: L + 405, w: R - L - 415, align: 'right' },
  ];
  const header = () => {
    doc.rect(L, y, R - L, 22).fill(primary);
    for (const c of cols)
      text(c.k, c.x, y + 6.5, {
        bold: true,
        size: 8.5,
        color: '#ffffff',
        opts: { width: c.w, align: c.align },
      });
    y += 22;
  };
  header();
  lines.forEach((l, i) => {
    const vals = [
      l.description,
      String(l.quantity ?? 1),
      money(l.unitAmount ?? l.amount),
      money(l.amount),
    ];
    doc.font('R').fontSize(9.5);
    const h = Math.max(doc.heightOfString(vals[0], { width: cols[0].w }), 12) + 14;
    if (y + h > 700) {
      doc.addPage();
      doc.rect(0, 0, W, 6).fill(primary);
      y = 40;
      header();
    }
    if (i % 2 === 1) doc.rect(L, y, R - L, h).fill('#f9fafb');
    cols.forEach((c, j) =>
      text(vals[j], c.x, y + 7, { size: 9.5, color: INK, opts: { width: c.w, align: c.align } }),
    );
    y += h;
  });
  doc.moveTo(L, y).lineTo(R, y).lineWidth(0.75).strokeColor(LINE).stroke();
  y += 12;

  // Totals.
  const tx = L + 270;
  const tw = R - tx;
  const total = (k, v, o = {}) => {
    text(k, tx, y, { size: 9.5, color: o.color ?? SOFT, bold: o.bold });
    text(v, tx, y, {
      size: 9.5,
      color: o.color ?? INK,
      bold: o.bold,
      opts: { width: tw - 10, align: 'right' },
    });
    y += 18;
  };
  total('Subtotal', money(invoice.subtotal));
  if (Number(invoice.discount)) total('Discount', `-${money(invoice.discount)}`);
  if (Number(invoice.tax))
    total(`${seller.taxName ?? 'Tax'} (${seller.taxRate}%)`, money(invoice.tax));
  y += 2;
  doc.roundedRect(tx - 8, y - 6, tw + 8, 26, 4).fill(tint(primary, 0.92));
  text('Total', tx, y + 1, { bold: true, size: 11, color: INK });
  text(money(invoice.total), tx, y + 1, {
    bold: true,
    size: 11,
    color: primary,
    opts: { width: tw - 10, align: 'right' },
  });
  y += 30;
  if (paid) total('Amount paid', money(invoice.amount_paid || invoice.total), { color: '#047857' });
  else total('Balance due', money(Number(invoice.total) - Number(invoice.amount_paid ?? 0)));

  // Payment note.
  y += 14;
  if (y > 720) {
    doc.addPage();
    y = 50;
  }
  if (paid) {
    text('Thank you for your payment.', L, y, { bold: true, size: 10.5 });
    if (paidVia) text(paidVia, L, y + 16, { size: 9, color: MUTED });
  } else if (invoice.status === 'open' && invoice.pay_token) {
    const link = `${site}/billing/invoice/${invoice.pay_token}`;
    text('How to pay', L, y, { bold: true, size: 10.5 });
    text('Pay online by card or bank transfer:', L, y + 16, { size: 9, color: SOFT });
    text(link, L, y + 29, {
      size: 9,
      color: primary,
      opts: { link, underline: true, width: R - L },
    });
  }

  // Footer on every page.
  const range = doc.bufferedPageRange();
  const footer = [brandName, seller.address, seller.email, site.replace(/^https?:\/\//, '')]
    .filter(Boolean)
    .join('  ·  ');
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    doc.moveTo(L, 790).lineTo(R, 790).lineWidth(0.75).strokeColor(LINE).stroke();
    text(footer, L, 798, {
      size: 8,
      color: MUTED,
      opts: { width: R - L, align: 'center', lineBreak: false, height: 12 },
    });
  }
  doc.end();
  await done;
  return Buffer.concat(chunks);
}
