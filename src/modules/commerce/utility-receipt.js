/**
 * Image receipts for utility purchases (D-148). When airtime, data, a token or a TV subscription is
 * delivered, the chat message carries a branded JPEG receipt (the business's logo and colour, what
 * was bought, the number, the token, the reference and the date). Customers screenshot and forward
 * these, so an image travels better than a PDF link. Rendered with sharp + the bundled Inter fonts;
 * a rendering problem never blocks the delivery (the text message still goes).
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { db } from '../../db/knex.js';
import { readStored } from '../../adapters/storage/index.js';
import { formatMoney } from '../../lib/money.js';
import { logger } from '../../lib/logger.js';
import { brandKit } from '../content/brandkit.js';
import { storeUpload } from '../system/files.service.js';

const json = (v) => (typeof v === 'string' ? JSON.parse(v) : (v ?? null));
const FONT_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../assets/fonts',
);
const REGULAR = path.join(FONT_DIR, 'Inter-Regular.otf');
const BOLD = path.join(FONT_DIR, 'Inter-Bold.otf');

const W = 900;
const PAD = 60;
const INK = '#0f172a';
const MUTED = '#64748b';
const LINE = '#e2e8f0';
const GREEN = '#16a34a';

/** Channels that can show an image in the conversation. */
const IMAGE_CHANNELS = new Set([
  'web',
  'whatsapp',
  'telegram',
  'line',
  'viber',
  'messenger',
  'instagram',
]);

const esc = (s) =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

