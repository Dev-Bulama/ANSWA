/**
 * Dashboard API for commerce (tenant router, /api/w/:ws/…): products,
 * categories, imports, coupons, delivery zones, settings, orders and
 * payment gateways.
 */
import express from 'express';
import { z } from 'zod';
import { db } from '../../db/knex.js';
import { validate } from '../../middleware/validate.js';
import { requirePermission } from '../../middleware/tenant.js';
import { rateLimit } from '../../middleware/rateLimit.js';
import { audit } from '../../lib/audit.js';
import { AppError, notFound } from '../../lib/errors.js';
import { newPublicId } from '../../lib/ids.js';
import { formatMoney } from '../../lib/money.js';
import { storeUpload, IMAGE_TYPES } from '../system/files.service.js';
import * as catalog from './catalog.js';
import * as imp from './import.js';
import * as menuPhoto from './menu-photo.js';
import * as store from './store-sync.js';
import * as cartSvc from './cart.js';
import * as orders from './orders.js';
import * as downloads from './downloads.js';
import * as storefront from './storefront.js';
import * as productReviews from './reviews.js';
import * as samples from './samples.js';
import { commerceSettings, commerceSettingsSchema, saveSettings } from './settings.js';
import * as kitchen from './kitchen.js';
import * as printers from './printers.js';
import * as pay from '../payments/service.js';
import * as alerts from '../payments/alerts.js';
import * as transfers from '../payments/transfer.js';

async function transferView(ws) {
  const gateways = await db('payment_accounts')
    .where({ workspace_id: ws.id, status: 'active' })
    .whereIn('provider', ['paystack', 'flutterwave'])
    .pluck('provider');
  return {
    settings: transfers.transferSettings(ws),
    available: transfers.transferAvailable(ws),
    gateways,
    demo: pay.demoPaymentsAllowed(),
    counts: await transfers.transferCounts(ws.id),
  };
}
import * as utilityFulfil from './utility-fulfil.js';
import * as utilityCatalog from './utility-catalog.js';
import { SERVICES as UTILITY_SERVICES } from './utility.js';

const ULID = z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/);
const WS = z.object({ ws: ULID });
const PP = z.object({ ws: ULID, productId: ULID });
const CAT = z.object({ ws: ULID, categoryId: ULID });
const CP = z.object({ ws: ULID, couponId: ULID });
const ZP = z.object({ ws: ULID, zoneId: ULID });
const OP = z.object({ ws: ULID, orderId: ULID });
const PROV = z.object({
  ws: ULID,
  provider: z.enum(['paystack', 'flutterwave', 'stripe', 'paypal']),
});
const minor = z.number().int().min(0).max(1e13);

const couponSchema = z.object({
  code: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z0-9_-]{3,40}$/, 'Letters, numbers, - and _ (3–40)'),
  type: z.enum(['percent', 'fixed', 'free_delivery']),
  value: z.number().int().min(0).max(1e13).default(0),
  minOrder: minor.default(0),
  maxUses: z.number().int().min(1).nullish(),
  startsAt: z.iso.datetime().nullish(),
  expiresAt: z.iso.datetime().nullish(),
  active: z.boolean().default(true),
});
const zoneSchema = z.object({
  name: z.string().trim().min(1).max(120),
  fee: minor,
  freeOver: minor.nullish(),
  eta: z.string().trim().max(80).nullish(),
  areas: z.array(z.string().trim().min(1).max(60)).max(50).default([]),
  active: z.boolean().default(true),
});

const serializeCoupon = (c, currency) => ({
  id: c.public_id,
  code: c.code,
  type: c.type,
  value: Number(c.value),
  label:
    c.type === 'percent'
      ? `${c.value}% off`
      : c.type === 'fixed'
        ? `${formatMoney(c.value, currency)} off`
        : 'Free delivery',
  minOrder: Number(c.min_order),
  maxUses: c.max_uses,
  used: c.used,
  startsAt: c.starts_at,
  expiresAt: c.expires_at,
  active: Boolean(c.active),
});
const serializeZone = (z_, currency) => ({
  id: z_.public_id,
  name: z_.name,
  fee: Number(z_.fee),
  feeLabel: formatMoney(z_.fee, currency),
  freeOver: z_.free_over == null ? null : Number(z_.free_over),
  eta: z_.eta,
  areas: typeof z_.areas === 'string' ? JSON.parse(z_.areas) : (z_.areas ?? []),
  active: Boolean(z_.active),
});

async function byPublic(repo, table, id, what) {
  const row = await repo.table(table).where({ public_id: id }).first();
  if (!row) throw notFound(what);
  return row;
}

