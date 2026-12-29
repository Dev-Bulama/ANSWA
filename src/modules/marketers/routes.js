/**
 * Marketers (D-213): `/api/marketer` for the signed-in marketer, `registerAdminMarketerRoutes` for staff.
 */
import { Router } from 'express';
import { z } from 'zod';
import { requireAuth, requirePlatform } from '../../middleware/auth.js';
import { validate } from '../../middleware/validate.js';
import { audit } from '../../lib/audit.js';
import { AppError } from '../../lib/errors.js';
import { db } from '../../db/knex.js';
import { getSetting, setSetting } from '../platform/settings.service.js';
import * as svc from './service.js';

const ULID = z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/);

export const marketerRouter = Router();
marketerRouter.use(requireAuth());

marketerRouter.get('/', async (req, res) => {
  res.json(await svc.dashboard(req.ctx.user.id));
});

marketerRouter.post(
  '/join',
  validate({ body: z.object({ phone: z.string().trim().max(32).optional() }).prefault({}) }),
  async (req, res) => {
    const cfg = await svc.settings();
    if (!cfg.enabled)
      throw new AppError('MARKETERS_CLOSED', 'The marketer programme isn’t open right now.', 403);
    await svc.becomeMarketer(req.ctx.user.id, { phone: req.valid.body.phone });
    res.status(201).json(await svc.dashboard(req.ctx.user.id));
  },
);

marketerRouter.post(
  '/payouts',
  validate({
    body: z.object({
      bankName: z.string().trim().min(2).max(120),
      accountNumber: z
        .string()
        .trim()
        .regex(/^[0-9]{10}$|^[0-9A-Za-z -]{6,34}$/, 'Enter a valid account number'),
      accountName: z.string().trim().min(2).max(120),
    }),
  }),
  async (req, res) => {
    const p = await svc.requestPayout(req.ctx.user.id, req.valid.body);
    res.status(201).json({ payout: svc.serializePayout(p) });
  },
);

const MINOR = z.coerce.number().int().min(0).max(1_000_000_000);
const SETTINGS = z.object({
  enabled: z.boolean().optional(),
  currency: z.enum(['NGN', 'USD']).optional(),
  defaultAmount: MINOR.optional(),
  perPlan: z.record(z.string().regex(/^[a-z0-9_-]{1,32}$/), MINOR).optional(),
  minWithdrawal: MINOR.optional(),
});

export function registerAdminMarketerRoutes(r) {
  r.get(
    '/marketers',
    requirePlatform('admin.billing.read'),
    validate({ query: z.object({ q: z.string().trim().max(120).optional() }) }),
    async (req, res) => {
      const plans = await db('plans').orderBy('sort').select('code', 'name');
      res.json({
        ...(await svc.adminList(req.valid.query)),
        settings: await getSetting('marketers'),
        plans: plans.filter((p) => p.code !== 'free'),
      });
    },
  );
  r.put(
    '/marketers/settings',
    requirePlatform('admin.billing.write'),
    validate({ body: SETTINGS }),
    async (req, res) => {
      const next = await setSetting('marketers', req.valid.body, req.ctx.user.id);
      await audit(req, 'admin.marketers.settings', {
        targetType: 'setting',
        targetId: 'marketers',
      });
      res.json({ settings: next });
    },
  );
  r.get(
    '/marketers/payouts',
    requirePlatform('admin.billing.read'),
    validate({ query: z.object({ status: z.enum(svc.PAYOUT_STATUSES).optional() }) }),
    async (req, res) => {
      res.json(await svc.adminPayouts(req.valid.query));
    },
  );
  r.post(
    '/marketers/payouts/:id',
    requirePlatform('admin.billing.write'),
    validate({
      params: z.object({ id: ULID }),
      body: z.object({
        status: z.enum(svc.PAYOUT_STATUSES),
        note: z.string().trim().max(300).nullish(),
      }),
    }),
    async (req, res) => {
      const p = await svc.setPayoutStatus(
        req.valid.params.id,
        req.valid.body.status,
        req.ctx.user.id,
        req.valid.body.note ?? null,
      );
      await audit(req, `admin.marketers.payout.${req.valid.body.status}`, {
        targetType: 'marketer_payout',
        targetId: p.public_id,
      });
      res.json({ payout: svc.serializePayout(p, { withDetails: true }) });
    },
  );
  r.get(
    '/marketers/:id',
    requirePlatform('admin.billing.read'),
    validate({ params: z.object({ id: ULID }) }),
    async (req, res) => {
      res.json(await svc.adminDetail(req.valid.params.id));
    },
  );
  r.patch(
    '/marketers/:id',
    requirePlatform('admin.billing.write'),
    validate({
      params: z.object({ id: ULID }),
      body: z.object({
        status: z.enum(['active', 'suspended']).optional(),
        note: z.string().trim().max(300).nullable().optional(),
      }),
    }),
    async (req, res) => {
      await svc.setMarketerStatus(req.valid.params.id, req.valid.body);
      await audit(req, 'admin.marketers.update', {
        targetType: 'marketer',
        targetId: req.valid.params.id,
      });
      res.json(await svc.adminDetail(req.valid.params.id));
    },
  );
}
