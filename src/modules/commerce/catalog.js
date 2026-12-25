/**
 * Product catalogue: products with optional variants, stock, images and
 * categories. Used by the dashboard, the hosted shop, chat product cards and
 * (as text) the knowledge base.
 */
import { z } from 'zod';
import { db } from '../../db/knex.js';
import { AppError, notFound } from '../../lib/errors.js';
import { newPublicId, slugify } from '../../lib/ids.js';
import { emit } from '../../lib/events.js';
import { signedUrl } from '../../adapters/storage/index.js';
import { formatMoney } from '../../lib/money.js';
import { rangeLabel, utilityOf, utilitySchema } from './utility.js';
import { commerceSettings } from './settings.js';

const json = (v) => (typeof v === 'string' ? JSON.parse(v) : (v ?? null));
const minor = z.number().int().min(0).max(1e13);

export const FORMATS = ['paperback', 'hardcover', 'ebook', 'audiobook'];
export const DIGITAL_FORMATS = ['ebook', 'audiobook'];
export const FORMAT_LABEL = {
  paperback: 'Paperback',
  hardcover: 'Hardcover',
  ebook: 'eBook (download)',
  audiobook: 'Audiobook (download)',
};

/** eBook/audiobook variants never run out. Every other product keeps its own stock rules (D-197). */
export const unlimitedStock = (variant) => DIGITAL_FORMATS.includes(variant?.format);

/** What a cart line is: a digital format variant is digital, a paperback physical, else the product's kind. */
export function lineKind(product, variant) {
  if (variant?.format) return DIGITAL_FORMATS.includes(variant.format) ? 'digital' : 'physical';
  return product.kind;
}

export const variantSchema = z.object({
  id: z.string().optional(),
  name: z.string().trim().min(1).max(160),
  // Same limit as option values: long provider plan names (VTpass data bundles) must fit.
  values: z.record(z.string().max(40), z.string().max(160)).optional(),
  sku: z.string().trim().max(64).nullish(),
  price: minor.nullish(),
  stock: z.number().int().min(0).max(1e7).nullish(),
  // D-197: book formats. eBook/audiobook variants are downloaded after payment (no address).
  format: z.enum(FORMATS).nullish(),
});

/** How customers get a product (D-199). 'auto' picks by kind and price: see `buyAction`. */
export const BUY_MODES = ['auto', 'cart', 'enquire', 'book'];

/**
 * What the store and chat offer for a product: 'utility' (its own form), 'cart' (Add to cart),
 * 'enquire' (Ask about this: properties, made-to-order, price on request) or 'book' (booking page).
 * Automatic: listings and products without a price are enquiries; everything else goes in the cart.
 * @param {{ kind: string, buyMode?: string, price: number, variants?: {price: number}[] }} p serialized product
 */
export function buyAction(p) {
  if (p.kind === 'utility') return 'utility';
  const mode = p.buyMode ?? 'auto';
  if (mode !== 'auto') return mode;
  if (p.kind === 'listing') return 'enquire';
  const priced = p.variants?.length ? p.variants.some((v) => v.price > 0) : p.price > 0;
  return priced ? 'cart' : 'enquire';
}

export const productSchema = z.object({
  name: z.string().trim().min(1).max(200),
  description: z.string().max(5000).nullish(),
  kind: z.enum(['physical', 'digital', 'service', 'listing', 'utility']).default('physical'),
  buyMode: z.enum(BUY_MODES).nullish(),
  utility: utilitySchema.nullish(),
  price: minor,
  compareAt: minor.nullish(),
  currency: z
    .string()
    .regex(/^[A-Z]{3}$/)
    .optional(),
  sku: z.string().trim().max(64).nullish(),
  categoryId: z.string().nullish(),
  category: z.string().trim().max(120).nullish(), // create-by-name (imports)
  trackStock: z.boolean().default(false),
  stock: z.number().int().min(0).max(1e7).nullish(),
  images: z
    .array(
      z.object({
        fileId: z.string().optional(),
        url: z
          .string()
          .max(1000)
          .regex(/^(https?:\/\/|\/)/)
          .optional(),
      }),
    )
    .max(10)
    .default([]),
  options: z
    .array(
      z.object({
        name: z.string().trim().min(1).max(40),
        values: z.array(z.string().trim().min(1).max(160)).min(1).max(100),
      }),
    )
    .max(3)
    .default([]),
  attributes: z.record(z.string().max(60), z.string().max(300)).default({}),
  variants: z.array(variantSchema).max(100).default([]),
  status: z.enum(['active', 'draft', 'archived']).default('active'),
  sourceUrl: z.url().max(1000).nullish(),
});