export function registerCommerceRoutes(r) {
  // ---------------- products ----------------
  r.get(
    '/products',
    requirePermission('workspace.read'),
    validate({
      params: WS,
      query: z.object({
        q: z.string().max(100).optional(),
        category: ULID.optional(),
        status: z.enum(['active', 'draft', 'archived']).optional(),
        stock: z.enum(['out', 'low']).optional(),
        page: z.coerce.number().int().min(1).default(1),
      }),
    }),
    async (req, res) => {
      const [list, categories] = await Promise.all([
        catalog.listProducts(req.ctx.repo, req.valid.query),
        req.ctx.repo.table('product_categories').orderBy(['sort', 'name']),
      ]);
      res.json({ ...list, categories: categories.map((c) => ({ id: c.public_id, name: c.name })) });
    },
  );

  r.post(
    '/products',
    requirePermission('commerce.manage'),
    validate({ params: WS }),
    async (req, res) => {
      const product = await catalog.saveProduct(req.ctx.repo, req.ctx.workspace, req.body ?? {});
      res.status(201).json({ product });
    },
  );

  r.get(
    '/products/:productId',
    requirePermission('workspace.read'),
    validate({ params: PP }),
    async (req, res) => {
      const product = await catalog.getProduct(req.ctx.repo, req.valid.params.productId);
      const row = await catalog.getProductRow(req.ctx.repo, req.valid.params.productId);
      const [sold, waiting] = await Promise.all([
        req.ctx.repo
          .table('order_items')
          .where({ product_id: row.id })
          .join('orders', 'orders.id', 'order_items.order_id')
          .whereIn('orders.payment_status', ['paid', 'pay_on_delivery'])
          .sum({ n: 'order_items.qty' })
          .first(),
        req.ctx.repo
          .table('restock_requests')
          .where({ product_id: row.id })
          .whereNull('notified_at')
          .count({ n: '*' })
          .first(),
      ]);
      res.json({
        product: {
          ...product,
          sold: Number(sold?.n ?? 0),
          waitingForRestock: Number(waiting?.n ?? 0),
        },
      });
    },
  );

  r.put(
    '/products/:productId',
    requirePermission('commerce.manage'),
    validate({ params: PP }),
    async (req, res) => {
      const row = await catalog.getProductRow(req.ctx.repo, req.valid.params.productId);
      res.json({
        product: await catalog.saveProduct(req.ctx.repo, req.ctx.workspace, req.body ?? {}, row),
      });
    },
  );

  r.delete(
    '/products/:productId',
    requirePermission('commerce.manage'),
    validate({ params: PP }),
    async (req, res) => {
      const row = await catalog.getProductRow(req.ctx.repo, req.valid.params.productId);
      await req.ctx.repo
        .table('products')
        .where({ id: row.id })
        .update({ deleted_at: new Date(), status: 'archived' });
      const { emit } = await import('../../lib/events.js');
      emit('product.deleted', { workspaceId: req.ctx.workspace.id, productId: row.id });
      res.status(204).end();
    },
  );

  r.post(
    '/products/:productId/stock',
    requirePermission('commerce.manage'),
    validate({
      params: PP,
      body: z.object({ variantId: ULID.nullish(), stock: z.number().int().min(0).max(1e7) }),
    }),
    async (req, res) => {
      const row = await catalog.getProductRow(req.ctx.repo, req.valid.params.productId);
      const wasOut = await catalog.isOutOfStock(row);
      if (req.valid.body.variantId) {
        const n = await req.ctx.repo
          .table('product_variants')
          .where({ product_id: row.id, public_id: req.valid.body.variantId })
          .update({ stock: req.valid.body.stock });
        if (!n) throw notFound('Option');
      } else
        await req.ctx.repo
          .table('products')
          .where({ id: row.id })
          .update({ stock: req.valid.body.stock, track_stock: true });
      const fresh = await req.ctx.repo.table('products').where({ id: row.id }).first();
      if (wasOut && !(await catalog.isOutOfStock(fresh))) {
        const { emit } = await import('../../lib/events.js');
        await emit('product.restocked', { workspaceId: req.ctx.workspace.id, productId: row.id });
      }
      res.json({ product: await catalog.getProduct(req.ctx.repo, row.public_id) });
    },
  );

  // D-198: the online store the AI sets up (/s/:slug) and its product sync.
  const freshWs = async (req) => db('workspaces').where({ id: req.ctx.workspace.id }).first();
  const storeFields = z.object({
    name: z.string().trim().max(80).optional(),
    tagline: z.string().trim().max(160).optional(),
    about: z.string().trim().max(600).optional(),
    color: z
      .string()
      .regex(/^#[0-9a-fA-F]{6}$/)
      .nullish(),
    autoSync: z.boolean().optional(),
    botId: z.string().max(26).nullish(),
  });
  r.get(
    '/commerce/storefront',
    requirePermission('workspace.read'),
    validate({ params: WS }),
    async (req, res) => res.json({ store: await storefront.storeStatus(await freshWs(req)) }),
  );
  r.post(
    '/commerce/storefront/setup',
    requirePermission('commerce.manage'),
    rateLimit({
      name: 'store-setup',
      limit: 10,
      windowSec: 600,
      key: (req) => `ws:${req.ctx.workspace.id}`,
    }),
    validate({
      params: WS,
      body: storeFields.extend({ instructions: z.string().trim().max(500).optional() }),
    }),
    async (req, res) => {
      const store = await storefront.setupStore(await freshWs(req), req.valid.body);
      await audit(req, 'commerce.store_setup', { targetType: 'workspace' });
      res.json({ store });
    },
  );
  r.patch(
    '/commerce/storefront',
    requirePermission('commerce.manage'),
    validate({ params: WS, body: storeFields.extend({ offline: z.boolean().optional() }) }),
    async (req, res) => {
      res.json({ store: await storefront.updateStore(await freshWs(req), req.valid.body) });
    },
  );
  // D-201: sample products to try the store with.
  r.get('/commerce/samples', requirePermission('workspace.read'), async (req, res) => {
    const ws = req.ctx.workspace;
    res.json({ ...samples.sampleOptions(ws), samples: await samples.sampleCount(ws) });
  });
  r.post(
    '/commerce/samples',
    requirePermission('commerce.manage'),
    validate({
      params: WS,
      body: z.object({ set: z.enum(Object.keys(samples.CATALOGUES)).optional() }),
    }),
    async (req, res) => {
      const out = await samples.addSamples(req.ctx.workspace, req.valid.body.set);
      await audit(req, 'commerce.samples_added', { targetType: 'workspace' });
      res.status(201).json(out);
    },
  );
  r.delete('/commerce/samples', requirePermission('commerce.manage'), async (req, res) => {
    const out = await samples.removeSamples(req.ctx.workspace);
    await audit(req, 'commerce.samples_removed', { targetType: 'workspace' });
    res.json(out);
  });
  // D-200: reviews buyers left on products.
  r.get(
    '/product-reviews',
    requirePermission('workspace.read'),
    validate({
      params: WS,
      query: z.object({
        status: z.enum(['published', 'pending', 'hidden']).optional(),
        productId: z.string().max(26).optional(),
      }),
    }),
    async (req, res) => {
      res.json(await productReviews.listReviews(req.ctx.workspace, req.valid.query));
    },
  );
  r.patch(
    '/product-reviews/:productReviewId',
    requirePermission('commerce.manage'),
    validate({
      params: WS.extend({ productReviewId: z.string().max(26) }),
      body: z.object({
        status: z.enum(['published', 'hidden']).optional(),
        reply: z.string().max(2000).nullish(),
      }),
    }),
    async (req, res) => {
      const review = await productReviews.updateReview(
        req.ctx.workspace,
        req.valid.params.productReviewId,
        req.valid.body,
      );
      await audit(req, 'commerce.product_review_updated', { targetType: 'product_review' });
      res.json({ review });
    },
  );
  r.delete(
    '/commerce/storefront',
    requirePermission('commerce.manage'),
    validate({ params: WS }),
    async (req, res) => {
      const store = await storefront.deleteStore(await freshWs(req));
      await audit(req, 'commerce.store_deleted', { targetType: 'workspace' });
      res.json({ store });
    },
  );
  r.post(
    '/commerce/storefront/sync',
    requirePermission('commerce.manage'),
    validate({ params: WS }),
    async (req, res) => {
      const added = await storefront.syncStore(await freshWs(req));
      res.json({ added, store: await storefront.storeStatus(await freshWs(req)) });
    },
  );
  r.post(
    '/commerce/storefront/logo',
    requirePermission('commerce.manage'),
    express.raw({ type: () => true, limit: 3 * 1024 * 1024 + 1024 }),
    validate({ params: WS }),
    async (req, res) => {
      const store = await storefront.uploadStoreLogo(await freshWs(req), req.ctx.user, {
        buffer: Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0),
        filename: String(req.get('x-filename') || 'logo')
          .replace(/[^\w.\- ]+/g, '_')
          .slice(0, 120),
      });
      res.status(201).json({ store });
    },
  );

  // D-197: the eBook / audiobook file a buyer downloads (one per format, or the whole product).
  r.post(
    '/products/:productId/download',
    requirePermission('commerce.manage'),
    express.raw({ type: () => true, limit: downloads.MAX_DOWNLOAD_BYTES + 1024 }),
    validate({ params: PP, query: z.object({ variantId: ULID.optional() }) }),
    async (req, res) => {
      const product = await downloads.uploadDownload(
        req.ctx.workspace,
        req.ctx.user,
        req.valid.params.productId,
        {
          variantId: req.valid.query.variantId ?? null,
          buffer: Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0),
          filename: String(req.get('x-filename') || 'download')
            .replace(/[^\w.\- ]+/g, '_')
            .slice(0, 120),
        },
      );
      res.status(201).json({ product });
    },
  );

  r.post(
    '/products/images',
    requirePermission('commerce.manage'),
    express.raw({ type: () => true, limit: 5 * 1024 * 1024 }),
    validate({ params: WS }),
    async (req, res) => {
      const file = await storeUpload({
        buffer: Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0),
        filename: String(req.get('x-filename') || 'product')
          .replace(/[^\w.\- ]+/g, '_')
          .slice(0, 120),
        allowed: IMAGE_TYPES.filter((t) => t !== 'image/svg+xml' && t !== 'image/x-icon'),
        maxBytes: 5 * 1024 * 1024,
        workspaceId: req.ctx.workspace.id,
        userId: req.ctx.user.id,
        purpose: 'product',
        visibility: 'public',
      });
      res.status(201).json({ file: { id: file.id, url: file.url } });
    },
  );

  r.post(
    '/products/import/csv',
    requirePermission('commerce.manage'),
    validate({
      params: WS,
      body: z.object({ csv: z.string().min(1).max(5_000_000), commit: z.boolean().default(false) }),
    }),
    async (req, res) => {
      const parsed = imp.parseCatalogCsv(req.valid.body.csv);
      if (!req.valid.body.commit)
        return res.json({
          preview: parsed.items.slice(0, 20),
          count: parsed.items.length,
          errors: parsed.errors,
          columns: parsed.columns,
        });
      const result = await imp.saveImported(req.ctx.repo, req.ctx.workspace, parsed.items);
      await audit(req, 'products.import', {
        meta: { source: 'csv', ...result, errors: result.errors.length },
      });
      res.json({ ...result, errors: [...parsed.errors, ...result.errors] });
    },
  );

  r.post(
    '/products/import/url',
    requirePermission('commerce.manage'),
    rateLimit({
      name: 'product-import',
      limit: 10,
      windowSec: 600,
      key: (req) => req.ctx.workspace.id,
    }),
    validate({
      params: WS,
      body: z.object({ url: z.url().max(1000), commit: z.boolean().default(false) }),
    }),
    async (req, res) => {
      const found = await imp.discoverProducts(req.valid.body.url);
      if (!found.items.length)
        throw new AppError(
          'NO_PRODUCTS_FOUND',
          'We couldn’t find products on that page. Try your shop or a product page, or import a CSV instead.',
          422,
        );
      if (!req.valid.body.commit)
        return res.json({
          source: found.source,
          count: found.items.length,
          preview: found.items.slice(0, 20),
        });
      const result = await imp.saveImported(req.ctx.repo, req.ctx.workspace, found.items);
      await audit(req, 'products.import', {
        meta: { source: found.source, created: result.created },
      });
      res.json({ source: found.source, ...result });
    },
  );

  // ---------------- Menu import from a photo (D-223) ----------------
  r.post(
    '/products/import/menu-photo',
    requirePermission('commerce.manage'),
    rateLimit({
      name: 'menu-photo',
      limit: 30,
      windowSec: 3600,
      key: (req) => req.ctx.workspace.id,
    }),
    express.raw({ type: () => true, limit: menuPhoto.MAX_MENU_BYTES + 1024 }),
    validate({ params: WS }),
    async (req, res) => {
      const mime = String(req.headers['content-type'] ?? '')
        .split(';')[0]
        .trim();
      const out = await menuPhoto.startMenuRead(req.ctx.workspace, {
        buffer: Buffer.isBuffer(req.body) ? req.body : null,
        mime,
      });
      res.status(202).json(out);
    },
  );
  r.get(
    '/products/import/menu-photo/:readId',
    requirePermission('commerce.manage'),
    validate({ params: z.object({ ws: ULID, readId: ULID }) }),
    async (req, res) => {
      res.json(await menuPhoto.getMenuRead(req.ctx.workspace, req.valid.params.readId));
    },
  );
  r.post(
    '/products/import/menu',
    requirePermission('commerce.manage'),
    validate({
      params: WS,
      body: z.object({ items: z.array(menuPhoto.menuItemSchema).min(1).max(300) }),
    }),
    async (req, res) => {
      const result = await imp.saveImported(
        req.ctx.repo,
        req.ctx.workspace,
        req.valid.body.items.map(menuPhoto.productInput),
      );
      await audit(req, 'products.import', {
        meta: { source: 'menu_photo', created: result.created },
      });
      res.json(result);
    },
  );

  // ---------------- WooCommerce store sync (D-163) ----------------
  r.get('/commerce/store', requirePermission('workspace.read'), async (req, res) => {
    res.json(await store.storeStatus(req.ctx.workspace.id));
  });
  const storeLimit = rateLimit({
    name: 'store-connect',
    limit: 10,
    windowSec: 600,
    key: (req) => req.ctx.workspace.id,
  });
  r.post(
    '/commerce/store/link',
    requirePermission('commerce.manage'),
    storeLimit,
    validate({ params: WS, body: z.object({ url: z.string().trim().min(3).max(300) }) }),
    async (req, res) => {
      res.json(await store.connectLink(req.ctx.workspace, req.valid.body.url));
    },
  );
  r.post(
    '/commerce/store/connect',
    requirePermission('commerce.manage'),
    storeLimit,
    validate({
      params: WS,
      body: z.object({
        demo: z.boolean().optional(),
        url: z.string().trim().max(300).optional(),
        consumerKey: z.string().trim().max(100).optional(),
        consumerSecret: z.string().trim().max(100).optional(),
      }),
    }),
    async (req, res) => {
      const status = await store.connectKeys(req.ctx.workspace, req.valid.body);
      await audit(req, 'store.connect', { meta: { url: status.url } });
      res.json(status);
    },
  );
  r.post(
    '/commerce/store/sync',
    requirePermission('commerce.manage'),
    validate({ params: WS, body: z.object({ full: z.boolean().default(false) }) }),
    async (req, res) => {
      res.json(await store.syncNow(req.ctx.workspace.id, { full: req.valid.body.full }));
    },
  );
  r.patch(
    '/commerce/store',
    requirePermission('commerce.manage'),
    validate({ params: WS, body: z.object({ autoSync: z.boolean() }) }),
    async (req, res) => {
      res.json(await store.setAutoSync(req.ctx.workspace.id, req.valid.body.autoSync));
    },
  );
  r.delete('/commerce/store', requirePermission('commerce.manage'), async (req, res) => {
    const status = await store.disconnectStore(req.ctx.workspace.id);
    await audit(req, 'store.disconnect', {});
    res.json(status);
  });

  // ---------------- categories ----------------
  r.get('/product-categories', requirePermission('workspace.read'), async (req, res) => {
    const rows = await req.ctx.repo.table('product_categories').orderBy(['sort', 'name']);
    res.json({ categories: rows.map((c) => ({ id: c.public_id, name: c.name })) });
  });
  r.post(
    '/product-categories',
    requirePermission('commerce.manage'),
    validate({ params: WS, body: z.object({ name: z.string().trim().min(1).max(120) }) }),
    async (req, res) => {
      const dupe = await req.ctx.repo
        .table('product_categories')
        .where({ name: req.valid.body.name })
        .first();
      if (dupe) throw new AppError('CATEGORY_EXISTS', 'That category already exists.', 409);
      const id = newPublicId();
      await req.ctx.repo.insert('product_categories', { public_id: id, name: req.valid.body.name });
      res.status(201).json({ category: { id, name: req.valid.body.name } });
    },
  );
  r.patch(
    '/product-categories/:categoryId',
    requirePermission('commerce.manage'),
    validate({ params: CAT, body: z.object({ name: z.string().trim().min(1).max(120) }) }),
    async (req, res) => {
      const c = await byPublic(
        req.ctx.repo,
        'product_categories',
        req.valid.params.categoryId,
        'Category',
      );
      await req.ctx.repo
        .table('product_categories')
        .where({ id: c.id })
        .update({ name: req.valid.body.name });
      res.json({ category: { id: c.public_id, name: req.valid.body.name } });
    },
  );
  r.delete(
    '/product-categories/:categoryId',
    requirePermission('commerce.manage'),
    validate({ params: CAT }),
    async (req, res) => {
      const c = await byPublic(
        req.ctx.repo,
        'product_categories',
        req.valid.params.categoryId,
        'Category',
      );
      await req.ctx.repo.table('product_categories').where({ id: c.id }).delete();
      res.status(204).end();
    },
  );

  // ---------------- coupons ----------------
  r.get('/coupons', requirePermission('workspace.read'), async (req, res) => {
    const rows = await req.ctx.repo.table('coupons').orderBy('created_at', 'desc');
    res.json({ coupons: rows.map((c) => serializeCoupon(c, req.ctx.workspace.currency)) });
  });
  r.post(
    '/coupons',
    requirePermission('commerce.manage'),
    validate({ params: WS, body: couponSchema }),
    async (req, res) => {
      const b = req.valid.body;
      if (b.type === 'percent' && (b.value < 1 || b.value > 100))
        throw new AppError('VALIDATION_FAILED', 'Please check the highlighted fields', 422, {
          details: { fields: { value: 'Between 1 and 100' } },
        });
      if (await req.ctx.repo.table('coupons').where({ code: b.code }).first('id'))
        throw new AppError('COUPON_EXISTS', 'That code already exists.', 409);
      const id = newPublicId();
      await req.ctx.repo.insert('coupons', {
        public_id: id,
        code: b.code,
        type: b.type,
        value: b.value,
        min_order: b.minOrder,
        max_uses: b.maxUses ?? null,
        starts_at: b.startsAt ? new Date(b.startsAt) : null,
        expires_at: b.expiresAt ? new Date(b.expiresAt) : null,
        active: b.active,
      });
      res.status(201).json({
        coupon: serializeCoupon(
          await req.ctx.repo.table('coupons').where({ public_id: id }).first(),
          req.ctx.workspace.currency,
        ),
      });
    },
  );
  r.patch(
    '/coupons/:couponId',
    requirePermission('commerce.manage'),
    validate({
      params: CP,
      body: z.object({
        active: z.boolean().optional(),
        expiresAt: z.iso.datetime().nullish(),
        maxUses: z.number().int().min(1).nullish(),
      }),
    }),
    async (req, res) => {
      const c = await byPublic(req.ctx.repo, 'coupons', req.valid.params.couponId, 'Coupon');
      const b = req.valid.body;
      const patch = {};
      if (b.active !== undefined) patch.active = b.active;
      if (b.expiresAt !== undefined) patch.expires_at = b.expiresAt ? new Date(b.expiresAt) : null;
      if (b.maxUses !== undefined) patch.max_uses = b.maxUses;
      if (Object.keys(patch).length)
        await req.ctx.repo.table('coupons').where({ id: c.id }).update(patch);
      res.json({
        coupon: serializeCoupon(
          await req.ctx.repo.table('coupons').where({ id: c.id }).first(),
          req.ctx.workspace.currency,
        ),
      });
    },
  );
  r.delete(
    '/coupons/:couponId',
    requirePermission('commerce.manage'),
    validate({ params: CP }),
    async (req, res) => {
      const c = await byPublic(req.ctx.repo, 'coupons', req.valid.params.couponId, 'Coupon');
      await req.ctx.repo.table('coupons').where({ id: c.id }).delete();
      res.status(204).end();
    },
  );

  // ---------------- delivery zones + settings ----------------
  r.get('/delivery-zones', requirePermission('workspace.read'), async (req, res) => {
    const rows = await req.ctx.repo.table('delivery_zones').orderBy(['sort', 'name']);
    res.json({ zones: rows.map((x) => serializeZone(x, req.ctx.workspace.currency)) });
  });
  r.post(
    '/delivery-zones',
    requirePermission('commerce.manage'),
    validate({ params: WS, body: zoneSchema }),
    async (req, res) => {
      const b = req.valid.body;
      const id = newPublicId();
      await req.ctx.repo.insert('delivery_zones', {
        public_id: id,
        name: b.name,
        fee: b.fee,
        free_over: b.freeOver ?? null,
        eta: b.eta ?? null,
        areas: JSON.stringify(b.areas),
        active: b.active,
      });
      res.status(201).json({
        zone: serializeZone(
          await req.ctx.repo.table('delivery_zones').where({ public_id: id }).first(),
          req.ctx.workspace.currency,
        ),
      });
    },
  );
  r.patch(
    '/delivery-zones/:zoneId',
    requirePermission('commerce.manage'),
    validate({ params: ZP, body: zoneSchema.partial() }),
    async (req, res) => {
      const z_ = await byPublic(
        req.ctx.repo,
        'delivery_zones',
        req.valid.params.zoneId,
        'Delivery area',
      );
      const b = req.valid.body;
      const patch = {};
      for (const [k, col] of [
        ['name', 'name'],
        ['fee', 'fee'],
        ['freeOver', 'free_over'],
        ['eta', 'eta'],
        ['active', 'active'],
      ])
        if (b[k] !== undefined) patch[col] = b[k];
      if (b.areas) patch.areas = JSON.stringify(b.areas);
      if (Object.keys(patch).length)
        await req.ctx.repo.table('delivery_zones').where({ id: z_.id }).update(patch);
      res.json({
        zone: serializeZone(
          await req.ctx.repo.table('delivery_zones').where({ id: z_.id }).first(),
          req.ctx.workspace.currency,
        ),
      });
    },
  );
  r.delete(
    '/delivery-zones/:zoneId',
    requirePermission('commerce.manage'),
    validate({ params: ZP }),
    async (req, res) => {
      const z_ = await byPublic(
        req.ctx.repo,
        'delivery_zones',
        req.valid.params.zoneId,
        'Delivery area',
      );
      await req.ctx.repo.table('delivery_zones').where({ id: z_.id }).delete();
      res.status(204).end();
    },
  );

  r.get('/commerce/settings', requirePermission('workspace.read'), async (req, res) => {
    res.json({
      settings: commerceSettings(req.ctx.workspace),
      shopUrl: `/s/${req.ctx.workspace.slug}`,
      currency: req.ctx.workspace.currency,
    });
  });
  r.put(
    '/commerce/settings',
    requirePermission('commerce.manage'),
    validate({ params: WS, body: commerceSettingsSchema }),
    async (req, res) => {
      res.json({ settings: await saveSettings(req.ctx.workspace, 'commerce', req.valid.body) });
    },
  );

  // D-221: restaurants. Settings live in commerce.kitchen (PUT /commerce/settings { kitchen }).
  r.get('/commerce/kitchen', requirePermission('workspace.read'), async (req, res) => {
    const ws = req.ctx.workspace;
    const k = kitchen.kitchenOf(ws);
    res.json({
      kitchen: k,
      status: kitchen.kitchenStatus(ws),
      tables: k.dineIn.enabled ? await kitchen.tableLinks(ws) : [],
    });
  });
  r.get('/commerce/kitchen/orders', requirePermission('inbox.reply'), async (req, res) => {
    res.json({
      orders: await kitchen.kitchenOrders(req.ctx.workspace),
      status: kitchen.kitchenStatus(req.ctx.workspace),
    });
  });

  // D-222: kitchen printers that fetch tickets over the internet.
  const PRN = z.object({ ws: ULID, printerId: ULID });
  const printerBody = z.object({
    name: z.string().trim().min(1).max(80),
    kind: z.enum(printers.PRINTER_KINDS),
    width: z.number().int().min(24).max(64).default(48),
    copies: z.number().int().min(1).max(3).default(1),
  });
  r.get('/commerce/printers', requirePermission('workspace.read'), async (req, res) => {
    res.json({ printers: await printers.listPrinters(req.ctx.workspace) });
  });
  r.post(
    '/commerce/printers',
    requirePermission('commerce.manage'),
    validate({ params: WS, body: printerBody }),
    async (req, res) => {
      res
        .status(201)
        .json({ printer: await printers.addPrinter(req.ctx.workspace, req.valid.body) });
    },
  );
  r.patch(
    '/commerce/printers/:printerId',
    requirePermission('commerce.manage'),
    validate({
      params: PRN,
      body: z
        .object({
          name: z.string().trim().min(1).max(80),
          width: z.number().int().min(24).max(64),
          copies: z.number().int().min(1).max(3),
          active: z.boolean(),
        })
        .partial(),
    }),
    async (req, res) => {
      res.json({
        printer: await printers.updatePrinter(
          req.ctx.workspace,
          req.valid.params.printerId,
          req.valid.body,
        ),
      });
    },
  );
  r.delete(
    '/commerce/printers/:printerId',
    requirePermission('commerce.manage'),
    validate({ params: PRN }),
    async (req, res) => {
      await printers.removePrinter(req.ctx.workspace, req.valid.params.printerId);
      res.json({ ok: true });
    },
  );
  r.post(
    '/commerce/printers/:printerId/test',
    requirePermission('commerce.manage'),
    validate({ params: PRN }),
    async (req, res) => {
      res.json(await printers.testPrint(req.ctx.workspace, req.valid.params.printerId));
    },
  );
  r.post(
    '/orders/:orderId/print',
    requirePermission('inbox.reply'),
    validate({ params: OP }),
    async (req, res) => {
      const o = await orders.getOrder(req.ctx.repo, req.valid.params.orderId);
      res.json(await printers.printOrder(req.ctx.workspace, o));
    },
  );

  r.get('/commerce/summary', requirePermission('workspace.read'), async (req, res) => {
    const since = new Date(Date.now() - 30 * 86400_000);
    const paid = await req.ctx.repo
      .table('orders')
      .where('created_at', '>=', since)
      .where('payment_status', 'paid')
      .sum({ s: 'total' })
      .count({ n: '*' })
      .first();
    const counts = await req.ctx.repo
      .table('orders')
      .select('status')
      .count({ n: '*' })
      .groupBy('status');
    const outOfStock = await req.ctx.repo
      .table('products')
      .whereNull('deleted_at')
      .where({ status: 'active', track_stock: true })
      .where((w) => w.where('stock', '<=', 0).orWhereNull('stock'))
      .count({ n: '*' })
      .first();
    const cur = req.ctx.workspace.currency ?? 'NGN';
    const revenue = Number(paid?.s ?? 0);
    const n = Number(paid?.n ?? 0);
    res.json({
      revenue30d: revenue,
      revenueLabel: formatMoney(revenue, cur),
      paidOrders30d: n,
      averageOrderLabel: formatMoney(n ? Math.round(revenue / n / 100) * 100 : 0, cur),
      statusCounts: Object.fromEntries(counts.map((c) => [c.status, Number(c.n)])),
      outOfStock: Number(outOfStock?.n ?? 0),
    });
  });

  // ---------------- orders ----------------
  r.get(
    '/orders',
    requirePermission('workspace.read'),
    validate({
      params: WS,
      query: z.object({
        status: z.enum(['open', ...Object.keys(orders.STATUS_LABEL)]).optional(),
        q: z.string().max(100).optional(),
        page: z.coerce.number().int().min(1).default(1),
      }),
    }),
    async (req, res) => {
      const { status, q, page } = req.valid.query;
      let query = req.ctx.repo.table('orders');
      if (status === 'open')
        query = query.whereIn('status', [
          'pending_payment',
          'paid',
          'processing',
          'ready',
          'out_for_delivery',
        ]);
      else if (status) query = query.where('status', status);
      if (q) {
        const num = Number(String(q).replace(/^#/, ''));
        query = query.where((w) => {
          w.where('customer_name', 'like', `%${q}%`)
            .orWhere('customer_phone', 'like', `%${q}%`)
            .orWhere('customer_email', 'like', `%${q}%`);
          if (Number.isInteger(num)) w.orWhere('number', num);
          // The order number from the online store (WooCommerce, D-163).
          w.orWhere('external_ref', String(q).replace(/^#/, '').trim());
        });
      }
      const per = 25;
      const total = Number((await query.clone().count({ n: '*' }).first()).n);
      const rows = await query
        .orderBy('id', 'desc')
        .limit(per)
        .offset((page - 1) * per);
      const counts = rows.length
        ? await db('order_items')
            .whereIn(
              'order_id',
              rows.map((o) => o.id),
            )
            .select('order_id')
            .sum({ n: 'qty' })
            .groupBy('order_id')
        : [];
      res.json({
        orders: rows.map((o) =>
          orders.serializeOrder(o, {
            itemCount: Number(counts.find((c) => c.order_id === o.id)?.n ?? 0),
          }),
        ),
        total,
        page,
        per,
      });
    },
  );

  r.post(
    '/orders',
    requirePermission('inbox.reply'),
    validate({
      params: WS,
      body: z.object({
        items: z
          .array(
            z.object({
              productId: ULID,
              variantId: ULID.nullish(),
              qty: z.number().int().min(1).max(999),
            }),
          )
          .min(1)
          .max(50),
        customer: z.object({
          name: z.string().trim().min(1).max(160),
          phone: z.string().trim().max(32).nullish(),
          email: z.email().nullish(),
        }),
        fulfilment: z.enum(['delivery', 'pickup']).default('pickup'),
        zoneId: ULID.nullish(),
        address: z.string().trim().max(500).nullish(),
        note: z.string().trim().max(1000).nullish(),
        couponCode: z.string().trim().max(40).nullish(),
        conversationId: ULID.nullish(),
        sendPaymentLink: z.boolean().default(false),
      }),
    }),
    async (req, res) => {
      const b = req.valid.body;
      const conv = b.conversationId
        ? await req.ctx.repo.table('conversations').where({ public_id: b.conversationId }).first()
        : null;
      if (b.conversationId && !conv) throw notFound('Conversation');
      let cart = await cartSvc.createCart(req.ctx.workspace.id, {
        conversationId: conv?.id ?? null,
        contactId: conv?.contact_id ?? null,
        channel: 'dashboard',
      });
      for (const it of b.items) cart = await cartSvc.setItem(cart, { ...it, add: true });
      if (b.couponCode) cart = await cartSvc.applyCoupon(cart, b.couponCode);
      const order = await orders.placeOrder(
        req.ctx.workspace,
        cart,
        {
          ...b.customer,
          fulfilment: b.fulfilment,
          zoneId: b.zoneId,
          address: b.address,
          note: b.note,
        },
        { channel: 'dashboard', userId: req.ctx.user.id },
      );
      let payment = null;
      if (b.sendPaymentLink && order.total > 0) {
        payment = await orders.orderPayment(req.ctx.workspace, order);
        if (conv) {
          const { messageCustomer } = await import('./customers.js');
          await messageCustomer({
            workspace: req.ctx.workspace,
            conversationId: conv.id,
            text: `Here’s your order #${order.number} (${formatMoney(order.total, order.currency)}). Pay securely here: ${payment.checkout_url}`,
          });
        }
      }
      res.status(201).json({
        order: await orders.orderDetail(order),
        payment: payment ? pay.serializePayment(payment) : null,
      });
    },
  );

  r.get(
    '/orders/:orderId',
    requirePermission('workspace.read'),
    validate({ params: OP }),
    async (req, res) => {
      res.json({
        order: await orders.orderDetail(
          await orders.getOrder(req.ctx.repo, req.valid.params.orderId),
        ),
      });
    },
  );

  // D-197: give a buyer their downloads back (after they used them all up).
  r.post(
    '/orders/:orderId/downloads/reset',
    requirePermission('inbox.reply'),
    validate({ params: OP }),
    async (req, res) => {
      const o = await orders.getOrder(req.ctx.repo, req.valid.params.orderId);
      await req.ctx.repo.table('order_items').where({ order_id: o.id }).update({ downloads: 0 });
      res.json({ order: await orders.orderDetail(o) });
    },
  );

  r.post(
    '/orders/:orderId/status',
    requirePermission('inbox.reply'),
    validate({
      params: OP,
      body: z.object({
        status: z.enum(Object.keys(orders.STATUS_LABEL)),
        note: z.string().trim().max(300).nullish(),
        notifyCustomer: z.boolean().default(true),
      }),
    }),
    async (req, res) => {
      const o = await orders.getOrder(req.ctx.repo, req.valid.params.orderId);
      const b = req.valid.body;
      const fresh = await orders.setOrderStatus(req.ctx.workspace, o, b.status, {
        userId: req.ctx.user.id,
        note: b.note,
        notifyCustomer: b.notifyCustomer,
      });
      res.json({ order: await orders.orderDetail(fresh) });
    },
  );

  r.post(
    '/orders/:orderId/payment-link',
    requirePermission('inbox.reply'),
    validate({
      params: OP,
      body: z.object({ method: z.enum(['checkout', 'transfer']).nullish() }).prefault({}),
    }),
    async (req, res) => {
      const o = await orders.getOrder(req.ctx.repo, req.valid.params.orderId);
      const payment = await orders.orderPayment(req.ctx.workspace, o, {
        method: req.valid.body.method ?? null,
      });
      res.json({ payment: pay.serializePayment(payment) });
    },
  );

  r.get(
    '/orders/:orderId/receipt.pdf',
    requirePermission('workspace.read'),
    validate({ params: OP }),
    async (req, res) => {
      const o = await orders.getOrder(req.ctx.repo, req.valid.params.orderId);
      const pdf = await orders.receiptPdf(req.ctx.workspace, o);
      res
        .set('content-type', 'application/pdf')
        .set('content-disposition', `inline; filename="order-${o.number}.pdf"`)
        .send(pdf);
    },
  );

  // ---------------- utility products (D-110) ----------------
  const LP = z.object({ ws: ULID, orderId: ULID, lineId: z.coerce.number().int().positive() });
  async function orderLine(req) {
    const o = await orders.getOrder(req.ctx.repo, req.valid.params.orderId);
    const item = await req.ctx.repo
      .table('order_items')
      .where({ order_id: o.id, id: req.valid.params.lineId })
      .whereNotNull('fulfil_status')
      .first();
    if (!item) throw notFound('Order line');
    return { o, item };
  }
  r.post(
    '/orders/:orderId/lines/:lineId/deliver',
    requirePermission('inbox.reply'),
    validate({
      params: LP,
      body: z.object({
        token: z.string().trim().max(200).nullish(),
        units: z.string().trim().max(40).nullish(),
        note: z.string().trim().max(500).nullish(),
      }),
    }),
    async (req, res) => {
      const { o, item } = await orderLine(req);
      if (o.payment_status !== 'paid')
        throw new AppError('NOT_PAID', 'Wait for the payment before sending this.', 409);
      await utilityFulfil.deliverItem(req.ctx.workspace, o, item, {
        ...req.valid.body,
        by: 'team',
        userId: req.ctx.user.id,
      });
      res.json({
        order: await orders.orderDetail(await orders.getOrder(req.ctx.repo, o.public_id)),
      });
    },
  );
  r.post(
    '/orders/:orderId/lines/:lineId/retry',
    requirePermission('inbox.reply'),
    validate({ params: LP }),
    async (req, res) => {
      const { o, item } = await orderLine(req);
      await utilityFulfil.retryItem(req.ctx.workspace, o, item);
      res.json({
        order: await orders.orderDetail(await orders.getOrder(req.ctx.repo, o.public_id)),
      });
    },
  );
  // The receipt image for a delivered line: view it, or send it to the customer again (D-160).
  r.get(
    '/orders/:orderId/lines/:lineId/receipt.jpg',
    requirePermission('workspace.read'),
    validate({ params: LP }),
    async (req, res) => {
      const { o, item } = await orderLine(req);
      if (item.fulfil_status !== 'delivered') throw notFound('Receipt');
      const { receiptImage } = await import('./utility-receipt.js');
      const delivery =
        typeof item.delivery === 'string' ? JSON.parse(item.delivery) : (item.delivery ?? {});
      const jpg = await receiptImage({ ws: req.ctx.workspace, order: o, item, delivery });
      res
        .set('content-type', 'image/jpeg')
        .set('content-disposition', `inline; filename="receipt-${o.number}.jpg"`)
        .send(jpg);
    },
  );
  r.post(
    '/orders/:orderId/lines/:lineId/receipt',
    requirePermission('inbox.reply'),
    validate({ params: LP }),
    async (req, res) => {
      const { o, item } = await orderLine(req);
      await utilityFulfil.resendReceipt(req.ctx.workspace, o, item);
      res.json({
        order: await orders.orderDetail(await orders.getOrder(req.ctx.repo, o.public_id)),
      });
    },
  );
  r.get('/commerce/utility', requirePermission('workspace.read'), async (req, res) => {
    res.json({
      provider: await utilityFulfil.providerStatus(req.ctx.workspace.id),
      services: Object.fromEntries(
        Object.entries(UTILITY_SERVICES).map(([k, v]) => [
          k,
          {
            label: v.label,
            account: v.account,
            presets: v.presets,
            providers: v.providers.map(([id, name]) => ({ id, name })),
          },
        ]),
      ),
    });
  });
  r.put(
    '/commerce/utility/provider',
    requirePermission('settings.manage'),
    rateLimit({ name: 'utility-connect', limit: 10, windowSec: 600 }),
    validate({ body: utilityFulfil.providerCredentials }),
    async (req, res) => {
      const provider = await utilityFulfil.connectProvider(req.ctx.workspace, req.valid.body);
      await audit(req, 'integration.connected', { meta: { provider: 'vtpass' } });
      res.json({ provider });
    },
  );
  r.delete('/commerce/utility/provider', requirePermission('settings.manage'), async (req, res) => {
    const provider = await utilityFulfil.disconnectProvider(req.ctx.workspace);
    await audit(req, 'integration.disconnected', { meta: { provider: 'vtpass' } });
    res.json({ provider });
  });
  r.get(
    '/commerce/utility/plans',
    requirePermission('workspace.read'),
    validate({ query: z.object({ serviceId: z.string().trim().min(2).max(60) }) }),
    async (req, res) => {
      res.json({
        plans: await utilityFulfil.providerPlans(req.ctx.workspace, req.valid.query.serviceId),
      });
    },
  );

  // Ready-made products from the connected provider (D-111).
  r.get(
    '/commerce/utility/suggestions',
    requirePermission('commerce.manage'),
    rateLimit({ name: 'utility-suggest', limit: 20, windowSec: 600 }),
    async (req, res) => {
      res.json(await utilityCatalog.suggestUtilityProducts(req.ctx.repo, req.ctx.workspace));
    },
  );
  r.post(
    '/commerce/utility/import',
    requirePermission('commerce.manage'),
    validate({
      body: z.object({
        items: z
          .array(
            z.object({
              key: z.string().max(60),
              name: z.string().trim().min(1).max(200),
              description: z.string().max(5000).nullish(),
              utility: z.record(z.string(), z.any()),
              variants: z
                .array(
                  z.object({
                    name: z.string().trim().min(1).max(160),
                    price: z.number().int().min(0).max(1e13),
                    sku: z.string().max(64).nullish(),
                  }),
                )
                .max(100)
                .default([]),
              status: z.enum(['active', 'draft']).default('active'),
            }),
          )
          .min(1)
          .max(60),
      }),
    }),
    async (req, res) => {
      const out = await utilityCatalog.importUtilityProducts(
        req.ctx.repo,
        req.ctx.workspace,
        req.valid.body.items,
      );
      await audit(req, 'commerce.utility_import', { meta: { created: out.created.length } });
      res.status(201).json(out);
    },
  );

  // ---------------- bank transfers (D-114) ----------------
  const TP = z.object({ ws: ULID, transferId: ULID });
  r.get('/payments/transfer', requirePermission('workspace.read'), async (req, res) => {
    res.json(await transferView(req.ctx.workspace));
  });
  r.put(
    '/payments/transfer',
    requirePermission('billing.manage'),
    validate({ body: transfers.bankTransferSchema }),
    async (req, res) => {
      await transfers.saveTransferSettings(req.ctx.workspace, req.valid.body);
      await audit(req, 'payments.transfer.update', {
        meta: { enabled: req.valid.body.enabled, automatic: req.valid.body.automatic },
      });
      const ws = await db('workspaces').where({ id: req.ctx.workspace.id }).first();
      res.json(await transferView(ws));
    },
  );
  r.get(
    '/transfers',
    requirePermission('workspace.read'),
    validate({
      query: z.object({
        status: z
          .enum(['open', 'awaiting', 'confirmed', 'rejected', 'expired', 'all'])
          .default('open'),
      }),
    }),
    async (req, res) => {
      res.json({
        transfers: await transfers.listTransfers({
          workspaceId: req.ctx.workspace.id,
          kind: 'payment',
          status: req.valid.query.status,
        }),
        counts: await transfers.transferCounts(req.ctx.workspace.id),
      });
    },
  );
  r.get(
    '/transfers/:transferId',
    requirePermission('workspace.read'),
    validate({ params: TP }),
    async (req, res) => {
      const t = await transfers.transferById(req.valid.params.transferId, {
        workspace_id: req.ctx.workspace.id,
        kind: 'payment',
      });
      res.json({ transfer: await transfers.serializeTransfer(t) });
    },
  );
  r.post(
    '/transfers/:transferId/confirm',
    requirePermission('inbox.reply'),
    validate({ params: TP }),
    async (req, res) => {
      const t = await transfers.transferById(req.valid.params.transferId, {
        workspace_id: req.ctx.workspace.id,
        kind: 'payment',
      });
      const fresh = await transfers.confirmTransfer(t, { userId: req.ctx.user.id, via: 'owner' });
      await audit(req, 'payments.transfer.confirm', {
        meta: { transfer: t.public_id, amount: Number(t.amount), currency: t.currency },
      });
      res.json({ transfer: await transfers.serializeTransfer(fresh) });
    },
  );
  r.post(
    '/transfers/:transferId/reject',
    requirePermission('inbox.reply'),
    validate({ params: TP, body: transfers.rejectSchema }),
    async (req, res) => {
      const t = await transfers.transferById(req.valid.params.transferId, {
        workspace_id: req.ctx.workspace.id,
        kind: 'payment',
      });
      const fresh = await transfers.rejectTransfer(t, {
        reason: req.valid.body.reason,
        userId: req.ctx.user.id,
        via: 'owner',
      });
      await audit(req, 'payments.transfer.reject', { meta: { transfer: t.public_id } });
      res.json({ transfer: await transfers.serializeTransfer(fresh) });
    },
  );

  // ---------------- payment alerts (D-087) ----------------
  r.get('/payments/alerts', requirePermission('workspace.read'), async (req, res) => {
    res.json(await alerts.alertsView(req.ctx.workspace, req.ctx.user));
  });
  // Each team member: "ring me when a customer pays" (D-088).
  r.put(
    '/payments/alerts/me',
    requirePermission('inbox.reply'),
    validate({ body: z.object({ calls: z.boolean() }) }),
    async (req, res) => {
      await alerts.setMyPaymentCalls(req.ctx.workspace, req.ctx.user, req.valid.body.calls);
      res.json(await alerts.alertsView(req.ctx.workspace, req.ctx.user));
    },
  );
  // Pop-ups for payments that came in while the dashboard was closed (D-175).
  r.get('/payments/missed', requirePermission('inbox.reply'), async (req, res) => {
    res.json({ payments: await alerts.missedPayments(req.ctx.workspace, req.ctx.user) });
  });
  r.post(
    '/payments/:paymentId/dismiss',
    requirePermission('inbox.reply'),
    validate({ params: z.object({ ws: ULID, paymentId: ULID }) }),
    async (req, res) => {
      const r2 = await alerts.dismissPayment(
        req.ctx.workspace,
        req.valid.params.paymentId,
        req.ctx.user,
      );
      if (!r2) throw notFound('Payment');
      res.json(r2);
    },
  );
  // "Attend to customer" in the dashboard: stops the alarms and the call chain for everyone.
  r.post(
    '/payments/:paymentId/attend',
    requirePermission('inbox.reply'),
    validate({ params: z.object({ ws: ULID, paymentId: ULID }) }),
    async (req, res) => {
      const r2 = await alerts.attendPayment(
        req.ctx.workspace,
        req.valid.params.paymentId,
        req.ctx.user,
      );
      if (!r2) throw notFound('Payment');
      res.json(r2);
    },
  );
  r.put(
    '/payments/alerts',
    requirePermission('billing.manage'),
    validate({ body: alerts.paymentAlertsSchema }),
    async (req, res) => {
      await alerts.savePaymentAlertSettings(req.ctx.workspace, req.valid.body);
      await audit(req, 'payments.alerts.update', { meta: req.valid.body });
      const ws = await db('workspaces').where({ id: req.ctx.workspace.id }).first();
      res.json(await alerts.alertsView(ws, req.ctx.user));
    },
  );
  r.post(
    '/payments/alerts/test',
    requirePermission('billing.manage'),
    rateLimit({
      name: 'pay-alert-test',
      limit: 5,
      windowSec: 600,
      key: (req) => req.ctx.workspace.id,
    }),
    async (req, res) => {
      const ws = await db('workspaces').where({ id: req.ctx.workspace.id }).first();
      res.json(await alerts.testPaymentAlert(ws));
    },
  );

  // ---------------- payment gateways ----------------
  r.get('/payments/accounts', requirePermission('workspace.read'), async (req, res) => {
    const rows = await req.ctx.repo.table('payment_accounts').orderBy('id');
    const { getSetting } = await import('../platform/settings.service.js');
    res.json({
      accounts: rows.map(pay.serializeAccount),
      providers: (await getSetting('payments')).providers,
      demo: pay.demoPaymentsAllowed(),
    });
  });
  r.put(
    '/payments/accounts/:provider',
    requirePermission('billing.manage'),
    rateLimit({
      name: 'pay-connect',
      limit: 10,
      windowSec: 600,
      key: (req) => req.ctx.workspace.id,
    }),
    validate({ params: PROV }),
    async (req, res) => {
      const parsed = pay.credentialSchemas[req.valid.params.provider].safeParse(req.body ?? {});
      if (!parsed.success)
        throw new AppError('VALIDATION_FAILED', 'Please check the highlighted fields', 422, {
          details: {
            fields: Object.fromEntries(
              parsed.error.issues.map((i) => [i.path.join('.'), i.message]),
            ),
          },
        });
      const account = await pay.connectAccount(
        req.ctx.workspace,
        req.valid.params.provider,
        parsed.data,
      );
      await audit(req, 'payments.connect', {
        targetType: 'payment_account',
        targetId: account.public_id,
        meta: { provider: account.provider, testMode: Boolean(account.test_mode) },
      });
      res.json({ account: pay.serializeAccount(account) });
    },
  );
  r.post(
    '/payments/accounts/:provider/default',
    requirePermission('billing.manage'),
    validate({ params: PROV }),
    async (req, res) => {
      const a = await req.ctx.repo
        .table('payment_accounts')
        .where({ provider: req.valid.params.provider })
        .first();
      if (!a) throw notFound('Payment account');
      await req.ctx.repo.table('payment_accounts').update({ is_default: false });
      await req.ctx.repo.table('payment_accounts').where({ id: a.id }).update({ is_default: true });
      res.json({ ok: true });
    },
  );
  r.delete(
    '/payments/accounts/:provider',
    requirePermission('billing.manage'),
    validate({ params: PROV }),
    async (req, res) => {
      const a = await req.ctx.repo
        .table('payment_accounts')
        .where({ provider: req.valid.params.provider })
        .first();
      if (!a) throw notFound('Payment account');
      await pay.disconnectAccount(a);
      await audit(req, 'payments.disconnect', {
        targetType: 'payment_account',
        targetId: a.public_id,
        meta: { provider: a.provider },
      });
      res.status(204).end();
    },
  );
}
