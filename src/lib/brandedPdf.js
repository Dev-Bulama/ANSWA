/**
 * One branded A4 layout for money documents (platform invoices and business order receipts):
 * logo or name in the brand colour, title + number + status pill, party columns, details,
 * amount summary, line table, totals, a note and a footer on every page. Inter is embedded so
 * ₦ (and other currency signs) render: the core PDF fonts lack ₦. Callers pass formatted strings.
 */
import { fileURLToPath } from 'node:url';
import PDFDocument from 'pdfkit';
import sharp from 'sharp';
import { readStored } from '../adapters/storage/index.js';
import { env } from '../config/env.js';

const FONT = {
  regular: fileURLToPath(new URL('../../assets/fonts/Inter-Regular.otf', import.meta.url)),
  bold: fileURLToPath(new URL('../../assets/fonts/Inter-Bold.otf', import.meta.url)),
};
const HEX = /^#[0-9a-f]{6}$/i;

export const pdfDay = (d) =>
  d
    ? new Date(d).toLocaleDateString('en-GB', {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
        timeZone: 'UTC',
      })
    : '';

export const PILL = {
  paid: ['PAID', '#047857', '#d1fae5'],
  due: ['PAYMENT DUE', '#b45309', '#fef3c7'],
  overdue: ['OVERDUE', '#b91c1c', '#fee2e2'],
  grey: (label) => [label, '#4b5563', '#e5e7eb'],
};

/** Mix a hex colour with white (amount 0..1 of white). */
function tint(hex, amount) {
  const n = parseInt(hex.slice(1), 16);
  const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) =>
    Math.round(c + (255 - c) * amount),
  );
  return `#${ch.map((c) => c.toString(16).padStart(2, '0')).join('')}`;
}

/** A stored image (storage key) as PNG for a PDF header, or null. */
export async function logoFromKey(key) {
  if (!key) return null;
  try {
    const buf = await readStored(key);
    if (!buf) return null;
    return await sharp(buf, { density: 300 })
      .resize({ width: 600, height: 200, fit: 'inside', withoutEnlargement: true })
      .png()
      .toBuffer();
  } catch {
    return null;
  }
}

/** A logo URL of ours (`/files/public/...`, relative or on APP_URL) as PNG, or null. */
export async function logoFromUrl(url) {
  if (!url) return null;
  try {
    let p = url;
    if (/^https?:\/\//i.test(url)) {
      const u = new URL(url);
      if (u.host !== new URL(env.APP_URL).host) return null;
      p = u.pathname;
    }
    const m = /^\/files\/(public\/[A-Za-z0-9/_.-]+)$/.exec(p);
    return m ? await logoFromKey(m[1]) : null;
  } catch {
    return null;
  }
}

/**
 * @param {{
 *   brand: { name: string, color?: string, logo?: Buffer|null },
 *   title: string, number: string, pill: [string, string, string],
 *   parties: { title: string, rows: (string|[string, object]|null|false)[] }[],
 *   details: [string, string][],
 *   summary: { label: string, amount: string, sub?: string },
 *   columns?: string[],
 *   lines: { description: string, qty: string, unit: string, amount: string }[],
 *   totals: { label: string, value: string, total?: boolean, color?: string }[],
 *   note?: { title: string, text?: string, link?: string } | null,
 *   signature?: { title?: string, image?: Buffer|null, lines?: string[] } | null,
 *   footer: string, meta?: { title?: string }
 * }} d
 */