/** A safe #rrggbb, or the fallback. */
const hex = (c, fallback = '#4f46e5') => (/^#[0-9a-f]{6}$/i.test(String(c ?? '')) ? c : fallback);

/** White text on dark brand colours, dark text on light ones. */
function onColour(c) {
  const n = parseInt(c.slice(1), 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  return 0.299 * r + 0.587 * g + 0.114 * b > 170 ? INK : '#ffffff';
}

/** Render one block of text as a transparent PNG. */
async function text(str, { size, bold = false, color = INK, width = W - PAD * 2, align = 'left' }) {
  const render = (withFile) =>
    sharp({
      text: {
        text: `<span foreground="${color}">${esc(str)}</span>`,
        font: withFile
          ? `Inter ${bold ? 'Bold ' : ''}${size}`
          : `sans ${bold ? 'Bold ' : ''}${size}`,
        ...(withFile ? { fontfile: bold ? BOLD : REGULAR } : {}),
        width,
        rgba: true,
        wrap: 'word-char',
        align,
        dpi: 72,
      },
    })
      .png()
      .toBuffer({ resolveWithObject: true });
  // Some hosts can't load a font file: fall back to the system sans font (D-160).
  const { data, info } = await render(true).catch(() => render(false));
  return { input: data, w: info.width, h: info.height };
}

/** "1234567890123456789" → "1234 5678 9012 3456 789": tokens are read out and typed in fours. */
export const groupToken = (t) =>
  /^\d{12,}$/.test(String(t).replace(/[\s-]/g, ''))
    ? String(t)
        .replace(/[\s-]/g, '')
        .replace(/(\d{4})(?=\d)/g, '$1 ')
    : String(t);

const TITLES = {
  electricity: (dl) => (dl.token ? 'Electricity token' : 'Electricity paid'),
  airtime: () => 'Airtime sent',
  data: () => 'Data sent',
  cable: () => 'Subscription active',
};

function when(date, tz) {
  try {
    return new Intl.DateTimeFormat('en-GB', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      timeZone: tz || 'UTC',
    }).format(new Date(date));
  } catch {
    return new Date(date).toISOString().slice(0, 16).replace('T', ' ');
  }
}

/** The receipt's rows: [label, value]. */
export function receiptRows({ order, item, d, delivery, tz }) {
  const cur = order.currency;
  const rows = [['Product', item.name.split(' · ')[0]]];
  if (d.customerName) rows.push(['Name', d.customerName]);
  rows.push([
    d.accountLabel || 'Number',
    `${d.account}${d.meterType && d.meterType !== 'prepaid' ? ` (${d.meterType})` : ''}`,
  ]);
  if (d.plan) rows.push([d.service === 'cable' ? 'Package' : 'Plan', d.plan]);
  if (delivery.units) rows.push(['Units', `${delivery.units} kWh`]);
  rows.push(['Amount', formatMoney(d.amount, cur)]);
  if (Number(d.fee)) rows.push(['Service charge', formatMoney(d.fee, cur)]);
  rows.push(['Order', `#${order.number}`]);
  if (delivery.reference) rows.push(['Reference', String(delivery.reference)]);
  rows.push(['Date', when(delivery.at ?? new Date(), tz)]);
  return rows;
}

async function logoTile(ws, kit) {
  if (!kit.logoFileId) return null;
  try {
    const f = await db('files')
      .where({ id: kit.logoFileId, workspace_id: ws.id })
      .first('storage_key');
    const buf = f && (await readStored(f.storage_key));
    if (!buf) return null;
    const logo = await sharp(buf, { density: 300 })
      .resize({ width: 104, height: 104, fit: 'inside' })
      .png()
      .toBuffer({ resolveWithObject: true });
    const tile = await sharp({
      create: { width: 128, height: 128, channels: 4, background: '#ffffff' },
    })
      .composite([
        {
          input: logo.data,
          top: Math.round((128 - logo.info.height) / 2),
          left: Math.round((128 - logo.info.width) / 2),
        },
        {
          // Rounded corners.
          input: Buffer.from(
            '<svg width="128" height="128"><rect width="128" height="128" rx="24" fill="#fff"/></svg>',
          ),
          blend: 'dest-in',
        },
      ])
      .png()
      .toBuffer();
    return tile;
  } catch {
    return null;
  }
}

/**
 * The receipt JPEG for a delivered utility line.
 * @returns {Promise<Buffer>}
 */
export async function receiptImage({ ws, order, item, delivery }) {
  const d = json(item.details) ?? {};
  const kit = brandKit(ws);
  const brand = hex(kit.colors?.[0]);
  const onBrand = onColour(brand);
  const layers = [];
  const shapes = [];
  const inner = W - PAD * 2;

  // Header band: logo + business name.
  const HEAD = 200;
  shapes.push(`<rect width="${W}" height="${HEAD}" fill="${brand}"/>`);
  const logo = await logoTile(ws, kit);
  const nameX = logo ? PAD + 128 + 28 : PAD;
  if (logo) layers.push({ input: logo, top: Math.round((HEAD - 128) / 2), left: PAD });
  const name = await text(ws.name, {
    size: 40,
    bold: true,
    color: onBrand,
    width: W - nameX - PAD,
  });
  const sub = await text('Payment receipt', { size: 24, color: onBrand, width: W - nameX - PAD });
  const headBlock = name.h + 8 + sub.h;
  const headTop = Math.max(16, Math.round((HEAD - headBlock) / 2));
  layers.push({ input: name.input, top: headTop, left: nameX });
  layers.push({ input: sub.input, top: headTop + name.h + 8, left: nameX });

  // Success mark, title and amount.
  let y = HEAD + 52;
  shapes.push(
    `<circle cx="${W / 2}" cy="${y + 44}" r="44" fill="${GREEN}"/>`,
    `<path d="M${W / 2 - 20} ${y + 45} l14 14 l27 -29" stroke="#fff" stroke-width="9" fill="none" stroke-linecap="round" stroke-linejoin="round"/>`,
  );
  y += 88 + 28;
  const title = await text((TITLES[d.service] ?? (() => 'Purchase complete'))(delivery), {
    size: 36,
    bold: true,
    align: 'centre',
    width: inner,
  });
  layers.push({ input: title.input, top: y, left: Math.round((W - title.w) / 2) });
  y += title.h + 22;
  const total = Number(d.amount ?? 0) + Number(d.fee ?? 0);
  const amount = await text(formatMoney(total, order.currency), {
    size: 64,
    bold: true,
    color: INK,
    align: 'centre',
    width: inner,
  });
  layers.push({ input: amount.input, top: y, left: Math.round((W - amount.w) / 2) });
  y += amount.h + 36;

  // The token (electricity) or PIN, big and easy to copy by eye.
  if (delivery.token) {
    const label = await text(d.service === 'electricity' ? 'TOKEN' : 'PIN / CODE', {
      size: 22,
      bold: true,
      color: MUTED,
      align: 'centre',
      width: inner - 40,
    });
    const tok = await text(groupToken(delivery.token), {
      size: 44,
      bold: true,
      color: INK,
      align: 'centre',
      width: inner - 40,
    });
    const boxH = 28 + label.h + 10 + tok.h + 28;
    shapes.push(
      `<rect x="${PAD}" y="${y}" width="${inner}" height="${boxH}" rx="20" fill="${brand}" fill-opacity="0.08" stroke="${brand}" stroke-opacity="0.35" stroke-width="2" stroke-dasharray="10 8"/>`,
    );
    layers.push({ input: label.input, top: y + 28, left: Math.round((W - label.w) / 2) });
    layers.push({
      input: tok.input,
      top: y + 28 + label.h + 10,
      left: Math.round((W - tok.w) / 2),
    });
    y += boxH + 32;
  }

  // Details.
  const rows = receiptRows({ order, item, d, delivery, tz: ws.timezone });
  for (const [k, v] of rows) {
    const lab = await text(k, { size: 26, color: MUTED, width: 300 });
    const val = await text(v, { size: 26, bold: true, width: inner - 320, align: 'right' });
    const h = Math.max(lab.h, val.h);
    layers.push({ input: lab.input, top: y + 20, left: PAD });
    layers.push({ input: val.input, top: y + 20, left: W - PAD - val.w });
    y += h + 40;
    shapes.push(`<rect x="${PAD}" y="${y - 1}" width="${inner}" height="2" fill="${LINE}"/>`);
  }

  // Footer.
  y += 36;
  const thanks = await text('Thank you for your purchase!', {
    size: 28,
    bold: true,
    color: brand === '#ffffff' ? INK : brand,
    align: 'centre',
    width: inner,
  });
  layers.push({ input: thanks.input, top: y, left: Math.round((W - thanks.w) / 2) });
  y += thanks.h + 10;
  const contact = [kit.phone, kit.location].filter(Boolean).join('  ·  ');
  if (contact) {
    const c = await text(contact, { size: 22, color: MUTED, align: 'centre', width: inner });
    layers.push({ input: c.input, top: y, left: Math.round((W - c.w) / 2) });
    y += c.h;
  }
  const H = y + PAD;

  const bg = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}"><rect width="${W}" height="${H}" fill="#ffffff"/>${shapes.join('')}</svg>`,
  );
  return sharp(bg)
    .composite(layers)
    .flatten({ background: '#ffffff' })
    .jpeg({ quality: 86, mozjpeg: true })
    .toBuffer();
}