/** Stock left for a product/variant (null = not tracked = unlimited). */
export function available(product, variant = null) {
  if (!product.track_stock) return null;
  if (variant) return variant.stock ?? 0;
  return product.stock ?? 0;
}

export function imageUrls(images) {
  return (json(images) ?? [])
    .map((i) => (i.storageKey ? signedUrl(i.storageKey, 86400) : i.url))
    .filter(Boolean);
}

export function serializeProduct(...args) {
  const out = serializeProductFields(...args);
  out.action = buyAction(out);
  return out;
}

function serializeProductFields(p, { variants = [], category = null, files = {} } = {}) {
  const stockTotal = p.track_stock
    ? variants.length
      ? variants.reduce((a, v) => a + (v.stock ?? 0), 0)
      : (p.stock ?? 0)
    : null;
  return {
    id: p.public_id,
    name: p.name,
    slug: p.slug,
    description: p.description,
    kind: p.kind,
    utility: utilityOf(p),
    price: Number(p.price),
    compareAt: p.compare_at == null ? null : Number(p.compare_at),
    currency: p.currency,
    priceLabel: rangeLabel(utilityOf(p), p.currency) ?? formatMoney(p.price, p.currency),
    sku: p.sku,
    trackStock: Boolean(p.track_stock),
    stock: p.stock,
    inStock: stockTotal == null || stockTotal > 0,
    stockTotal,
    images: imageUrls(p.images),
    imageRefs: json(p.images) ?? [],
    options: json(p.options) ?? [],
    attributes: json(p.attributes) ?? {},
    category: category ? { id: category.public_id, name: category.name } : null,
    variants: variants.map((v) => ({
      id: v.public_id,
      name: v.name,
      values: json(v.values) ?? {},
      sku: v.sku,
      price: v.price == null ? Number(p.price) : Number(v.price),
      priceLabel: formatMoney(v.price ?? p.price, p.currency),
      stock: v.stock,
      inStock: !p.track_stock || unlimitedStock(v) || (v.stock ?? 0) > 0,
      format: v.format ?? null,
      file: v.file_id ? (files[v.file_id] ?? { name: 'File' }) : null,
    })),
    file: p.file_id ? (files[p.file_id] ?? { name: 'File' }) : null,
    buyMode: p.buy_mode ?? 'auto',
    onStore: Boolean(p.store_listed_at),
    sample: p.external_source === 'sample',
    status: p.status,
    sourceUrl: p.source_url,
    updatedAt: p.updated_at,
  };
}

/** Load products with variants and categories (batched). */
export async function hydrate(rows) {
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  const [variants, cats] = await Promise.all([
    db('product_variants').whereIn('product_id', ids).orderBy(['sort', 'id']),
    db('product_categories').whereIn('id', rows.map((r) => r.category_id).filter(Boolean)),
  ]);
  const fileIds = [...rows.map((r) => r.file_id), ...variants.map((v) => v.file_id)].filter(
    Boolean,
  );
  const files = Object.fromEntries(
    (fileIds.length
      ? await db('files').whereIn('id', fileIds).select('id', 'filename', 'size')
      : []
    ).map((f) => [f.id, { name: f.filename, size: Number(f.size ?? 0) }]),
  );
  return rows.map((p) =>
    serializeProduct(p, {
      variants: variants.filter((v) => v.product_id === p.id),
      category: cats.find((c) => c.id === p.category_id) ?? null,
      files,
    }),
  );
}

