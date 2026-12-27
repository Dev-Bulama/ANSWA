/**
 * Public side of the orders box (D-208).
 *  - API `/api/orders-box/:key/*`: called cross-origin by `public/orders-box.js` on the business's
 *    own website. No cookies or CSRF: the browser unlocks with the access code and then sends the
 *    signed viewer token as X-Box-Token. CORS follows the box's website list (empty = any site).
 *  - Page `/ob/:key`: the same box on a page of ours, for businesses that can't add a script.
 */
import express from 'express';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { AppError } from '../../lib/errors.js';
import { validate } from '../../middleware/validate.js';
import { rateLimit } from '../../middleware/rateLimit.js';
import { hostAllowed } from '../widget/config.js';
import { getSetting } from '../platform/settings.service.js';
import {
  KEY_RE,
  boxCustomers,
  boxOrders,
  boxOrdersCsv,
  boxSummary,
  loadBox,
  seenOn,
  unlock,
  viewerOk,
} from './orders-box.js';

export const ordersBoxApiRouter = express.Router();
ordersBoxApiRouter.use(express.json({ limit: '10kb' }));

const appHost = () => new URL(env.APP_URL).host;
const json = (v) => (typeof v === 'string' ? JSON.parse(v) : (v ?? []));

function originHost(req) {
  const origin = req.get('origin');
  if (!origin || origin === 'null') return null;
  try {
    return new URL(origin).host.toLowerCase();
  } catch {
    return null;
  }
}

ordersBoxApiRouter.use('/:key', async (req, res, next) => {
  try {
    res.set('Cache-Control', 'no-store');
    res.set('Cross-Origin-Resource-Policy', 'cross-origin');
    const host = originHost(req);
    if (host) {
      res.set('Access-Control-Allow-Origin', req.get('origin'));
      res.set('Vary', 'Origin');
      res.set('Access-Control-Allow-Headers', 'content-type, x-box-token');
      res.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.set('Access-Control-Max-Age', '600');
    }
    if (req.method === 'OPTIONS') return res.status(204).end();
    const { box, workspace } = await loadBox(req.params.key);
    const domains = json(box.domains);
    const bare = host?.replace(/:\d+$/, '');
    const own = !host || host === appHost();
    const allowed = own || hostAllowed(bare, domains);
    if (!own && req.method === 'GET' && req.path === '/info') await seenOn(box, bare, allowed);
    if (!allowed)
      throw new AppError(
        'DOMAIN_NOT_ALLOWED',
        'The orders box isn’t allowed on this website.',
        403,
      );
    req.box = { box, workspace };
    next();
  } catch (err) {
    next(err);
  }
});

const byKey = (name, limit, windowSec, persist = false) =>
  rateLimit({
    name,
    limit,
    windowSec,
    persist,
    key: (req) => `${req.ip}:${req.params.key}`,
    message: 'Too many tries. Please wait a few minutes and try again.',
  });

const viewer = (req, res, next) => {
  if (!viewerOk(req.box.box, req.get('x-box-token')))
    return next(new AppError('BOX_LOCKED', 'Enter your access code to open the orders box.', 401));
  next();
};

ordersBoxApiRouter.get('/:key/info', async (req, res) => {
  res.json({ business: req.box.workspace.name });
});

ordersBoxApiRouter.post(
  '/:key/unlock',
  byKey('orders_box_unlock', 10, 15 * 60, true),
  validate({ body: z.object({ code: z.string().max(64) }) }),
  async (req, res) => {
    const token = await unlock(req.box.box, req.valid.body.code);
    if (!token) throw new AppError('WRONG_CODE', 'That access code isn’t right.', 401);
    res.json({ token });
  },
);

const reads = byKey('orders_box_read', 120, 60);
const page = z.coerce.number().int().min(1).max(400).default(1);
const OrdersQuery = z.object({
  q: z.string().trim().max(80).default(''),
  status: z.enum(['', 'paid', 'unpaid', 'completed', 'cancelled']).default(''),
  page,
});
const CustomersQuery = z.object({
  q: z.string().trim().max(80).default(''),
  buyers: z
    .enum(['0', '1'])
    .default('0')
    .transform((v) => v === '1'),
  page,
});

ordersBoxApiRouter.get('/:key/summary', reads, viewer, async (req, res) => {
  res.json(await boxSummary(req.box.workspace.id));
});

ordersBoxApiRouter.get(
  '/:key/orders',
  reads,
  viewer,
  validate({ query: OrdersQuery }),
  async (req, res) => {
    res.json(await boxOrders(req.box.workspace.id, req.valid.query));
  },
);

ordersBoxApiRouter.get(
  '/:key/customers',
  reads,
  viewer,
  validate({ query: CustomersQuery }),
  async (req, res) => {
    res.json(await boxCustomers(req.box.workspace.id, req.valid.query));
  },
);

ordersBoxApiRouter.get(
  '/:key/orders.csv',
  byKey('orders_box_csv', 10, 60),
  viewer,
  validate({ query: OrdersQuery }),
  async (req, res) => {
    const csv = await boxOrdersCsv(req.box.workspace.id, req.valid.query);
    res.type('text/csv').attachment('orders.csv').send(`\uFEFF${csv}`);
  },
);

/** `/ob/:key`: the box on a page of ours (bookmark it; no script needed). */
export function registerOrdersBoxPage(router) {
  router.get('/ob/:key', async (req, res, next) => {
    try {
      if (!KEY_RE.test(req.params.key)) return next();
      const { workspace } = await loadBox(req.params.key).catch(() => ({}));
      if (!workspace) return next();
      const branding = await getSetting('branding');
      res.set('Cache-Control', 'no-store');
      res.render('pages/orders-box', {
        title: `Orders · ${workspace.name}`,
        business: workspace.name,
        brand: branding.name || new URL(env.APP_URL).hostname,
        boxKey: req.params.key,
      });
    } catch (err) {
      next(err);
    }
  });
}
