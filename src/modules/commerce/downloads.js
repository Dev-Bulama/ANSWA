/**
 * Downloads for digital products and book formats (D-197). An eBook or audiobook variant (or a digital
 * product without variants) carries a private file; after the order is paid the buyer downloads it
 * from the order page (`/o/:token/download/:itemId`), a limited number of times.
 */
import { db } from '../../db/knex.js';
import { env } from '../../config/env.js';
import { AppError, notFound } from '../../lib/errors.js';
import { scoped } from '../../lib/tenantRepo.js';
import { readStored } from '../../adapters/storage/index.js';
import { storeUpload } from '../system/files.service.js';
import { DIGITAL_FORMATS, getProduct, getProductRow } from './catalog.js';

export const DOWNLOAD_TYPES = [
  'application/pdf',
  'application/epub+zip',
  'application/x-mobipocket-ebook',
  'application/zip',
  'audio/mpeg',
  'audio/mp4',
  'audio/x-m4a',
  'audio/aac',
  'audio/wav',
  'video/mp4',
];
export const MAX_DOWNLOAD_BYTES = 100 * 1024 * 1024;
export const MAX_DOWNLOADS = 10;

/** Attach (or replace) the file buyers download: for one variant, or the whole product. */
export async function uploadDownload(ws, user, productId, { variantId = null, buffer, filename }) {
  const repo = scoped(db, ws.id);
  const p = await getProductRow(repo, productId);
  const v = variantId
    ? await repo.table('product_variants').where({ public_id: variantId, product_id: p.id }).first()
    : null;
  if (variantId && !v) throw notFound('Format');
  if (v && !DIGITAL_FORMATS.includes(v.format))
    throw new AppError(
      'NOT_DIGITAL',
      'Only eBook and audiobook formats have a file to download',
      422,
    );
  const stored = await storeUpload({
    buffer,
    filename: filename || 'download',
    allowed: DOWNLOAD_TYPES,
    maxBytes: MAX_DOWNLOAD_BYTES,
    workspaceId: ws.id,
    userId: user?.id ?? null,
    purpose: 'product:download',
  });
  const file = await db('files').where({ public_id: stored.id }).first('id');
  if (v) await repo.table('product_variants').where({ id: v.id }).update({ file_id: file.id });
  else
    await repo.table('products').where({ id: p.id }).update({ file_id: file.id, kind: 'digital' });
  return getProduct(repo, productId);
}

/** The file behind an order line, or null when the line isn't a download. */
export async function itemFileId(item) {
  const v = item.variant_id
    ? await db('product_variants').where({ id: item.variant_id }).first()
    : null;
  if (v?.format) return DIGITAL_FORMATS.includes(v.format) ? (v.file_id ?? null) : null;
  const p = item.product_id ? await db('products').where({ id: item.product_id }).first() : null;
  return p?.kind === 'digital' ? (p.file_id ?? null) : null;
}

/** Download links for a paid order (the order page and the confirmation message show them). */
export async function orderDownloads(order) {
  if (order.payment_status !== 'paid') return [];
  const items = await db('order_items').where({ order_id: order.id }).orderBy('id');
  const out = [];
  for (const i of items) {
    const fileId = await itemFileId(i);
    if (!fileId) continue;
    const f = await db('files').where({ id: fileId }).first('filename');
    out.push({
      itemId: i.id,
      name: i.name,
      file: f?.filename ?? 'download',
      left: Math.max(0, MAX_DOWNLOADS - Number(i.downloads ?? 0)),
      url: `/o/${order.token}/download/${i.id}`,
    });
  }
  return out;
}

export const downloadsUrl = (order) => `${env.APP_URL.replace(/\/$/, '')}/o/${order.token}`;

/** Stream one download (paid orders only, counted). */
export async function sendDownload(res, order, itemId) {
  if (order.payment_status !== 'paid')
    throw new AppError('NOT_PAID', 'This order isn’t paid yet', 403);
  const item = await db('order_items')
    .where({ id: Number(itemId), order_id: order.id })
    .first();
  if (!item) throw notFound('Download');
  const fileId = await itemFileId(item);
  if (!fileId) throw notFound('Download');
  if (Number(item.downloads) >= MAX_DOWNLOADS)
    throw new AppError(
      'DOWNLOAD_LIMIT',
      'This download link has been used too many times. Please contact the shop for a new one.',
      429,
    );
  const f = await db('files').where({ id: fileId }).first();
  const data = f && (await readStored(f.storage_key, f.driver));
  if (!data) throw notFound('Download');
  await db('order_items').where({ id: item.id }).increment('downloads', 1);
  res.set('Content-Type', f.mime).set('Cache-Control', 'private, no-store');
  res.attachment(f.filename || 'download');
  res.end(data);
}