export async function listProducts(repo, { q, category, status, stock, page = 1, per = 24 } = {}) {
  let query = repo.table('products').whereNull('deleted_at');
  if (status) query = query.where('status', status);
  else query = query.whereNot('status', 'archived');
  if (category) {
    const c = await repo.table('product_categories').where({ public_id: category }).first('id');
    query = query.where('category_id', c?.id ?? 0);
  }
  if (q)
    query = query.where((w) =>
      w
        .where('name', 'like', `%${q}%`)
        .orWhere('sku', 'like', `%${q}%`)
        .orWhere('description', 'like', `%${q}%`),
    );
  if (stock === 'out')
    query = query
      .where('track_stock', true)
      .where((w) => w.where('stock', '<=', 0).orWhereNull('stock'));
  if (stock === 'low') query = query.where('track_stock', true).whereBetween('stock', [1, 5]);
  const total = Number((await query.clone().count({ n: '*' }).first()).n);
  const rows = await query
    .orderBy('updated_at', 'desc')
    .limit(per)
    .offset((page - 1) * per);
  return { products: await hydrate(rows), total, page, per };
}

export async function getProductRow(repo, publicId) {
  const p = await repo
    .table('products')
    .where({ public_id: publicId })
    .whereNull('deleted_at')
    .first();
  if (!p) throw notFound('Product');
  return p;
}

export async function getProduct(repo, publicId) {
  return (await hydrate([await getProductRow(repo, publicId)]))[0];
}

async function uniqueSlug(repo, name, exceptId = null) {
  const base = slugify(name, 200) || 'product';
  for (let i = 0; i < 50; i++) {
    const slug = i ? `${base}-${i + 1}` : base;
    const clash = await repo
      .table('products')
      .where({ slug })
      .modify((q) => exceptId && q.whereNot('id', exceptId))
      .first('id');
    if (!clash) return slug;
  }
  return `${base}-${Date.now().toString(36)}`;
}

async function categoryId(repo, input) {
  if (input.categoryId) {
    const c = await repo
      .table('product_categories')
      .where({ public_id: input.categoryId })
      .first('id');
    if (!c)
      throw new AppError('VALIDATION_FAILED', 'Please check the highlighted fields', 422, {
        details: { fields: { categoryId: 'Unknown category' } },
      });
    return c.id;
  }
  if (input.category) {
    const c = await repo.table('product_categories').where({ name: input.category }).first('id');
    if (c) return c.id;
    const [id] = await repo.insert('product_categories', {
      public_id: newPublicId(),
      name: input.category,
    });
    return id;
  }
  return null;
}

/** Resolve uploaded image file ids to storage keys we can sign later. */
async function imageRefs(workspaceId, images) {
  const out = [];
  for (const img of images) {
    if (img.fileId) {
      const f = await db('files')
        .where({ public_id: img.fileId, workspace_id: workspaceId })
        .first('storage_key');
      if (f) out.push({ fileId: img.fileId, storageKey: f.storage_key });
    } else if (img.url) out.push({ url: img.url });
  }
  return out;
}

