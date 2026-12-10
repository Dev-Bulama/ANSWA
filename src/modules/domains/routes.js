/**
 * Domains & Hosting API (D-116). Tenant routes on the workspace router (`/api/w/:ws/domains*`) and
 * admin routes (`/api/admin/domains*`). Buying needs `billing.manage` (it raises a platform invoice).
 */
import { z } from 'zod';
import { requirePermission } from '../../middleware/tenant.js';
import { requirePlatform } from '../../middleware/auth.js';
import { validate } from '../../middleware/validate.js';
import { rateLimit } from '../../middleware/rateLimit.js';
import { audit } from '../../lib/audit.js';
import { AppError } from '../../lib/errors.js';
import { serializeInvoice } from '../billing/service.js';
import * as svc from './service.js';

const ULID = z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/);
const WS = z.object({ ws: ULID });
const SP = z.object({ ws: ULID, domainServiceId: ULID });
const NS = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9-]+)+$/, 'Use a name like ns1.example.com');

export function registerDomainRoutes(r) {
  r.get('/domains', validate({ params: WS }), async (req, res) => {
    const ws = req.ctx.workspace;
    res.json({ offer: await svc.offer(ws), services: await svc.listServices(ws) });
  });

  r.get(
    '/domains/search',
    rateLimit({ name: 'domain-search', limit: 30, windowSec: 60 }),
    validate({ params: WS, query: z.object({ q: z.string().trim().min(1).max(253) }) }),
    async (req, res) => {
      res.json(await svc.search(req.ctx.workspace, req.valid.query.q));
    },
  );

  r.put(
    '/domains/contact',
    requirePermission('billing.manage'),
    validate({ params: WS, body: svc.contactSchema }),
    async (req, res) => {
      res.json({ contact: await svc.saveContact(req.ctx.workspace, req.valid.body) });
    },
  );

  r.post(
    '/domains/checkout',
    requirePermission('billing.manage'),
    rateLimit({ name: 'domain-checkout', limit: 10, windowSec: 600 }),
    validate({ params: WS, body: svc.checkoutSchema }),
    async (req, res) => {
      const out = await svc.checkout(req.ctx.workspace, req.valid.body);
      await audit(req, 'domains.checkout', {
        meta: {
          domain: req.valid.body.domain ?? null,
          hosting: req.valid.body.hosting?.plan ?? null,
        },
      });
      res.status(201).json({ ...out, invoice: serializeInvoice(out.invoice) });
    },
  );

  r.post(
    '/domains/:domainServiceId/pay',
    requirePermission('billing.manage'),
    validate({
      params: SP,
      body: z.object({ payWith: z.enum(['card', 'transfer']).default('card') }).prefault({}),
    }),
    async (req, res) => {
      const ws = req.ctx.workspace;
      const s = await svc.serviceFor(ws, req.valid.params.domainServiceId);
      if (s.status === 'pending_payment') {
        const { db } = await import('../../db/knex.js');
        const invoice = await db('invoices').where({ id: s.invoice_id }).first();
        if (!invoice || invoice.status !== 'open')
          throw new AppError('INVOICE_CLOSED', 'This order can’t be paid any more.', 409);
        return res.json(await svc.pay(ws, invoice, req.valid.body.payWith));
      }
      res.json(await svc.renewNow(ws, s, req.valid.body.payWith));
    },
  );

  r.post(
    '/domains/:domainServiceId/cancel',
    requirePermission('billing.manage'),
    validate({ params: SP }),
    async (req, res) => {
      const s = await svc.serviceFor(req.ctx.workspace, req.valid.params.domainServiceId);
      await svc.cancelOrder(req.ctx.workspace, s);
      res.json({ ok: true });
    },
  );

  r.patch(
    '/domains/:domainServiceId',
    requirePermission('billing.manage'),
    validate({ params: SP, body: z.object({ autoRenew: z.boolean() }) }),
    async (req, res) => {
      const s = await svc.serviceFor(req.ctx.workspace, req.valid.params.domainServiceId);
      await svc.setAutoRenew(s, req.valid.body.autoRenew);
      res.json({ ok: true });
    },
  );

  r.put(
    '/domains/:domainServiceId/nameservers',
    requirePermission('settings.manage'),
    validate({ params: SP, body: z.object({ nameservers: z.array(NS).min(2).max(4) }) }),
    async (req, res) => {
      const s = await svc.serviceFor(req.ctx.workspace, req.valid.params.domainServiceId);
      await svc.setNameservers(s, req.valid.body.nameservers);
      await audit(req, 'domains.nameservers', { meta: { domain: s.domain } });
      res.json({ ok: true });
    },
  );

  r.post(
    '/domains/:domainServiceId/records',
    requirePermission('settings.manage'),
    rateLimit({ name: 'domain-records', limit: 30, windowSec: 600 }),
    validate({ params: SP, body: svc.recordSchema }),
    async (req, res) => {
      const s = await svc.serviceFor(req.ctx.workspace, req.valid.params.domainServiceId);
      res.json({ records: await svc.addRecord(s, req.valid.body) });
    },
  );

  r.post(
    '/domains/:domainServiceId/connect-email',
    requirePermission('settings.manage'),
    validate({ params: SP }),
    async (req, res) => {
      const s = await svc.serviceFor(req.ctx.workspace, req.valid.params.domainServiceId);
      res.json(await svc.connectEmail(req.ctx.workspace, s));
    },
  );
}

export function registerAdminDomainRoutes(r) {
  r.get(
    '/domains',
    requirePlatform('admin.settings.read'),
    validate({ query: z.object({ status: z.string().max(20).optional() }) }),
    async (req, res) => {
      res.json({
        setup: await svc.setupStatus(),
        ...(await svc.adminList({ status: req.valid.query.status ?? null })),
      });
    },
  );
  r.post(
    '/domains/orders/:id/retry',
    requirePlatform('admin.settings.write'),
    validate({ params: z.object({ id: ULID }) }),
    async (req, res) => {
      const s = await svc.adminRetry(req.valid.params.id);
      await audit(req, 'admin.domains.retry', { meta: { order: req.valid.params.id } });
      res.json({ service: s });
    },
  );
  r.post(
    '/domains/test',
    requirePlatform('admin.settings.write'),
    rateLimit({ name: 'domains-test', limit: 10, windowSec: 600 }),
    validate({
      body: z.object({ domain: z.string().trim().toLowerCase().max(253).optional() }).prefault({}),
    }),
    async (req, res) => {
      const cfg = await svc.domainsConfig();
      const driver = await svc.registrar(cfg);
      try {
        const { raw: _raw, ...info } = await driver.test();
        const check = req.valid.body.domain ? await driver.check([req.valid.body.domain]) : null;
        const low = Number(cfg.resellerclub?.lowBalance ?? 0);
        const lowBalance = info.balance != null && low > 0 && Number(info.balance) < low;
        res.json({ ok: true, provider: driver.name, ...info, lowBalance, check });
      } catch (err) {
        throw new AppError('REGISTRAR_FAILED', `The registrar said: ${err.message}`, 502);
      }
    },
  );
  r.post('/domains/retry-waiting', requirePlatform('admin.settings.write'), async (req, res) => {
    res.json(await svc.retryWaiting());
  });
}
