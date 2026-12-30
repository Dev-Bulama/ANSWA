import { Router } from 'express';
import { z } from 'zod';
import { validate } from '../../middleware/validate.js';
import { requireAuth, notWhileImpersonating } from '../../middleware/auth.js';
import { resolveWorkspace, requirePermission } from '../../middleware/tenant.js';
import { rateLimit } from '../../middleware/rateLimit.js';
import { audit } from '../../lib/audit.js';
import { AppError } from '../../lib/errors.js';
import { rawPhoto, storeAvatar } from '../../lib/avatar.js';
import { db } from '../../db/knex.js';
import { COUNTRIES, INDUSTRIES, INDUSTRY_LABELS } from '../../config/countries.js';
import * as ws from './service.js';
import * as notifications from '../notifications/service.js';
import { overview } from './overview.js';
import { registerBotRoutes } from '../bots/routes.js';
import { registerAiRoutes } from '../ai/routes.js';
import { registerWidgetRoutes } from '../widget/admin.routes.js';
import { registerOnboardingRoutes } from '../onboarding/routes.js';
import { registerInboxRoutes } from '../inbox/routes.js';
import { registerCrmRoutes } from '../crm/routes.js';
import { registerIntegrationRoutes } from '../integrations/routes.js';
import { registerMessagingRoutes } from '../messaging/routes.js';
import { registerCommerceRoutes } from '../commerce/routes.js';
import { registerBookingRoutes } from '../bookings/routes.js';
import { registerReceptionistRoutes } from '../receptionist/routes.js';
import { registerCampaignRoutes } from '../campaigns/routes.js';
import { registerReviewRoutes } from '../reviews/routes.js';
import { registerContentRoutes } from '../content/routes.js';
import { registerBillingRoutes } from '../billing/routes.js';
import { registerAgencyRoutes } from '../agency/routes.js';
import { registerToolkitRoutes } from '../toolkit/routes.js';
import { registerEmailRoutes } from '../email/routes.js';
import { registerGrowthRoutes } from '../growth/routes.js';
import { registerSocialRoutes } from '../social/routes.js';
import { registerActionRoutes } from '../ai/actions.routes.js';
import { registerFormRoutes } from '../forms/routes.js';
import { registerDomainRoutes } from '../domains/routes.js';
import { registerAnalyticsRoutes } from '../analytics/routes.js';
import { registerInvoicingRoutes } from '../invoicing/routes.js';
import { registerAutomationRoutes } from '../automations/routes.js';
import { registerAdsRoutes } from '../ads/routes.js';
import { registerSiteRoutes } from '../sites/routes.js';
import { retentionOf, retentionSchema, saveRetention } from '../privacy/retention.js';
import { streamExport } from '../privacy/export.js';

const ULID = z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/);
const role = z.enum(['admin', 'agent', 'viewer']);
const country = z.string().length(2).toUpperCase();

const createSchema = z.object({
  name: z.string().trim().min(2, 'Enter a business name').max(120),
  industry: z.enum(INDUSTRIES).optional(),
  country: country.default('NG'),
});
const updateSchema = z.object({
  name: z.string().trim().min(2).max(120).optional(),
  industry: z.enum(INDUSTRIES).nullable().optional(),
  country: country.optional(),
  currency: z.enum(['NGN', 'USD']).optional(),
  timezone: z
    .string()
    .max(64)
    .refine((tz) => {
      try {
        Intl.DateTimeFormat('en', { timeZone: tz });
        return true;
      } catch {
        return false;
      }
    }, 'Unknown timezone')
    .optional(),
  locale: z.string().max(16).optional(),
  websiteUrl: z.union([z.url({ protocol: /^https?$/ }), z.literal('')]).optional(),
});

/** /api/workspaces: list and create (not tenant-scoped). */
export const workspacesRouter = Router();
workspacesRouter.use(requireAuth());

workspacesRouter.get('/', async (req, res) => {
  const rows = await ws.listForUser(req.ctx.user.id);
  res.json({ workspaces: rows.map((w) => ws.publicWorkspace(w, w.role)) });
});

workspacesRouter.post(
  '/',
  rateLimit({
    name: 'ws-create',
    limit: 10,
    windowSec: 3600,
    key: (req) => String(req.ctx.user.id),
  }),
  validate({ body: createSchema }),
  async (req, res) => {
    const w = await ws.createWorkspace({ userId: req.ctx.user.id, ...req.valid.body });
    await audit(req, 'workspace.created', {
      workspaceId: w.id,
      targetType: 'workspace',
      targetId: w.public_id,
    });
    res.status(201).json({ workspace: ws.publicWorkspace(await ws.getDetail(w.id), 'owner') });
  },
);