/** Create or update a product (and replace its variants). Returns the public product. */
export async function saveProduct(repo, workspace, input, existing = null) {
  const parsed = productSchema.safeParse(input);
  if (!parsed.success)
    throw new AppError('VALIDATION_FAILED', 'Please check the highlighted fields', 422, {
      details: {
        fields: Object.fromEntries(parsed.error.issues.map((i) => [i.path.join('.'), i.message])),
      },
    });
  const data = parsed.data;
  if (data.kind === 'utility') {
    // Utilities are never out of stock; a "type any amount" product is priced from its minimum.
    data.utility = utilitySchema.parse(data.utility ?? {});
    data.trackStock = false;
    if (data.utility.amountMode === 'custom' && !data.variants.length)
      data.price = data.utility.min ?? data.price;
  }
  const row = {
    name: data.name,
    description: data.description ?? null,
    kind: data.kind,
    price: data.price,
    compare_at: data.compareAt ?? null,
    currency: data.currency ?? existing?.currency ?? workspace.currency ?? 'NGN',
    sku: data.sku ?? null,
    category_id: await categoryId(repo, data),
    track_stock: data.trackStock,
    stock: data.trackStock && !data.variants.length ? (data.stock ?? 0) : null,
    images: JSON.stringify(await imageRefs(workspace.id, data.images)),
    options: JSON.stringify(data.options),
    attributes: JSON.stringify(data.attributes),
    utility: data.kind === 'utility' ? JSON.stringify(data.utility) : null,
    status: data.status,
    source_url: data.sourceUrl ?? existing?.source_url ?? null,
    buy_mode:
      data.buyMode === undefined
        ? (existing?.buy_mode ?? null)
        : data.buyMode === 'auto'
          ? null
          : data.buyMode,
  };
  let id = existing?.id;
  const wasOut = existing ? await isOutOfStock(existing) : false;
  if (existing) {
    if (existing.name !== data.name) row.slug = await uniqueSlug(repo, data.name, existing.id);
    // D-201: an edited sample product is the owner's own now ("Remove samples" leaves it alone).
    if (existing.external_source === 'sample') row.external_source = null;
    await repo.table('products').where({ id }).update(row);
  } else {
    const store = commerceSettings(workspace).store; // D-198: auto-sync puts it straight on the store
    [id] = await repo.insert('products', {
      ...row,
      store_listed_at: store.setupAt && store.autoSync ? new Date() : null,
      public_id: newPublicId(),
      slug: await uniqueSlug(repo, data.name),
    });
  }
  // Variants: update by id, insert new, delete missing.
  const current = await repo.table('product_variants').where({ product_id: id });
  const keep = [];
  for (const [i, v] of data.variants.entries()) {
    const vr = {
      name: v.name,
      values: JSON.stringify(v.values ?? {}),
      sku: v.sku ?? null,
      price: v.price ?? null,
      stock: data.trackStock && !DIGITAL_FORMATS.includes(v.format) ? (v.stock ?? 0) : null,
      sort: i,
      format: v.format ?? null,
    };
    const match = v.id && current.find((c) => c.public_id === v.id);
    if (match) {
      await repo.table('product_variants').where({ id: match.id }).update(vr);
      keep.push(match.id);
    } else {
      const [vid] = await repo.insert('product_variants', {
        ...vr,
        public_id: newPublicId(),
        product_id: id,
      });
      keep.push(vid);
    }
  }
  const gone = current.filter((c) => !keep.includes(c.id)).map((c) => c.id);
  if (gone.length) await repo.table('product_variants').whereIn('id', gone).delete();
  const fresh = await repo.table('products').where({ id }).first();
  if (wasOut && !(await isOutOfStock(fresh)))
    emit('product.restocked', { workspaceId: workspace.id, productId: id });
  emit(existing ? 'product.updated' : 'product.created', {
    workspaceId: workspace.id,
    productId: id,
  });
  return (await hydrate([fresh]))[0];
}

export async function isOutOfStock(p) {
  if (!p.track_stock) return false;
  const vs = await db('product_variants').where({ product_id: p.id });
  return vs.length ? vs.every((v) => (v.stock ?? 0) <= 0) : (p.stock ?? 0) <= 0;
}

/** Change stock by delta (negative to reserve). Returns false if not enough stock. */
export async function adjustStock(trx, product, variant, delta) {
  if (!product.track_stock) return true;
  if (unlimitedStock(variant)) return true; // downloads never run out
  const table = variant ? 'product_variants' : 'products';
  const id = variant ? variant.id : product.id;
  const q = trx(table).where({ id });
  if (delta < 0) q.where('stock', '>=', -delta);
  const n = await q.update({ stock: trx.raw('COALESCE(stock,0) + ?', [delta]) });
  return n > 0;
}

/**
 * Products that match a shopper's words (for chat cards). FULLTEXT first,
 * then a LIKE fallback for short or partial words.
 */