/**
 * Render and store the receipt for a delivered line, when the customer's conversation can show
 * images. Returns the internal file id to attach, or null. Never throws.
 */
export async function receiptFileFor(ws, order, item, delivery) {
  return (await makeReceiptFile(ws, order, item, delivery)).id;
}

/**
 * Like `receiptFileFor`, but says why there is no file: `{ id, error }` (`error` is null when the
 * chat simply can't show images). Never throws (D-160).
 */
export async function makeReceiptFile(ws, order, item, delivery) {
  try {
    if (!order.conversation_id) return { id: null, error: null };
    const conv = await db('conversations').where({ id: order.conversation_id }).first('channel_id');
    const channel = conv?.channel_id
      ? await db('channels').where({ id: conv.channel_id }).first('type')
      : null;
    if (channel && !IMAGE_CHANNELS.has(channel.type)) return { id: null, error: null };
    const fresh = (await db('workspaces').where({ id: ws.id }).first()) ?? ws;
    const buffer = await receiptImage({ ws: fresh, order, item, delivery });
    const file = await storeUpload({
      buffer,
      filename: `receipt-${order.number}.jpg`,
      allowed: ['image/jpeg'],
      maxBytes: 5 * 1024 * 1024,
      workspaceId: ws.id,
      purpose: 'receipt',
    });
    const row = await db('files').where({ public_id: file.id }).first('id');
    return { id: row?.id ?? null, error: row ? null : 'the image was not saved' };
  } catch (err) {
    logger.warn({ err: err.message, orderId: order.id }, 'utility receipt image failed');
    return { id: null, error: String(err.message || err).slice(0, 200) };
  }
}