export async function brandedPdf(d) {
  const primary = HEX.test(d.brand.color ?? '') ? d.brand.color : '#4f46e5';
  const doc = new PDFDocument({
    size: 'A4',
    margin: 0,
    bufferPages: true,
    info: { Title: d.meta?.title ?? `${d.title} ${d.number}`, Author: d.brand.name ?? '' },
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
      .text(String(s ?? ''), x, y, o.opts ?? {});
  const label = (s, x, y) =>
    text(s.toUpperCase(), x, y, {
      bold: true,
      size: 7.5,
      color: primary,
      opts: { characterSpacing: 0.8 },
    });

  // Header.
  doc.rect(0, 0, W, 6).fill(primary);
  let y = 40;
  if (d.brand.logo) doc.image(d.brand.logo, L, y, { fit: [170, 46] });
  else
    text(d.brand.name, L, y + 6, {
      bold: true,
      size: 22,
      color: primary,
      opts: { width: 300, height: 30, lineBreak: false, ellipsis: true },
    });
  text(d.title.toUpperCase(), L, y, {
    bold: true,
    size: 24,
    opts: { width: R - L, align: 'right', characterSpacing: 1 },
  });
  text(d.number, L, y + 30, { size: 10, color: MUTED, opts: { width: R - L, align: 'right' } });
  const [pill, fg, bg] = d.pill;
  doc.font('B').fontSize(8);
  const pillW = doc.widthOfString(pill, { characterSpacing: 0.8 }) + 18;
  doc.roundedRect(R - pillW, y + 48, pillW, 17, 8.5).fill(bg);
  text(pill, R - pillW, y + 52.5, {
    bold: true,
    size: 8,
    color: fg,
    opts: { width: pillW, align: 'center', characterSpacing: 0.8 },
  });

  // Parties + details (three columns).
  y = 128;
  doc.moveTo(L, y).lineTo(R, y).lineWidth(0.75).strokeColor(LINE).stroke();
  y += 18;
  const colW = (R - L - 30) / 3;
  const ends = d.parties.slice(0, 2).map((p, i) => {
    const x = L + i * (colW + 15);
    label(p.title, x, y);
    let yy = y + 14;
    p.rows.filter(Boolean).forEach((r, k) => {
      const [s, o] = Array.isArray(r) ? r : [r, k === 0 ? { bold: true, color: INK } : {}];
      text(s, x, yy, { color: SOFT, ...o, opts: { width: colW } });
      yy = doc.y + 2;
    });
    return yy;
  });
  const xC = L + 2 * (colW + 15);
  label('Details', xC, y);
  let yC = y + 14;
  for (const [k, v] of d.details) {
    text(k, xC, yC, { color: MUTED, size: 9 });
    text(v, xC + 48, yC, { size: 9, bold: true, opts: { width: colW - 48, align: 'right' } });
    yC = Math.max(doc.y, yC + 12) + 3;
  }
  y = Math.max(...ends, yC) + 16;

  // Amount summary.
  doc.roundedRect(L, y, R - L, 54, 6).fill(tint(primary, 0.92));
  text(d.summary.label, L + 16, y + 12, { size: 9, color: SOFT });
  text(d.summary.amount, L + 16, y + 25, { bold: true, size: 18, color: primary });
  if (d.summary.sub)
    text(d.summary.sub, L, y + 21, {
      size: 9.5,
      color: SOFT,
      opts: { width: R - L - 16, align: 'right' },
    });
  y += 78;

  // Line items.
  const heads = d.columns ?? ['Description', 'Qty', 'Unit price', 'Amount'];
  const cols = [
    { x: L + 10, w: 255, align: 'left' },
    { x: L + 270, w: 40, align: 'right' },
    { x: L + 315, w: 85, align: 'right' },
    { x: L + 405, w: R - L - 415, align: 'right' },
  ];
  const header = () => {
    doc.rect(L, y, R - L, 22).fill(primary);
    cols.forEach((c, i) =>
      text(heads[i], c.x, y + 6.5, {
        bold: true,
        size: 8.5,
        color: '#ffffff',
        opts: { width: c.w, align: c.align },
      }),
    );
    y += 22;
  };
  header();
  d.lines.forEach((l, i) => {
    const vals = [l.description, l.qty, l.unit, l.amount];
    doc.font('R').fontSize(9.5);
    const h = Math.max(doc.heightOfString(String(vals[0]), { width: cols[0].w }), 12) + 14;
    if (y + h > 700) {
      doc.addPage();
      doc.rect(0, 0, W, 6).fill(primary);
      y = 40;
      header();
    }
    if (i % 2 === 1) doc.rect(L, y, R - L, h).fill('#f9fafb');
    cols.forEach((c, j) =>
      text(vals[j], c.x, y + 7, { size: 9.5, opts: { width: c.w, align: c.align } }),
    );
    y += h;
  });
  doc.moveTo(L, y).lineTo(R, y).lineWidth(0.75).strokeColor(LINE).stroke();
  y += 12;

  // Totals.
  const tx = L + 270;
  const tw = R - tx;
  for (const t of d.totals) {
    if (y > 740) {
      doc.addPage();
      y = 50;
    }
    if (t.total) {
      y += 2;
      doc.roundedRect(tx - 8, y - 6, tw + 8, 26, 4).fill(tint(primary, 0.92));
      text(t.label, tx, y + 1, { bold: true, size: 11 });
      text(t.value, tx, y + 1, {
        bold: true,
        size: 11,
        color: primary,
        opts: { width: tw - 10, align: 'right' },
      });
      y += 30;
    } else {
      text(t.label, tx, y, { size: 9.5, color: t.color ?? SOFT });
      text(t.value, tx, y, {
        size: 9.5,
        color: t.color ?? INK,
        opts: { width: tw - 10, align: 'right' },
      });
      y += 18;
    }
  }

  // Note.
  if (d.note) {
    y += 14;
    if (y > 720) {
      doc.addPage();
      y = 50;
    }
    text(d.note.title, L, y, { bold: true, size: 10.5 });
    y = doc.y + 3;
    if (d.note.text) {
      text(d.note.text, L, y, { size: 9, color: SOFT, opts: { width: R - L } });
      y = doc.y + 3;
    }
    if (d.note.link)
      text(d.note.link, L, y, {
        size: 9,
        color: primary,
        opts: { link: d.note.link, underline: true, width: R - L },
      });
  }

  // E-signature (quotes/invoices, D-179): the drawn signature, the signer and when.
  if (d.signature) {
    y = Math.max(y, doc.y) + 22;
    if (y > 690) {
      doc.addPage();
      y = 50;
    }
    text(d.signature.title ?? 'Signed', L, y, { bold: true, size: 10.5 });
    y = doc.y + 4;
    if (d.signature.image) {
      try {
        doc.image(d.signature.image, L, y, { fit: [200, 60] });
        y += 64;
      } catch {
        // a broken image never stops the PDF
      }
    }
    doc
      .moveTo(L, y)
      .lineTo(L + 220, y)
      .lineWidth(0.75)
      .strokeColor(LINE)
      .stroke();
    y += 5;
    for (const line of d.signature.lines ?? []) {
      text(line, L, y, { size: 8.5, color: SOFT, opts: { width: R - L } });
      y = doc.y + 2;
    }
  }

  // Footer on every page.
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    doc.moveTo(L, 790).lineTo(R, 790).lineWidth(0.75).strokeColor(LINE).stroke();
    text(d.footer, L, 798, {
      size: 8,
      color: MUTED,
      opts: { width: R - L, align: 'center', lineBreak: false, height: 12 },
    });
  }
  doc.end();
  await done;
  return Buffer.concat(chunks);
}