export async function searchProducts(workspaceId, text, limit = 4) {
  const words = String(text)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 2 && !STOP.has(w));
  if (!words.length) return [];
  const base = () =>
    db('products').where({ workspace_id: workspaceId, status: 'active' }).whereNull('deleted_at');
  let rows = await base()
    .whereRaw('MATCH(name, description, sku) AGAINST (? IN NATURAL LANGUAGE MODE)', [
      words.join(' '),
    ])
    .orderByRaw('MATCH(name, description, sku) AGAINST (? IN NATURAL LANGUAGE MODE) DESC', [
      words.join(' '),
    ])
    .limit(limit);
  if (!rows.length)
    rows = await base()
      .where((w) => words.forEach((x) => w.orWhere('name', 'like', `%${x.replace(/s$/, '')}%`)))
      .limit(limit);
  return hydrate(rows);
}

/**
 * The catalogue's front window for "what do you sell?" (D-137): active products, the ones
 * customers ask about most first, in-stock before sold-out. One query plus hydrate.
 */
export async function topProducts(workspaceId, limit = 4) {
  const rows = await db('products as p')
    .where({ 'p.workspace_id': workspaceId, 'p.status': 'active' })
    .whereNull('p.deleted_at')
    .select('p.*')
    .select(
      db.raw('(SELECT COUNT(*) FROM product_inquiries i WHERE i.product_id = p.id) AS interest'),
    )
    .orderBy('interest', 'desc')
    .orderBy('p.id', 'desc')
    .limit(Math.max(limit * 3, 12));
  const all = await hydrate(rows);
  return [...all.filter((p) => p.inStock), ...all.filter((p) => !p.inStock)].slice(0, limit);
}

/**
 * Products whose name appears in any of the texts ("Jollof Rice", "jollof rice (large)" → its
 * base name), longest names first. Cheap: names only, no AI (D-133).
 */
export async function productsNamedIn(workspaceId, texts, limit = 3) {
  const hay = texts
    .filter(Boolean)
    .join('\n')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ');
  if (hay.trim().length < 3) return [];
  const rows = await db('products')
    .where({ workspace_id: workspaceId, status: 'active' })
    .whereNull('deleted_at')
    .orderBy('id', 'desc')
    .limit(2000)
    .select('id', 'name');
  const norm = (n) =>
    String(n)
      .toLowerCase()
      .replace(/\(.*?\)/g, ' ')
      .replace(/[^\p{L}\p{N}\s]/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  const hits = rows
    .map((r) => ({ id: r.id, n: norm(r.name) }))
    .filter((r) => r.n.length >= 4 && ` ${hay} `.includes(` ${r.n} `))
    .sort((a, b) => b.n.length - a.n.length)
    .slice(0, limit);
  if (!hits.length) return [];
  const full = await db('products').whereIn(
    'id',
    hits.map((h) => h.id),
  );
  const order = new Map(hits.map((h, i) => [h.id, i]));
  return hydrate(full.sort((a, b) => order.get(a.id) - order.get(b.id)));
}

const STOP = new Set(
  'the and for you have does what how much price prices cost costs your with any can want need buy order get there this that are sell selling available stock some please show see like would about menu'.split(
    ' ',
  ),
);

/** Plain-text catalogue for the knowledge base (name, price, description, options). */
export async function catalogKbText(workspaceId) {
  const rows = await db('products')
    .where({ workspace_id: workspaceId, status: 'active' })
    .whereNull('deleted_at')
    .orderBy('name');
  const products = await hydrate(rows);
  return products
    .map((p) =>
      [
        `${p.name}: ${p.priceLabel}${p.inStock ? '' : ' (out of stock)'}`,
        p.category ? `Category: ${p.category.name}` : null,
        p.description,
        p.variants.length
          ? `Options: ${p.variants.map((v) => `${v.name} ${v.priceLabel}`).join(', ')}`
          : null,
        Object.entries(p.attributes)
          .map(([k, v]) => `${k}: ${v}`)
          .join('; ') || null,
        p.utility
          ? `${p.utility.serviceLabel}: customers can buy it right here in the chat. They give their ${p.utility.accountLabel.toLowerCase()}${p.utility.amountMode === 'custom' ? ' and the amount' : ''}, pay online, and get it ${p.utility.delivery === 'auto' ? 'instantly' : 'as soon as the team sends it'}.`
          : null,
      ]
        .filter(Boolean)
        .join('\n'),
    )
    .join('\n\n');
}