workspacesRouter.get('/meta', (req, res) => {
  res.json({
    countries: Object.entries(COUNTRIES)
      .map(([code, c]) => ({
        code,
        name: c.name,
        currency: c.currency,
        timezone: c.timezone,
      }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    industries: INDUSTRIES,
    industryLabels: INDUSTRY_LABELS,
  });
});

/**
 * /api/w/:ws/* : every tenant-scoped route. Listed in TENANT_ROUTES below so the
 * isolation test suite can prove each one refuses other tenants.
 */
export const tenantRouter = Router({ mergeParams: true });
tenantRouter.use(requireAuth(), resolveWorkspace());

tenantRouter.get('/', async (req, res) => {
  const detail = await ws.getDetail(req.ctx.workspace.id);
  const limits =
    typeof detail.plan_limits === 'string' ? JSON.parse(detail.plan_limits) : detail.plan_limits;
  res.json({ workspace: { ...ws.publicWorkspace(detail, req.ctx.role), limits } });
});

tenantRouter.patch(
  '/',
  requirePermission('workspace.update'),
  validate({ body: updateSchema }),
  async (req, res) => {
    const detail = await ws.updateWorkspace(req.ctx.workspace.id, req.valid.body);
    await audit(req, 'workspace.updated', { meta: { fields: Object.keys(req.valid.body) } });
    res.json({ workspace: ws.publicWorkspace(detail, req.ctx.role) });
  },
);

tenantRouter.delete(
  '/',
  requirePermission('workspace.delete'),
  notWhileImpersonating(),
  validate({ body: z.object({ confirm: z.string() }) }),
  async (req, res) => {
    if (req.valid.body.confirm !== req.ctx.workspace.name) {
      throw new AppError('CONFIRM_MISMATCH', 'Type the workspace name exactly to confirm', 422, {
        details: { fields: { confirm: 'Does not match the workspace name' } },
      });
    }
    await ws.softDeleteWorkspace(req.ctx.workspace.id);
    await audit(req, 'workspace.deleted');
    res.json({ ok: true });
  },
);

tenantRouter.get('/overview', async (req, res) => {
  res.json(await overview(req.ctx));
});

tenantRouter.get('/members', requirePermission('members.read'), async (req, res) => {
  res.json({ members: await ws.listMembers(req.ctx.repo), currentRole: req.ctx.role });
});

tenantRouter.patch(
  '/members/:userId',
  requirePermission('members.manage'),
  validate({
    params: z.object({ ws: ULID, userId: ULID }),
    body: z.object({ role: z.enum(['owner', 'admin', 'agent', 'viewer']) }),
  }),
  async (req, res) => {
    await ws.changeRole({ ...req.ctx }, req.valid.params.userId, req.valid.body.role);
    await audit(req, 'member.role_changed', {
      targetType: 'user',
      targetId: req.valid.params.userId,
      meta: { role: req.valid.body.role },
    });
    res.json({ ok: true });
  },
);

/**
 * Owners and admins can set a teammate's photo (shown to customers in the chat widget when that
 * person replies). Admins can't change an owner's or another admin's photo.
 */
async function photoTarget(req) {
  const target = await ws.memberByUserPublicId(req.ctx.repo, req.valid.params.userId);
  const self = target.user_id === req.ctx.user.id;
  if (!self && req.ctx.role !== 'owner' && ['owner', 'admin'].includes(target.role))
    throw new AppError('FORBIDDEN', 'Only the owner can change an owner’s or admin’s photo', 403);
  return target;
}

tenantRouter.post(
  '/members/:userId/avatar',
  requirePermission('members.manage'),
  validate({ params: z.object({ ws: ULID, userId: ULID }) }),
  rawPhoto,
  async (req, res) => {
    const target = await photoTarget(req);
    const url = await storeAvatar(req.body, {
      userId: target.user_id,
      workspaceId: req.ctx.workspace.id,
    });
    await db('users').where({ id: target.user_id }).update({ avatar_url: url });
    await audit(req, 'member.avatar_changed', {
      targetType: 'user',
      targetId: req.valid.params.userId,
    });
    res.json({ avatarUrl: url });
  },
);

tenantRouter.delete(
  '/members/:userId/avatar',
  requirePermission('members.manage'),
  validate({ params: z.object({ ws: ULID, userId: ULID }) }),
  async (req, res) => {
    const target = await photoTarget(req);
    await db('users').where({ id: target.user_id }).update({ avatar_url: null });
    res.json({ avatarUrl: null });
  },
);

tenantRouter.delete(
  '/members/:userId',
  validate({ params: z.object({ ws: ULID, userId: ULID }) }),
  async (req, res) => {
    const self = req.valid.params.userId === req.ctx.user.public_id;
    if (!self && !['owner', 'admin'].includes(req.ctx.role))
      throw new AppError('FORBIDDEN', 'You do not have permission to do that', 403);
    await ws.removeMember(req.ctx, req.valid.params.userId);
    await audit(req, self ? 'member.left' : 'member.removed', {
      targetType: 'user',
      targetId: req.valid.params.userId,
    });
    res.json({ ok: true });
  },
);

tenantRouter.get('/invitations', requirePermission('members.manage'), async (req, res) => {
  res.json({ invitations: await ws.listInvitations(req.ctx.repo) });
});

tenantRouter.post(
  '/invitations',
  requirePermission('members.manage'),
  rateLimit({
    name: 'invite',
    limit: 30,
    windowSec: 3600,
    key: (req) => String(req.ctx.workspace.id),
  }),
  validate({
    body: z.object({
      email: z.string().trim().toLowerCase().pipe(z.email('Enter a valid email address')),
      role,
    }),
  }),
  async (req, res) => {
    const { id } = await ws.invite(req.ctx, req.valid.body);
    await audit(req, 'member.invited', {
      targetType: 'invitation',
      targetId: id,
      meta: { email: req.valid.body.email, role: req.valid.body.role },
    });
    res.status(201).json({ id });
  },
);

tenantRouter.delete(
  '/invitations/:id',
  requirePermission('members.manage'),
  validate({ params: z.object({ ws: ULID, id: ULID }) }),
  async (req, res) => {
    await ws.revokeInvitation(req.ctx.repo, req.valid.params.id);
    await audit(req, 'member.invitation_revoked', {
      targetType: 'invitation',
      targetId: req.valid.params.id,
    });
    res.json({ ok: true });
  },
);

tenantRouter.get('/notifications', async (req, res) => {
  res.json(
    await notifications.list(req.ctx.repo, req.ctx.user.id, {
      unreadOnly: req.query.unread === '1',
    }),
  );
});

tenantRouter.post(
  '/notifications/read',
  validate({ body: z.object({ id: ULID.optional() }) }),
  async (req, res) => {
    await notifications.markRead(req.ctx.repo, req.ctx.user.id, req.valid.body.id);
    res.json({ ok: true });
  },
);

registerBotRoutes(tenantRouter);
registerAiRoutes(tenantRouter);
registerWidgetRoutes(tenantRouter);
registerOnboardingRoutes(tenantRouter);
registerInboxRoutes(tenantRouter);
registerCrmRoutes(tenantRouter);
registerIntegrationRoutes(tenantRouter);
registerMessagingRoutes(tenantRouter);
registerCommerceRoutes(tenantRouter);
registerBookingRoutes(tenantRouter);
registerReceptionistRoutes(tenantRouter);
registerCampaignRoutes(tenantRouter);
registerReviewRoutes(tenantRouter);
registerContentRoutes(tenantRouter);
registerBillingRoutes(tenantRouter);

// Whole-workspace export (D-076): owners only, rate-limited.
tenantRouter.get(
  '/export',
  requirePermission('workspace.delete'),
  rateLimit({
    name: 'workspace-export',
    limit: 5,
    windowSec: 3600,
    key: (req) => String(req.ctx.workspace.id),
  }),
  async (req, res) => {
    await audit(req, 'workspace.export');
    res
      .set('content-type', 'application/json; charset=utf-8')
      .set('content-disposition', `attachment; filename="${req.ctx.workspace.slug}-export.json"`)
      .set('cache-control', 'no-store');
    await streamExport(req.ctx.workspace, res);
  },
);

// Data retention (D-076)
tenantRouter.get('/privacy', requirePermission('settings.manage'), async (req, res) => {
  res.json({ retentionDays: retentionOf(req.ctx.workspace) });
});
tenantRouter.put(
  '/privacy',
  requirePermission('settings.manage'),
  validate({ body: retentionSchema }),
  async (req, res) => {
    const days = await saveRetention(req.ctx.workspace, req.valid.body.retentionDays);
    await audit(req, 'workspace.retention.update', { meta: { retentionDays: days } });
    res.json({ retentionDays: days });
  },
);
registerAgencyRoutes(tenantRouter);
registerToolkitRoutes(tenantRouter);
registerEmailRoutes(tenantRouter);
registerGrowthRoutes(tenantRouter);
registerSocialRoutes(tenantRouter);
registerActionRoutes(tenantRouter);
registerFormRoutes(tenantRouter);
registerDomainRoutes(tenantRouter);
registerAnalyticsRoutes(tenantRouter);
registerInvoicingRoutes(tenantRouter);
registerAutomationRoutes(tenantRouter);
registerSiteRoutes(tenantRouter);
registerAdsRoutes(tenantRouter);

/** Manifest used by tests/tenant-isolation: [method, path] for every route above. */
export const TENANT_ROUTES = tenantRouter.stack
  .filter((l) => l.route)
  .flatMap((l) => Object.keys(l.route.methods).map((m) => [m.toUpperCase(), l.route.path]));
