/** Dashboard API for agencies: clients, white-label branding, custom domain, SMTP, analytics. */
import { z } from 'zod';
import { db } from '../../db/knex.js';
import { formatMoney } from '../../lib/money.js';
import { requirePermission } from '../../middleware/tenant.js';
import { validate } from '../../middleware/validate.js';
import { audit } from '../../lib/audit.js';
import { billingCurrency } from '../billing/service.js';
import * as svc from './service.js';

const ULID = z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/);
const WS = z.object({ ws: ULID });
const CP = z.object({ ws: ULID, clientId: ULID });
const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Use a hex colour like #4f46e5');
const money = z.number().int().min(0).max(1e12);

export function registerAgencyRoutes(r) {
  r.get('/agency', requirePermission('settings.manage'), async (req, res) => {
    const ws = req.ctx.workspace;
    const agency = await svc.agencyFor(ws);
    const currency = billingCurrency(ws);
    const list = await svc.clients(agency, currency);
    const sum = (k) => list.reduce((s, c) => s + (c[k] ?? 0), 0);
    const plans = await db('plans').where({ is_agency: false, is_public: true }).orderBy('sort');
    res.json({
      agency: svc.serializeAgency(agency),
      clients: list,
      totals: {
        clients: list.length,
        wholesale: formatMoney(sum('wholesale'), currency),
        clientRevenue: formatMoney(sum('clientPrice'), currency),
        margin: formatMoney(sum('clientPrice') - sum('wholesale'), currency),
        conversations30d: list.reduce((s, c) => s + c.usage.conversations30d, 0),
      },
      plans: await Promise.all(
        plans.map(async (p) => ({
          code: p.code,
          name: p.name,
          wholesale: await svc.wholesalePrice(p, currency),
          wholesaleLabel: formatMoney(await svc.wholesalePrice(p, currency), currency),
        })),
      ),
      currency,
    });
  });

  r.post(
    '/agency/clients',
    requirePermission('billing.manage'),
    validate({
      params: WS,
      body: z.object({
        name: z.string().trim().min(2).max(120),
        industry: z.string().trim().max(64).nullish(),
        country: z
          .string()
          .regex(/^[A-Z]{2}$/)
          .default('NG'),
        planCode: z.string().trim().min(1).max(32),
        clientPrice: money.default(0),
        templateClientId: ULID.nullish(),
      }),
    }),
    async (req, res) => {
      const agency = await svc.agencyFor(req.ctx.workspace);
      const w = await svc.createClient(req.ctx.workspace, agency, req.ctx.user, req.valid.body);
      await audit(req, 'agency.client.create', { targetType: 'workspace', targetId: w.public_id });
      res.status(201).json({ client: { id: w.public_id, name: w.name } });
    },
  );
  r.patch(
    '/agency/clients/:clientId',
    requirePermission('billing.manage'),
    validate({
      params: CP,
      body: z
        .object({
          name: z.string().trim().min(2).max(120),
          planCode: z.string().trim().min(1).max(32),
          clientPrice: money,
          status: z.enum(['active', 'suspended']),
        })
        .partial(),
    }),
    async (req, res) => {
      const agency = await svc.agencyFor(req.ctx.workspace);
      const client = await svc.clientBy(agency, req.valid.params.clientId);
      const w = await svc.updateClient(agency, client, req.valid.body);
      await audit(req, 'agency.client.update', {
        targetType: 'workspace',
        targetId: w.public_id,
        meta: req.valid.body,
      });
      res.json({ client: { id: w.public_id, name: w.name, status: w.status } });
    },
  );
  r.post(
    '/agency/clients/:clientId/clone',
    requirePermission('billing.manage'),
    validate({ params: CP, body: z.object({ fromClientId: ULID }) }),
    async (req, res) => {
      const agency = await svc.agencyFor(req.ctx.workspace);
      const to = await svc.clientBy(agency, req.valid.params.clientId);
      const n = await svc.cloneSetup(agency, req.valid.body.fromClientId, to, req.ctx.user);
      res.json({ copiedAssistants: n });
    },
  );

  r.put(
    '/agency/branding',
    requirePermission('billing.manage'),
    validate({
      params: WS,
      body: z
        .object({
          name: z.string().trim().min(2).max(120),
          logoUrl: z.union([z.url({ protocol: /^https$/ }).max(500), z.literal('')]),
          primaryColor: hex,
          supportEmail: z.union([z.email().max(191), z.literal('')]),
          hidePlatformBranding: z.boolean(),
        })
        .partial(),
    }),
    async (req, res) => {
      const agency = await svc.agencyFor(req.ctx.workspace);
      res.json({ agency: svc.serializeAgency(await svc.saveBranding(agency, req.valid.body)) });
    },
  );
  r.put(
    '/agency/domain',
    requirePermission('billing.manage'),
    validate({ params: WS, body: z.object({ domain: z.string().trim().max(191).nullish() }) }),
    async (req, res) => {
      const agency = await svc.agencyFor(req.ctx.workspace);
      res.json({ agency: svc.serializeAgency(await svc.setDomain(agency, req.valid.body.domain)) });
    },
  );
  r.post('/agency/domain/verify', requirePermission('billing.manage'), async (req, res) => {
    const agency = await svc.agencyFor(req.ctx.workspace);
    const result = await svc.verifyDomain(agency);
    const fresh = await db('agencies').where({ id: agency.id }).first();
    res.json({ ...result, agency: svc.serializeAgency(fresh) });
  });
  r.put(
    '/agency/smtp',
    requirePermission('billing.manage'),
    validate({
      params: WS,
      body: z.object({
        smtp: z
          .object({
            host: z
              .string()
              .trim()
              .min(3)
              .max(191)
              .regex(/^[a-z0-9.-]+$/i, 'Use a hostname like smtp.example.com'),
            port: z.number().int().min(1).max(65535),
            secure: z.boolean(),
            user: z.string().trim().max(191),
            password: z.string().max(500).optional(),
            fromEmail: z.email().max(191),
            fromName: z.string().trim().max(120).optional(),
          })
          .nullable(),
      }),
    }),
    async (req, res) => {
      const agency = await svc.agencyFor(req.ctx.workspace);
      await svc.saveSmtp(agency, req.valid.body.smtp);
      res.json({
        agency: svc.serializeAgency(await db('agencies').where({ id: agency.id }).first()),
      });
    },
  );
  r.post('/agency/smtp/test', requirePermission('billing.manage'), async (req, res) => {
    const agency = await svc.agencyFor(req.ctx.workspace);
    const s = await svc.agencySender(agency);
    if (!s)
      return res
        .status(409)
        .json({ error: { code: 'NO_SMTP', message: 'Save your SMTP details first.' } });
    try {
      await s.driver.verify();
      res.json({ ok: true });
    } catch (err) {
      res
        .status(422)
        .json({ error: { code: 'SMTP_FAILED', message: `Couldn’t connect: ${err.message}` } });
    }
  });
}
