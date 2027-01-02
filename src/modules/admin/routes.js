/**
 * /api/admin: platform staff only (requirePlatform). Every write is audit-logged.
 */
import { registerAdminMarketerRoutes } from '../marketers/routes.js';
import { Router } from 'express';
import express from 'express';
import fs from 'node:fs/promises';
import { z } from 'zod';
import { db, capabilities } from '../../db/knex.js';
import { requireAuth, requirePlatform } from '../../middleware/auth.js';
import { validate } from '../../middleware/validate.js';
import { audit } from '../../lib/audit.js';
import { AppError, notFound, forbidden } from '../../lib/errors.js';
import { SETTING_DEFAULTS, SECRET_KEYS } from '../../config/defaults.js';
import {
  getSetting,
  setSetting,
  setSecret,
  secretStatuses,
  invalidateSettings,
} from '../platform/settings.service.js';
import { invalidateDemoStatus, demoStatus } from '../../lib/demo.js';
import { retryJob } from '../../jobs/queue.js';
import { registeredJobs } from '../../jobs/registry.js';
import { realtimeHealth } from '../../realtime/io.js';
import { deliver, renderTemplate } from '../mail/mailer.js';
import { resolveEmailSender, EMAIL_DRIVERS } from '../../adapters/email/index.js';
import { registerAdminBillingRoutes, syncAdminPlanChange, mrr } from '../billing/admin.routes.js';
import { registerAdminEmailRoutes } from '../email/admin.routes.js';
import { registerAdminGrowthRoutes } from '../growth/admin.routes.js';
import { resolveStorage } from '../../adapters/storage/index.js';
import { storeUpload, IMAGE_TYPES } from '../system/files.service.js';
import { publicUser } from '../auth/service.js';
import * as signupGuard from '../auth/signup-guard.js';
import * as inactive from '../auth/inactive.js';
import { switchSession } from '../auth/session.js';
import { DEFAULT_TEMPLATES } from '../mail/templates.js';
import { env } from '../../config/env.js';
import { randomToken } from '../../lib/crypto.js';
import { adminUsage, workspaceUsage } from '../ai/usage.service.js';
import { buildDriver } from '../ai/drivers.js';
import { brandName, getSecret } from '../platform/settings.service.js';
import { checkDailyCap } from '../ai/metering.js';
import { DOMAIN_RE, resetSiteChatCache } from '../marketing/site-chat.js';
import { keyTrialFor } from '../ai/keyTrial.js';
import * as helpService from '../help/service.js';
import { registerAdminDomainRoutes } from '../domains/routes.js';
import { registerAdminAiPhoneRoutes } from '../receptionist/ai-phone.admin.js';
import { ARTICLES as HELP_ARTICLES, brandArticle } from '../help/articles.js';

export const adminRouter = Router();
registerAdminBillingRoutes(adminRouter);
registerAdminEmailRoutes(adminRouter);
registerAdminGrowthRoutes(adminRouter);
registerAdminMarketerRoutes(adminRouter);
registerAdminDomainRoutes(adminRouter);
registerAdminAiPhoneRoutes(adminRouter);
adminRouter.use(requireAuth(), requirePlatform('admin.access'));

const ULID = z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/);
const page = z.object({
  q: z.string().trim().max(120).optional().default(''),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  per: z.coerce.number().int().min(5).max(100).default(25),
  status: z.string().max(32).optional(),
});
const json = (v) => (typeof v === 'string' ? JSON.parse(v) : v);

async function paginate(query, { page: p, per }) {
  const countRow = await query.clone().clearSelect().clearOrder().count({ n: '*' }).first();
  const rows = await query.offset((p - 1) * per).limit(per);
  return { rows, total: Number(countRow?.n ?? 0), page: p, per };
}

// ---- dashboard ----------------------------------------------------------------

adminRouter.get('/stats', async (req, res) => {
  const day = 86400_000;
  const since30 = new Date(Date.now() - 30 * day);
  const [users, workspaces, signups, plans, jobs, emails24, errors24, logins24] = await Promise.all(
    [
      db('users').whereNull('deleted_at').count({ n: '*' }).first(),
      db('workspaces').whereNull('deleted_at').select('status').count({ n: '*' }).groupBy('status'),
      db('users')
        .whereNull('deleted_at')
        .where('created_at', '>=', since30)
        .select(db.raw('DATE(created_at) as d'))
        .count({ n: '*' })
        .groupByRaw('DATE(created_at)'),
      db('workspaces as w')
        .join('plans as p', 'p.id', 'w.plan_id')
        .whereNull('w.deleted_at')
        .select('p.name', 'p.code')
        .count({ n: '*' })
        .groupBy('p.name', 'p.code', 'p.sort')
        .orderBy('p.sort'),
      db('jobs').select('status').count({ n: '*' }).groupBy('status'),
      db('email_logs')
        .where('created_at', '>=', new Date(Date.now() - day))
        .select('status')
        .count({ n: '*' })
        .groupBy('status'),
      db('error_logs')
        .where('created_at', '>=', new Date(Date.now() - day))
        .count({ n: '*' })
        .first(),
      db('login_history')
        .where('created_at', '>=', new Date(Date.now() - day))
        .select('success')
        .count({ n: '*' })
        .groupBy('success'),
    ],
  );
  const byDay = Object.fromEntries(
    signups.map((r) => [new Date(r.d).toISOString().slice(0, 10), Number(r.n)]),
  );
  const series = [];
  for (let i = 29; i >= 0; i--) {
    const d = new Date(Date.now() - i * day).toISOString().slice(0, 10);
    series.push({ date: d, signups: byDay[d] ?? 0 });
  }
  const wsByStatus = Object.fromEntries(workspaces.map((r) => [r.status, Number(r.n)]));
  res.json({
    users: Number(users.n),
    workspaces: { total: Object.values(wsByStatus).reduce((a, b) => a + b, 0), ...wsByStatus },
    signups30d: series.reduce((a, b) => a + b.signups, 0),
    signupSeries: series,
    planDistribution: plans.map((p) => ({ code: p.code, name: p.name, count: Number(p.n) })),
    mrr: Object.entries(await mrr()).map(([currency, amount]) => ({ currency, amount })),
    jobs: Object.fromEntries(jobs.map((r) => [r.status, Number(r.n)])),
    emails24h: Object.fromEntries(emails24.map((r) => [r.status, Number(r.n)])),
    errors24h: Number(errors24.n),
    logins24h: Object.fromEntries(
      logins24.map((r) => [r.success ? 'success' : 'failed', Number(r.n)]),
    ),
    demo: await demoStatus(),
  });
});

// ---- users ----------------------------------------------------------------------

adminRouter.get(
  '/users',
  requirePlatform('admin.users.read'),
  validate({ query: page }),
  async (req, res) => {
    const { q, status } = req.valid.query;
    const query = db('users as u')
      .whereNull('u.deleted_at')
      .leftJoin(
        db('workspace_members').select('user_id').count({ c: '*' }).groupBy('user_id').as('m'),
        'm.user_id',
        'u.id',
      )
      .leftJoin('two_factor as tf', 'tf.user_id', 'u.id')
      .select('u.*', db.raw('COALESCE(m.c, 0) as workspace_count'), 'tf.enabled_at as tf_enabled')
      .orderBy('u.created_at', 'desc');
    if (q)
      query.where((w) => w.where('u.email', 'like', `%${q}%`).orWhere('u.name', 'like', `%${q}%`));
    if (status === 'staff') query.whereNotNull('u.platform_role');
    else if (status) query.where('u.status', status);
    const r = await paginate(query, req.valid.query);
    const rules = signupGuard.parseBlocklist((await signupGuard.signupSettings()).blocklist);
    res.json({
      ...r,
      rows: await Promise.all(
        r.rows.map(async (u) => ({
          ...publicUser({ ...u, two_factor_enabled: Boolean(u.tf_enabled) }),
          status: u.status,
          suspensionReason: u.suspension_reason ?? null,
          lastLoginAt: u.last_login_at,
          workspaceCount: Number(u.workspace_count),
          risk: u.platform_role ? [] : await signupGuard.riskOf(u, { rules }),
        })),
      ),
    });
  },
);

adminRouter.get(
  '/users/:id',
  requirePlatform('admin.users.read'),
  validate({ params: z.object({ id: ULID }) }),
  async (req, res) => {
    const u = await db('users').where({ public_id: req.valid.params.id }).first();
    if (!u) throw notFound('User');
    const [memberships, logins, tf] = await Promise.all([
      db('workspace_members as m')
        .join('workspaces as w', 'w.id', 'm.workspace_id')
        .where('m.user_id', u.id)
        .select('w.public_id as id', 'w.name', 'w.status', 'm.role'),
      db('login_history').where({ user_id: u.id }).orderBy('created_at', 'desc').limit(20),
      db('two_factor').where({ user_id: u.id }).whereNotNull('enabled_at').first('id'),
    ]);
    // D-204 warning signs: other sign-ups from the same IP, nothing built, placeholder phone.
    const regIp = logins.findLast?.((l) => l.reason === 'register')?.ip ?? null;
    const sameIp =
      regIp && !/^(127\.|::1$|::ffff:127\.)/.test(regIp)
        ? Number(
            (
              await db('login_history')
                .where({ ip: regIp, reason: 'register', success: true })
                .whereNot('user_id', u.id)
                .countDistinct({ n: 'user_id' })
                .first()
            )?.n ?? 0,
          )
        : 0;
    const wsIds = await db('workspace_members').where({ user_id: u.id }).pluck('workspace_id');
    const hasBot = wsIds.length
      ? await db('bots').whereIn('workspace_id', wsIds).first('id')
      : null;
    const owned = wsIds.length
      ? await db('workspaces').whereIn('id', wsIds).select('settings')
      : [];
    const phones = owned
      .map((w) =>
        typeof w.settings === 'string' ? JSON.parse(w.settings || '{}') : (w.settings ?? {}),
      )
      .map((s2) => s2?.profile?.phone)
      .filter(Boolean);
    const risk = u.platform_role
      ? []
      : await signupGuard.riskOf(u, {
          extra: {
            sameIp,
            noAssistant: !hasBot,
            fakePhone: !phones.length || phones.some((p) => signupGuard.looksFakePhone(p)),
          },
        });
    res.json({
      user: {
        ...publicUser({ ...u, two_factor_enabled: Boolean(tf) }),
        status: u.status,
        suspensionReason: u.suspension_reason ?? null,
        lastLoginAt: u.last_login_at,
        risk,
        signupIp: regIp,
        deletion: u.deleted_at ? null : await inactive.deletionNotice(u),
        setUp: await inactive.isSetUp(u.id),
      },
      memberships,
      logins: logins.map((l) => ({
        at: l.created_at,
        ip: l.ip,
        success: Boolean(l.success),
        reason: l.reason,
        userAgent: l.user_agent,
      })),
    });
  },
);

adminRouter.patch(
  '/users/:id',
  requirePlatform('admin.users.write'),
  validate({
    params: z.object({ id: ULID }),
    body: z.object({
      name: z.string().trim().min(2).max(120).optional(),
      status: z.enum(['active', 'suspended', 'banned']).optional(),
      // Shown to the person at sign-in (D-203).
      reason: z.string().trim().max(500).nullable().optional(),
      platformRole: z.enum(['owner', 'admin', 'support', 'finance']).nullable().optional(),
    }),
  }),
  async (req, res) => {
    const u = await db('users')
      .where({ public_id: req.valid.params.id })
      .whereNull('deleted_at')
      .first();
    if (!u) throw notFound('User');
    const b = req.valid.body;
    if (Number(u.id) === Number(req.ctx.user.id) && (b.status || b.platformRole !== undefined)) {
      throw new AppError('SELF_CHANGE', 'You can’t change your own status or role', 400);
    }
    if (b.platformRole !== undefined && req.ctx.user.platform_role !== 'owner')
      throw forbidden('Only the platform owner can change staff roles');
    const patch = {};
    if (b.name) patch.name = b.name;
    if (b.status) patch.status = b.status;
    if (b.status === 'active') patch.suspension_reason = null;
    else if (b.status || b.reason !== undefined) patch.suspension_reason = b.reason || null;
    if (b.platformRole !== undefined) patch.platform_role = b.platformRole;
    await db('users').where({ id: u.id }).update(patch);
    if (b.status && b.status !== 'active') {
      const sids = await db('user_sessions')
        .where({ user_id: u.id })
        .whereNull('revoked_at')
        .pluck('sid');
      await db('user_sessions').where({ user_id: u.id }).update({ revoked_at: new Date() });
      if (sids.length) await db('sessions').whereIn('sid', sids).delete();
    }
    await audit(req, 'admin.user.updated', { targetType: 'user', targetId: u.public_id, meta: b });
    res.json({ ok: true });
  },
);

// D-204: ban + add their email family, sign-up IP and business phone to the sign-up blocklist.
adminRouter.post(
  '/users/:id/block',
  requirePlatform('admin.users.write'),
  validate({
    params: z.object({ id: ULID }),
    body: z.object({ reason: z.string().trim().max(500).nullable().optional() }),
  }),
  async (req, res) => {
    const u = await db('users')
      .where({ public_id: req.valid.params.id })
      .whereNull('deleted_at')
      .first();
    if (!u) throw notFound('User');
    if (u.platform_role || Number(u.id) === Number(req.ctx.user.id))
      throw new AppError('SELF_CHANGE', 'Staff accounts can’t be blocked here', 400);
    const r = await signupGuard.blockUser(u.id, {
      reason: req.valid.body.reason,
      actorId: req.ctx.user.id,
    });
    await audit(req, 'admin.user.blocked', {
      targetType: 'user',
      targetId: u.public_id,
      meta: { added: r.added.length },
    });
    res.json({ ok: true, added: r.added });
  },
);

// D-224: delete a person completely (their businesses, files and the account itself).
async function eraseTarget(req) {
  const u = await db('users').where({ public_id: req.valid.params.id }).first();
  if (!u) throw notFound('User');
  if (u.platform_role || Number(u.id) === Number(req.ctx.user.id))
    throw new AppError('SELF_CHANGE', 'Staff accounts can’t be deleted here', 400);
  return u;
}

adminRouter.get(
  '/users/:id/erase',
  requirePlatform('admin.users.write'),
  validate({ params: z.object({ id: ULID }) }),
  async (req, res) => {
    const u = await eraseTarget(req);
    const { remove, leave } = await inactive.erasePreview(u.id);
    res.json({
      remove: remove.map(({ id, name }) => ({ id, name })),
      leave,
    });
  },
);

adminRouter.delete(
  '/users/:id',
  requirePlatform('admin.users.write'),
  validate({ params: z.object({ id: ULID }), body: z.object({ confirm: z.string().max(320) }) }),
  async (req, res) => {
    const u = await eraseTarget(req);
    const typed = req.valid.body.confirm.trim().toLowerCase();
    if (typed !== String(u.email).toLowerCase() && typed !== 'delete')
      throw new AppError('CONFIRM', 'Type the person’s email address to confirm', 400);
    const r = await inactive.eraseUser(u.id);
    await audit(req, 'admin.user.erased', {
      targetType: 'user',
      targetId: u.public_id,
      meta: { workspaces: r.workspaces },
    });
    res.json({ ok: true, workspaces: r.workspaces });
  },
);

// Support: the owner can't get the confirmation email (e.g. while moving their mail), staff confirm it.
adminRouter.post(
  '/users/:id/verify-email',
  requirePlatform('admin.users.write'),
  validate({ params: z.object({ id: ULID }) }),
  async (req, res) => {
    const u = await db('users')
      .where({ public_id: req.valid.params.id })
      .whereNull('deleted_at')
      .first();
    if (!u) throw notFound('User');
    if (!u.email_verified_at)
      await db('users').where({ id: u.id }).update({ email_verified_at: new Date() });
    await audit(req, 'admin.user.email_verified', { targetType: 'user', targetId: u.public_id });
    res.json({ ok: true });
  },
);

adminRouter.post(
  '/users/:id/impersonate',
  requirePlatform('admin.impersonate'),
  validate({ params: z.object({ id: ULID }) }),
  async (req, res) => {
    const target = await db('users')
      .where({ public_id: req.valid.params.id, status: 'active' })
      .whereNull('deleted_at')
      .first();
    if (!target) throw notFound('User');
    if (target.platform_role) throw forbidden('Staff accounts can’t be impersonated');
    const admin = req.ctx.user;
    await audit(req, 'admin.impersonation_started', {
      targetType: 'user',
      targetId: target.public_id,
    });
    await switchSession(req, target, {
      impersonatorId: admin.id,
      returnTo: `/app/admin/users/${target.public_id}`,
    });
    res.json({ ok: true });
  },
);

// ---- workspaces ------------------------------------------------------------------

adminRouter.get(
  '/workspaces',
  requirePlatform('admin.workspaces.read'),
  validate({ query: page }),
  async (req, res) => {
    const { q, status } = req.valid.query;
    const query = db('workspaces as w')
      .join('plans as p', 'p.id', 'w.plan_id')
      .leftJoin('agencies as a', 'a.id', 'w.agency_id')
      .leftJoin(
        db('workspace_members')
          .select('workspace_id')
          .count({ c: '*' })
          .groupBy('workspace_id')
          .as('m'),
        'm.workspace_id',
        'w.id',
      )
      .whereNull('w.deleted_at')
      .select(
        'w.*',
        'p.name as plan_name',
        'p.code as plan_code',
        'a.name as agency_name',
        db.raw('COALESCE(m.c,0) as member_count'),
      )
      .orderBy('w.created_at', 'desc');
    if (q)
      query.where((w) => w.where('w.name', 'like', `%${q}%`).orWhere('w.slug', 'like', `%${q}%`));
    if (status) query.where('w.status', status);
    const r = await paginate(query, req.valid.query);
    res.json({
      ...r,
      rows: r.rows.map((w) => ({
        id: w.public_id,
        name: w.name,
        slug: w.slug,
        country: w.country,
        currency: w.currency,
        industry: w.industry,
        status: w.status,
        plan: { code: w.plan_code, name: w.plan_name },
        agency: w.agency_name,
        members: Number(w.member_count),
        trialEndsAt: w.trial_ends_at,
        createdAt: w.created_at,
      })),
    });
  },
);

adminRouter.get(
  '/workspaces/:id',
  requirePlatform('admin.workspaces.read'),
  validate({ params: z.object({ id: ULID }) }),
  async (req, res) => {
    const w = await db('workspaces as w')
      .join('plans as p', 'p.id', 'w.plan_id')
      .leftJoin('agencies as a', 'a.id', 'w.agency_id')
      .where('w.public_id', req.valid.params.id)
      .first('w.*', 'p.code as plan_code', 'p.name as plan_name', 'a.name as agency_name');
    if (!w) throw notFound('Workspace');
    const [members, overrides, recentAudit] = await Promise.all([
      db('workspace_members as m')
        .join('users as u', 'u.id', 'm.user_id')
        .where('m.workspace_id', w.id)
        .select('u.public_id as id', 'u.name', 'u.email', 'm.role'),
      db('feature_overrides').where({ workspace_id: w.id }).select('feature_key as key', 'mode'),
      db('audit_logs as l')
        .leftJoin('users as u', 'u.id', 'l.actor_id')
        .where('l.workspace_id', w.id)
        .orderBy('l.created_at', 'desc')
        .limit(20)
        .select('l.action', 'l.created_at as at', 'u.name as actor'),
    ]);
    res.json({
      workspace: {
        id: w.public_id,
        name: w.name,
        slug: w.slug,
        country: w.country,
        currency: w.currency,
        timezone: w.timezone,
        industry: w.industry,
        status: w.status,
        suspensionReason: w.suspension_reason ?? null,
        websiteUrl: w.website_url,
        plan: { code: w.plan_code, name: w.plan_name },
        agency: w.agency_name,
        trialEndsAt: w.trial_ends_at,
        createdAt: w.created_at,
      },
      members,
      overrides,
      ai: await workspaceUsage(w, 30).then((u) => ({
        spendCapUsd: (json(w.settings) ?? {}).ai?.spendCapUsd ?? null,
        messages: u.platformKey.quota.messages,
        spend: u.platformKey.quota.spend,
        globalAllowed: u.platformKey.allowed,
        reason: u.platformKey.reason,
        monthCostMicros: u.totals.costMicros,
      })),
      keyTrial: await keyTrialFor(w).then((t) => t && { ...t, until: w.platform_keys_until }),
      whatsappPartner: await (async () => {
        const { partnerUsage } = await import('../messaging/gupshup-partner.js');
        const u = await partnerUsage(w.id);
        return { ...u, custom: (json(w.settings) ?? {}).whatsappCap != null };
      })(),
      audit: recentAudit,
    });
  },
);

adminRouter.patch(
  '/workspaces/:id',
  requirePlatform('admin.workspaces.write'),
  validate({
    params: z.object({ id: ULID }),
    body: z.object({
      status: z.enum(['active', 'suspended']).optional(),
      reason: z.string().trim().max(500).nullable().optional(),
      planCode: z.string().max(32).optional(),
      trialEndsAt: z.coerce.date().nullable().optional(),
      // Platform-key trial (D-084): an exact end date (null = back to the platform default), or days to add
      // to the current end (negative to shorten; 0 with endNow ends it today).
      platformKeysUntil: z.coerce.date().nullable().optional(),
      platformKeysAddDays: z.int().min(-365).max(365).optional(),
      platformKeysEndNow: z.literal(true).optional(),
      // WhatsApp messages per month through the platform's Gupshup partner account (null = platform default).
      whatsappCap: z.int().min(0).max(10_000_000).nullable().optional(),
      overrides: z
        .record(z.string().max(64), z.enum(['force_on', 'force_off', 'inherit']))
        .optional(),
    }),
  }),
  async (req, res) => {
    const w = await db('workspaces')
      .where({ public_id: req.valid.params.id })
      .whereNull('deleted_at')
      .first();
    if (!w) throw notFound('Workspace');
    const b = req.valid.body;
    const patch = {};
    if (b.status) patch.status = b.status;
    if (b.status === 'active') patch.suspension_reason = null;
    else if (b.status || b.reason !== undefined) patch.suspension_reason = b.reason || null;
    if (b.trialEndsAt !== undefined) patch.trial_ends_at = b.trialEndsAt;
    if (b.platformKeysUntil !== undefined) patch.platform_keys_until = b.platformKeysUntil;
    if (b.platformKeysEndNow) patch.platform_keys_until = new Date();
    if (b.platformKeysAddDays !== undefined) {
      const t = await keyTrialFor(w);
      if (!t)
        throw new AppError(
          'NO_KEY_TRIAL',
          'The platform-key trial is off, or this business pays for a plan.',
          422,
        );
      const from = t.ended ? Date.now() : t.endsAt.getTime();
      patch.platform_keys_until = new Date(from + b.platformKeysAddDays * 86_400_000);
    }
    if (b.planCode) {
      const plan = await db('plans').where({ code: b.planCode }).first('id');
      if (!plan) throw new AppError('NO_PLAN', 'Unknown plan', 422);
      patch.plan_id = plan.id;
    }
    if (b.aiSpendCapUsd !== undefined) {
      const settings = json(w.settings) ?? {};
      settings.ai = { ...(settings.ai ?? {}), spendCapUsd: b.aiSpendCapUsd };
      if (b.aiSpendCapUsd === null) delete settings.ai.spendCapUsd;
      patch.settings = JSON.stringify(settings);
    }
    if (b.whatsappCap !== undefined) {
      const settings = patch.settings ? JSON.parse(patch.settings) : (json(w.settings) ?? {});
      if (b.whatsappCap === null) delete settings.whatsappCap;
      else settings.whatsappCap = b.whatsappCap;
      patch.settings = JSON.stringify(settings);
    }
    if (Object.keys(patch).length) await db('workspaces').where({ id: w.id }).update(patch);
    if (patch.plan_id) await syncAdminPlanChange(w.id);
    if (patch.trial_ends_at !== undefined)
      await db('subscriptions')
        .where({ workspace_id: w.id, status: 'trialing' })
        .update({ trial_end: patch.trial_ends_at, current_period_end: patch.trial_ends_at });
    for (const [key, mode] of Object.entries(b.overrides ?? {})) {
      if (mode === 'inherit')
        await db('feature_overrides').where({ workspace_id: w.id, feature_key: key }).delete();
      else
        await db('feature_overrides')
          .insert({ workspace_id: w.id, feature_key: key, mode })
          .onConflict(['workspace_id', 'feature_key'])
          .merge(['mode', 'updated_at']);
    }
    await audit(req, 'admin.workspace.updated', {
      workspaceId: w.id,
      targetType: 'workspace',
      targetId: w.public_id,
      meta: b,
    });
    res.json({ ok: true });
  },
);

adminRouter.get('/plans', requirePlatform('admin.workspaces.read'), async (req, res) => {
  const plans = await db('plans as p')
    .leftJoin(
      db('workspaces')
        .whereNull('deleted_at')
        .select('plan_id')
        .count({ c: '*' })
        .groupBy('plan_id')
        .as('w'),
      'w.plan_id',
      'p.id',
    )
    .orderBy('p.sort')
    .select('p.*', db.raw('COALESCE(w.c,0) as workspace_count'));
  res.json({
    plans: plans.map((p) => ({
      code: p.code,
      name: p.name,
      tagline: p.tagline,
      prices: json(p.prices),
      limits: json(p.limits),
      highlights: json(p.highlights) ?? [],
      trialDays: p.trial_days,
      isPublic: Boolean(p.is_public),
      workspaces: Number(p.workspace_count),
    })),
  });
});

// ---- settings ---------------------------------------------------------------------

const GROUPS = Object.keys(SETTING_DEFAULTS);
const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Use a hex colour like #4f46e5');
const optionalUrl = z.union([
  z.url(),
  z.string().regex(/^\/files\/public\/[\w/.-]+$/),
  z.literal(''),
]);
const httpsBase = z.url({ protocol: /^https$/ }).max(200);
const rate = z.number().min(0).max(5);
const money = z.number().int().min(0).max(1_000_000_000); // minor units
const GROUP_SCHEMAS = {
  messaging: z
    .object({
      providers: z
        .object({
          whatsapp: z
            .object({
              meta: z.boolean(),
              gupshup: z.boolean(),
              gupshup_partner: z.boolean(),
              dialog360: z.boolean(),
              twilio: z.boolean(),
              manual: z.boolean(),
            })
            .partial(),
          sms: z
            .object({ twilio: z.boolean(), termii: z.boolean(), africastalking: z.boolean() })
            .partial(),
          telegram: z.boolean(),
          line: z.boolean(),
          viber: z.boolean(),
          messenger: z.boolean(),
          instagram: z.boolean(),
        })
        .partial(),
      meta: z
        .object({
          appId: z.string().trim().regex(/^\d*$/, 'Digits only').max(32),
          configId: z.string().trim().regex(/^\d*$/, 'Digits only').max(32),
          pagesConfigId: z.string().trim().regex(/^\d*$/, 'Digits only').max(32),
          adsConfigId: z.string().trim().regex(/^\d*$/, 'Digits only').max(32).optional(),
          graphBase: httpsBase,
          graphVersion: z.string().regex(/^v\d{1,3}\.\d$/, 'Like v26.0'),
          sdkVersion: z.string().regex(/^v\d{1,3}\.\d$/, 'Like v26.0'),
          coexistence: z.boolean(),
        })
        .partial(),
      dialog360: z
        .object({
          partnerId: z.string().trim().max(64),
          baseUrl: httpsBase,
          hubBase: httpsBase,
          partnerApiBase: httpsBase,
        })
        .partial(),
      twilio: z
        .object({
          apiBase: httpsBase,
          messagingBase: httpsBase,
          isvAccountSid: z.union([z.string().regex(/^AC[0-9a-f]{32}$/), z.literal('')]),
        })
        .partial(),
      recommended: z
        .object({
          whatsapp: z.enum(['auto', 'meta', 'gupshup', 'gupshup_partner', 'dialog360', 'twilio']),
        })
        .partial(),
      gupshup: z.object({ baseUrl: httpsBase }).partial(),
      gupshupPartner: z
        .object({
          baseUrl: httpsBase,
          email: z.union([z.email().max(191), z.literal('')]),
          partnerId: z.string().trim().max(64),
          walletId: z.string().trim().max(64),
          appPrefix: z
            .string()
            .trim()
            .regex(/^[A-Za-z0-9]*$/, 'Letters and digits only')
            .max(20),
          lang: z
            .string()
            .trim()
            .regex(/^[a-z]{2}(_[A-Z]{2})?$/, 'Like en or pt_BR'),
          monthlyMessageCap: z.number().int().min(0).max(10_000_000),
          testMode: z.boolean(),
        })
        .partial(),
      termii: z.object({ baseUrl: httpsBase, channel: z.enum(['generic', 'dnd']) }).partial(),
      // SMS through the platform's own Termii account (D-127).
      platformSms: z
        .object({
          enabled: z.boolean(),
          senderId: z.union([
            z
              .string()
              .trim()
              .regex(/^(?=.*[A-Za-z])[A-Za-z0-9]{3,11}$/, '3–11 letters or digits'),
            z.literal(''),
          ]),
          channel: z.enum(['generic', 'dnd']),
          monthlyCap: z.number().int().min(0).max(10_000_000),
          allowOwnSender: z.boolean(),
          testMode: z.boolean(),
          credits: z
            .object({
              enabled: z.boolean(),
              packs: z
                .array(
                  z.object({
                    units: z.number().int().min(1).max(10_000_000),
                    prices: z.record(
                      z.string().regex(/^[A-Z]{3}$/),
                      z.number().int().min(0).max(1e12),
                    ),
                  }),
                )
                .max(8),
            })
            .partial(),
        })
        .partial(),
      africastalking: z.object({ baseUrl: httpsBase }).partial(),
      telegram: z.object({ apiBase: httpsBase }).partial(),
      line: z.object({ apiBase: httpsBase, dataBase: httpsBase }).partial(),
      viber: z.object({ apiBase: httpsBase }).partial(),
      feeRates: z
        .object({
          updatedAt: z.string().max(20),
          currencyNote: z.string().max(300),
          countries: z.record(
            z.string().regex(/^[A-Z]{2}$/),
            z.object({
              marketing: rate,
              utility: rate,
              authentication: rate,
              service: rate.default(0),
            }),
          ),
        })
        .partial(),
      keywords: z
        .object({
          stop: z.array(z.string().trim().toUpperCase().min(2).max(20)).max(20),
          start: z.array(z.string().trim().toUpperCase().min(2).max(20)).max(20),
          help: z.array(z.string().trim().toUpperCase().min(2).max(20)).max(20),
          stopReply: z.string().max(320),
          startReply: z.string().max(320),
          helpReply: z.string().max(320),
        })
        .partial(),
    })
    .partial(),
  integrations: z
    .object({
      google: z
        .object({
          tokenUrl: httpsBase,
          sheetsBaseUrl: httpsBase,
          sheetsScope: z.url().max(200),
          clientId: z.string().trim().max(200),
          authUrl: httpsBase,
          calendarBase: httpsBase,
          calendarScope: z.string().trim().max(400),
          calendarEnabled: z.boolean(),
          testers: z.array(z.email().trim().max(200)).max(20),
        })
        .partial(),
      googleBusiness: z
        .object({
          enabled: z.boolean(),
          scope: z.string().trim().max(200),
          accountsBase: httpsBase,
          infoBase: httpsBase,
          v4Base: httpsBase,
          syncEvery: z.number().int().min(30).max(1440),
        })
        .partial(),
      googlePlaces: z
        .object({
          enabled: z.boolean(),
          apiBase: httpsBase,
          syncHours: z.number().int().min(1).max(168),
        })
        .partial(),
      hubspot: z
        .object({
          clientId: z.string().trim().max(100),
          authBase: httpsBase,
          apiBase: httpsBase,
          apiVersion: z.string().regex(/^(v3|\d{4}-\d{2})$/, 'Like 2026-09'),
          syncEvery: z.number().int().min(5).max(1440),
        })
        .partial(),
    })
    .partial(),
  campaigns: z
    .object({
      smsRates: z.partialRecord(z.string().regex(/^([A-Z]{2}|default)$/), z.number().min(0).max(5)),
      maxThrottlePerMinute: z.number().int().min(1).max(10000),
      batchSize: z.number().int().min(1).max(500),
    })
    .partial(),
  billing: z
    .object({
      gatewayOrder: z
        .object({
          NGN: z.array(z.enum(['paystack', 'flutterwave', 'stripe'])).max(3),
          USD: z.array(z.enum(['paystack', 'flutterwave', 'stripe'])).max(3),
        })
        .partial(),
      paystack: z.object({ baseUrl: httpsBase }).partial(),
      flutterwave: z.object({ baseUrl: httpsBase }).partial(),
      stripe: z.object({ baseUrl: httpsBase }).partial(),
      invoicePrefix: z
        .string()
        .trim()
        .regex(/^[A-Z0-9]{2,8}$/, 'Capital letters and numbers, 2–8 long'),
      taxName: z.string().trim().min(1).max(20),
      taxRate: z.number().min(0).max(50),
      sellerTaxId: z.string().trim().max(60),
      retryDays: z.array(z.number().int().min(1).max(30)).min(1).max(6),
      graceDays: z.number().int().min(0).max(60),
      reminderDays: z.array(z.number().int().min(1).max(30)).max(5),
      pauseUnpaid: z.boolean(),
      expiredFreeOption: z.boolean(),
      addons: z.partialRecord(
        z.string().regex(/^[a-z0-9_]{2,40}$/),
        z.object({
          label: z.string().trim().min(2).max(60),
          recurring: z.boolean(),
          limit: z.enum([
            'seats',
            'phone_numbers',
            'ai_messages',
            'voice_minutes',
            'image_credits',
          ]),
          amount: z.number().int().min(1).max(1e6),
          prices: z.object({ NGN: z.number().int().min(0), USD: z.number().int().min(0) }),
        }),
      ),
      overage: z.object({
        voiceMinute: z.object({ NGN: z.number().int().min(0), USD: z.number().int().min(0) }),
        voiceMinuteNg: z
          .object({ NGN: z.number().int().min(0), USD: z.number().int().min(0) })
          .optional(),
      }),
      agencyWholesalePercent: z.number().int().min(1).max(100),
      bankTransfer: z
        .object({
          enabled: z.boolean(),
          accounts: z
            .array(
              z.object({
                bankName: z.string().trim().min(2).max(80),
                accountNumber: z.string().trim().min(4).max(34),
                accountName: z.string().trim().min(2).max(120),
                currency: z.enum(['NGN', 'USD']).optional(),
              }),
            )
            .max(4),
          instructions: z.string().trim().max(600),
          claimGraceDays: z.number().int().min(0).max(14),
        })
        .partial(),
      referral: z
        .object({
          enabled: z.boolean(),
          commissionPercent: z.number().min(0).max(80),
          months: z.number().int().min(1).max(60),
          holdDays: z.number().int().min(0).max(120),
          minPayout: z.object({ NGN: z.number().int().min(0), USD: z.number().int().min(0) }),
        })
        .partial(),
      retention: z
        .object({ enabled: z.boolean(), couponCode: z.string().trim().max(40) })
        .partial(),
    })
    .partial(),
  billingOutreach: z
    .object({
      enabled: z.boolean(),
      sms: z
        .object({
          enabled: z.boolean(),
          provider: z.enum(['termii', 'africastalking', 'twilio']),
          senderId: z.string().trim().max(32),
          username: z.string().trim().max(64),
        })
        .partial(),
      whatsapp: z
        .object({
          enabled: z.boolean(),
          phoneNumberId: z
            .string()
            .trim()
            .regex(/^\d{0,32}$/, 'Digits only'),
          language: z.string().trim().min(2).max(10),
          templates: z.partialRecord(
            z.enum([
              'trial_ending',
              'renewal_reminder',
              'payment_failed',
              'action_required',
              'grace_ending',
              'trial_last_day',
              'downgraded',
              'pay_link',
              'payment_received',
              'usage_warning',
              'usage_exhausted',
              'connection_broken',
              'customer_waiting',
              'fix_link',
            ]),
            z
              .string()
              .trim()
              .regex(/^[a-z0-9_]{1,512}$/, 'Lowercase letters, numbers and _'),
          ),
        })
        .partial(),
      calls: z
        .object({
          enabled: z.boolean(),
          provider: z.enum(['telnyx', 'signals', 'twilio']),
          from: z.union([
            z.literal(''),
            z.string().regex(/^\+\d{8,15}$/, 'Use +countrycode format'),
          ]),
          appId: z.string().trim().max(80),
          maxPerIssue: z.number().int().min(0).max(5),
          paymentCalls: z.boolean(),
          paymentRetryMinutes: z.number().int().min(1).max(30),
          paymentMaxCalls: z.number().int().min(1).max(10),
          quietStart: z.number().int().min(0).max(23),
          quietEnd: z.number().int().min(0).max(23),
        })
        .partial(),
      ownerAlerts: z
        .object({
          enabled: z.boolean(),
          usage: z.boolean(),
          connections: z.boolean(),
          waiting: z.boolean(),
          warnAt: z.number().int().min(50).max(99),
          callAfterMinutes: z.number().int().min(15).max(1440),
          waitingMinutes: z.number().int().min(2).max(120),
          maxCallsPerDay: z.number().int().min(0).max(10),
          voicebipLowBalance: z.number().min(0).max(1_000_000),
        })
        .partial(),
      costs: z
        .object({
          sms: z.object({ NGN: z.number().int().min(0), USD: z.number().int().min(0) }),
          whatsapp: z.object({ NGN: z.number().int().min(0), USD: z.number().int().min(0) }),
          callMinute: z.object({ NGN: z.number().int().min(0), USD: z.number().int().min(0) }),
        })
        .partial(),
    })
    .partial(),
  toolkit: z
    .object({
      userAgent: z.string().trim().min(5).max(200),
      maxSites: z.number().int().min(1).max(500),
      crawl: z
        .object({
          maxPages: z.number().int().min(1).max(200),
          linkChecks: z.number().int().min(0).max(500),
          delayMs: z.number().int().min(0).max(5000),
        })
        .partial(),
      manualGapMinutes: z
        .object({
          seo: z.number().int().min(0).max(1440),
          security: z.number().int().min(0).max(1440),
        })
        .partial(),
      psi: z
        .object({
          enabled: z.boolean(),
          apiBase: httpsBase,
          strategy: z.enum(['mobile', 'desktop']),
        })
        .partial(),
      safeBrowsing: z.object({ enabled: z.boolean(), apiBase: httpsBase }).partial(),
      rdapBase: httpsBase,
      latestWordPress: z.union([z.string().regex(/^\d+\.\d+(\.\d+)?$/), z.literal('')]),
      dkimSelectors: z
        .array(
          z
            .string()
            .trim()
            .regex(/^[a-z0-9._-]{1,63}$/i),
        )
        .max(30),
      retrySeconds: z.number().int().min(10).max(600),
      expiryWarnDays: z.array(z.number().int().min(1).max(120)).min(1).max(6),
      visibility: z
        .object({
          enabled: z.boolean(),
          questions: z.number().int().min(1).max(5),
          monthlyChecks: z.number().int().min(0).max(100),
          maxTokens: z.number().int().min(100).max(1000),
        })
        .partial(),
    })
    .partial(),
  analytics: z
    .object({
      earnings: z
        .object({
          enabled: z.boolean(),
          minutesPerReply: z.number().min(0).max(30),
          minutesPerCall: z.number().min(0).max(60),
        })
        .partial(),
    })
    .partial(),
  content: z
    .object({
      imageModel: z.string().trim().min(1).max(80),
      imageQuality: z.enum(['low', 'medium', 'high', 'xhigh', 'max', 'auto']),
      imageUsdEach: z.number().min(0).max(5),
      creditsPerImage: z.number().int().min(1).max(20),
      allowGlobalImages: z.boolean(),
      enhancePrompts: z.boolean(),
      designedText: z.boolean(),
      designQuality: z.enum(['low', 'medium', 'high', 'xhigh', 'max', 'auto']),
      imageUsdHigh: z.number().min(0).max(5),
      blockedTerms: z.array(z.string().trim().min(2).max(60)).max(200),
    })
    .partial(),
  voice: z
    .object({
      defaultProvider: z.enum(['telnyx', 'signals', 'voicebip', 'twilio']),
      // 'default' clears a country's rule (settings are merged, not replaced).
      countryProviders: z.partialRecord(
        z.string().regex(/^[A-Z]{2}$/),
        z.enum(['telnyx', 'signals', 'voicebip', 'twilio', 'default']),
      ),
      telnyx: z
        .object({
          apiBase: httpsBase,
          accountId: z.union([z.string().uuid('The account ID is a UUID'), z.literal('')]),
          publicKey: z.union([
            z
              .string()
              .trim()
              .regex(/^[A-Za-z0-9+/]{43}=$/, 'Paste the base64 public key from the Telnyx portal'),
            z.literal(''),
          ]),
        })
        .partial(),
      signals: z
        .object({
          apiBase: httpsBase,
          apiVersion: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
          accountSid: z.union([
            z.string().regex(/^AC[0-9a-f]{32}$/, 'Starts with AC followed by 32 characters'),
            z.literal(''),
          ]),
          projectId: z.union([z.string().regex(/^prj_[0-9a-f-]{36}$/), z.literal('')]),
        })
        .partial(),
      whatsappCalling: z
        .object({
          enabled: z.boolean(),
          metaAppId: z.union([
            z.string().regex(/^\d{6,20}$/, 'A Meta app ID (digits)'),
            z.literal(''),
          ]),
        })
        .partial(),
      costGuards: z
        .object({
          maxCallMinutes: z.number().int().min(0).max(120),
          callsPerCallerPerHour: z.number().int().min(0).max(100),
          replyMaxTokens: z.number().int().min(60).max(1000),
          voiceModel: z
            .object({ openai: z.string().trim().max(80), anthropic: z.string().trim().max(80) })
            .partial(),
        })
        .partial(),
      voicebip: z
        .object({
          apiBase: httpsBase,
          numberType: z.enum(['geo_did', 'mobile_virtual']),
          language: z.string().trim().min(2).max(16),
          ttsVoice: z.string().trim().max(80),
          aiModel: z.string().trim().max(120),
          allowOwnAccount: z.boolean(),
        })
        .partial(),
      twilio: z
        .object({
          accountSid: z.union([z.string().regex(/^AC[0-9a-f]{32}$/i), z.literal('')]),
          apiBase: httpsBase,
        })
        .partial(),
      elevenlabs: z
        .object({
          enabled: z.boolean(),
          apiBase: httpsBase,
          sipHost: z
            .string()
            .trim()
            .regex(/^[a-z0-9.-]+$/i)
            .max(120),
          llm: z.string().trim().min(1).max(80),
          ttsModel: z.string().trim().min(1).max(80),
          voiceId: z.string().trim().max(80),
          language: z.string().trim().min(2).max(16),
          usdPerMinute: z.number().min(0).max(10),
          allowOwnKey: z.boolean(),
          toolTimeout: z.number().int().min(2).max(30),
        })
        .partial(),
      aiPhone: z
        .object({
          enabled: z.boolean(),
          currency: z.string().regex(/^[A-Z]{3}$/),
          usdRate: z.partialRecord(
            z.string().regex(/^[A-Z]{3}$/),
            z.number().positive().max(100000),
          ),
          marginPercent: z.number().min(0).max(500),
          topUps: z.partialRecord(
            z.string().regex(/^[A-Z]{3}$/),
            z.array(z.number().int().positive()).min(1).max(8),
          ),
          minStart: z.partialRecord(z.string().regex(/^[A-Z]{3}$/), z.number().int().min(0)),
          lowBalance: z.partialRecord(z.string().regex(/^[A-Z]{3}$/), z.number().int().min(0)),
          testCall: z.boolean(),
        })
        .partial(),
      gatewayUrl: z.union([
        z.string().regex(/^wss?:\/\/[^\s]+$/, 'A ws:// or wss:// URL'),
        z.literal(''),
      ]),
      realtime: z
        .object({
          enabled: z.boolean(),
          url: z.string().regex(/^wss:\/\//),
          model: z.string().trim().min(1).max(80),
          transcribeModel: z.string().trim().min(1).max(80),
          usdPerMinute: z.number().min(0).max(10),
        })
        .partial(),
      pricing: z
        .object({
          markupPercent: z.number().min(0).max(500),
          numberCost: z.partialRecord(
            z.enum(['local', 'toll_free', 'mobile']),
            z.number().int().min(0),
          ),
        })
        .partial(),
      defaultCountry: z.string().regex(/^[A-Z]{2}$/),
    })
    .partial(),
  payments: z
    .object({
      providers: z
        .object({
          paystack: z.boolean(),
          flutterwave: z.boolean(),
          stripe: z.boolean(),
          paypal: z.boolean(),
        })
        .partial(),
      paystack: z.object({ baseUrl: httpsBase }).partial(),
      flutterwave: z.object({ baseUrl: httpsBase }).partial(),
      stripe: z.object({ baseUrl: httpsBase }).partial(),
      paypal: z.object({ liveUrl: httpsBase, sandboxUrl: httpsBase }).partial(),
      depositHoldMinutes: z.number().int().min(5).max(1440),
    })
    .partial(),
  branding: z
    .object({
      name: z.string().trim().min(1).max(60),
      tagline: z.string().max(160),
      logoUrl: optionalUrl,
      logoDarkUrl: optionalUrl,
      faviconUrl: optionalUrl,
      primaryColor: hex,
      accentColor: hex,
      supportEmail: z.union([z.email(), z.literal('')]),
      supportWhatsapp: z.string().max(32),
      defaultCurrency: z.enum(['NGN', 'USD']),
      defaultLocale: z.string().max(16),
      legalEntity: z.string().max(160),
      address: z.string().max(300),
    })
    .partial(),
  security: z
    .object({
      requireAdmin2fa: z.boolean(),
      sessionDays: z.number().int().min(1).max(365),
      passwordMinLength: z.number().int().min(8).max(64),
      allowRegistration: z.boolean(),
      signup: z
        .object({
          blockDisposable: z.boolean(),
          perIpPerDay: z.number().int().min(0).max(1000),
          verifyWithinHours: z
            .number()
            .int()
            .min(0)
            .max(24 * 60),
          purgeUnverifiedDays: z.number().int().min(0).max(3650),
          blocklist: z.string().max(50_000),
          since: z.string().max(40),
        })
        .partial(),
      inactive: z
        .object({
          enabled: z.boolean(),
          deleteAfterDays: z.number().int().min(0).max(3650),
          remindDays: z.array(z.number().int().min(1).max(3650)).max(10),
          since: z.string().max(40),
        })
        .partial(),
    })
    .partial(),
  email: z
    .object({
      driver: z.enum(['auto', ...EMAIL_DRIVERS]),
      fromName: z.string().max(80),
      fromEmail: z.email(),
      replyTo: z.union([z.email(), z.literal('')]),
      smtp: z
        .object({
          host: z.string().max(191),
          port: z.number().int().min(1).max(65535),
          secure: z.boolean(),
          user: z.string().max(191),
        })
        .partial(),
      resend: z.object({ baseUrl: z.url() }).partial(),
      brevo: z.object({ baseUrl: z.url() }).partial(),
      ses: z.object({ region: z.string().max(32), accessKeyId: z.string().max(128) }).partial(),
      mailgun: z.object({ baseUrl: z.url(), domain: z.string().max(191) }).partial(),
      postmark: z.object({ baseUrl: z.url(), messageStream: z.string().max(64) }).partial(),
    })
    .partial(),
  storage: z
    .object({
      driver: z.enum(['local', 's3']),
      s3: z
        .object({
          endpoint: z.union([z.url(), z.literal('')]),
          region: z.string().max(32),
          bucket: z.string().max(63),
          accessKeyId: z.string().max(128),
          forcePathStyle: z.boolean(),
        })
        .partial(),
      signedUrlTtlSeconds: z.number().int().min(60).max(86400),
    })
    .partial(),
  maintenance: z.object({ enabled: z.boolean(), message: z.string().max(300) }).partial(),
  ai: z
    .object({
      globalKey: z
        .object({
          enabled: z.boolean(),
          dailyCapUsd: z.number().min(0).max(1_000_000),
          disabledUntil: z.string().datetime({ offset: true }).nullable(),
        })
        .partial(),
      plans: z.record(
        z.string().max(32),
        z
          .object({
            allowGlobal: z.boolean(),
            spendCapUsd: z.number().min(0).max(1_000_000),
            models: z.array(z.string().max(120)).max(50),
          })
          .partial(),
      ),
      defaults: z
        .object({
          provider: z.enum(['openai', 'anthropic']),
          model: z.string().max(120),
          fallbackProvider: z.enum(['openai', 'anthropic']).nullable(),
          fallbackModel: z.string().max(120).nullable(),
        })
        .partial(),
      providers: z
        .object({
          anthropic: z
            .object({
              baseUrl: z.url(),
              effort: z.enum(['low', 'medium', 'high', 'xhigh', 'max']),
              maxTokens: z.number().int().min(256).max(128000),
              serverFallbackBeta: z.string().max(80),
              serverFallbackModels: z.array(z.string().max(120)).max(20),
            })
            .partial(),
          openai: z
            .object({
              baseUrl: z.url(),
              maxTokens: z.number().int().min(256).max(128000),
              embeddingModel: z.string().max(120),
              embeddingDims: z.number().int().min(64).max(4096),
              moderationModel: z.string().max(120),
              transcribeModel: z.string().max(120),
              speechModel: z.string().max(120),
              speechVoice: z.string().max(40),
            })
            .partial(),
          voyage: z
            .object({
              baseUrl: z.url(),
              embeddingModel: z.string().max(120),
              embeddingDims: z.number().int().min(64).max(4096),
            })
            .partial(),
        })
        .partial(),
      models: z
        .array(
          z.object({
            id: z.string().trim().min(1).max(120),
            provider: z.enum(['openai', 'anthropic']),
            label: z.string().trim().min(1).max(120),
            input: z.number().min(0).max(10000),
            output: z.number().min(0).max(10000),
            verify: z.boolean().optional(),
          }),
        )
        .min(1)
        .max(60),
      sttUsdPerMinute: z.number().min(0).max(10),
      ttsUsdPerMinute: z.number().min(0).max(10),
      embeddingPrices: z.record(z.string().max(120), z.number().min(0).max(1000)),
      retrieval: z
        .object({
          topK: z.number().int().min(1).max(20),
          candidates: z.number().int().min(20).max(1000),
          fullScanMaxChunks: z.number().int().min(0).max(50000),
          confidenceThreshold: z.number().min(0).max(1),
        })
        .partial(),
      moderation: z
        .object({
          useProvider: z.boolean(),
          extraBlockedWords: z.array(z.string().max(60)).max(500),
        })
        .partial(),
      promptBase: z.string().min(50).max(8000),
    })
    .partial(),
  platformKeys: z
    .object({
      trial: z
        .object({
          enabled: z.boolean(),
          days: z.int().min(1).max(365),
          noticeDaysBefore: z.int().min(0).max(30),
        })
        .partial(),
    })
    .partial(),
  marketing: z
    .object({
      heroTitle: z.string().max(120),
      heroSubtitle: z.string().max(300),
      announcement: z.string().max(200),
      demoBotId: z.union([z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/), z.literal('')]),
      trialEnabled: z.boolean(),
      siteChat: z
        .object({
          mode: z.enum(['off', 'bot', 'script']),
          botId: z.union([z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/), z.literal('')]),
          script: z.string().max(10_000),
          domains: z
            .array(
              z
                .string()
                .trim()
                .toLowerCase()
                .regex(DOMAIN_RE, 'Use a host name like widget.example.com or *.example.com'),
            )
            .max(20),
        })
        .partial(),
      voiceIntro: z
        .object({
          enabled: z.boolean(),
          autoplay: z.boolean(),
          text: z.string().trim().max(1500),
          lang: z.string().regex(/^[a-z]{2,3}(-[A-Z]{2})?$/, 'Use a language code like en-US'),
          rate: z.number().min(0.6).max(1.4),
        })
        .partial(),
    })
    .partial(),
  domains: z
    .object({
      provider: z.enum(['demo', 'namecheap', 'resellerclub']),
      selling: z.boolean(),
      namecheap: z
        .object({
          apiUser: z.string().trim().max(60),
          clientIp: z.union([z.ipv4(), z.literal('')]),
          sandbox: z.boolean(),
        })
        .partial(),
      resellerclub: z
        .object({
          resellerId: z.union([
            z
              .string()
              .trim()
              .regex(/^\d{1,12}$/, 'Numbers only'),
            z.literal(''),
          ]),
          sandbox: z.boolean(),
          liveUrl: z.url({ protocol: /^https$/ }).max(200),
          testUrl: z.url({ protocol: /^https$/ }).max(200),
          checkUrl: z.url({ protocol: /^https$/ }).max(200),
          hostingRegion: z.string().regex(/^[a-z]{2}$/, 'Two letters, like us'),
          nameservers: z
            .array(
              z.string().trim().toLowerCase().regex(DOMAIN_RE, 'Use a name like ns1.example.com'),
            )
            .max(4),
          lowBalance: z.number().min(0).max(100_000),
        })
        .partial(),
      privacy: z.boolean(),
      tlds: z
        .array(
          z.object({
            tld: z
              .string()
              .trim()
              .toLowerCase()
              .regex(/^[a-z0-9-]+(\.[a-z0-9-]+)?$/, 'Like com or com.ng'),
            register: z.object({ NGN: money, USD: money }),
            renew: z.object({ NGN: money, USD: money }),
          }),
        )
        .max(60),
      hosting: z
        .object({
          enabled: z.boolean(),
          plans: z
            .array(
              z.object({
                key: z
                  .string()
                  .trim()
                  .regex(/^[a-z0-9-]{2,30}$/, 'Lowercase letters and dashes'),
                name: z.string().trim().min(1).max(40),
                planId: z.string().trim().max(20),
                features: z.string().trim().max(200),
                monthly: z.object({ NGN: money, USD: money }),
              }),
            )
            .max(8),
        })
        .partial(),
      renewDaysBefore: z.number().int().min(7).max(60),
      launchMessage: z.string().trim().max(300),
    })
    .partial(),
  help: z
    .object({
      videos: z.record(
        z.string().regex(/^[a-z0-9-]{2,40}$/),
        z.union([z.url({ protocol: /^https$/ }).max(500), z.literal('')]),
      ),
      supportEmail: z.union([z.email(), z.literal('')]),
      ticketsEnabled: z.boolean(),
      aiFirst: z.boolean(),
      aiMaxReplies: z.number().int().min(1).max(10),
    })
    .partial(),
  businessEmail: z
    .object({
      sendingProvider: z.enum(['mock', 'resend', 'mailgun', 'postmark', 'ses', 'brevo']),
      inboundProvider: z.enum(['mock', 'resend', 'mailgun', 'postmark']),
      providers: z
        .object({
          resend: z.object({ baseUrl: httpsBase, inboundMx: z.string().trim().max(200) }).partial(),
          mailgun: z
            .object({ baseUrl: httpsBase, inboundMx: z.array(z.string().trim().max(200)).max(4) })
            .partial(),
          postmark: z
            .object({ baseUrl: httpsBase, inboundMx: z.string().trim().max(200) })
            .partial(),
          ses: z
            .object({
              region: z.string().regex(/^[a-z]{2}-[a-z]+-\d$/),
              accessKeyId: z.string().trim().max(128),
            })
            .partial(),
          brevo: z.object({ baseUrl: httpsBase }).partial(),
          cloudflare: z.object({ baseUrl: httpsBase }).partial(),
        })
        .partial(),
      dmarcReportAddress: z.union([z.email().max(190), z.literal('')]),
      checkIntervalMinutes: z.number().int().min(1).max(60),
      warmup: z.array(z.number().int().min(1).max(1_000_000)).max(30),
      hourlyShare: z.number().min(0.01).max(1),
      abuse: z
        .object({
          minSample: z.number().int().min(1).max(10_000),
          bounceRate: z.number().min(0).max(1),
          complaintRate: z.number().min(0).max(1),
          spikeFactor: z.number().min(1).max(100),
          spikeMin: z.number().int().min(1).max(100_000),
          spamScore: z.number().min(1).max(50),
        })
        .partial(),
      inboundSpamScore: z.number().min(1).max(50),
      attachments: z
        .object({
          maxMb: z.number().int().min(1).max(40),
          blockedExtensions: z
            .array(
              z
                .string()
                .trim()
                .toLowerCase()
                .regex(/^[a-z0-9]{1,8}$/),
            )
            .max(100),
        })
        .partial(),
      autoReplyEveryDays: z.number().int().min(1).max(30),
      domainConnect: z
        .object({
          enabled: z.boolean(),
          providerId: z.string().trim().max(120),
          serviceId: z.string().trim().max(120),
          keyHost: z.string().trim().max(63),
        })
        .partial(),
      imapConnect: z
        .object({ enabled: z.boolean(), pollMinutes: z.number().int().min(1).max(60) })
        .partial(),
    })
    .partial(),
};

/** Voice providers: which are set up, and a live check of one. */
adminRouter.get('/voice/providers', requirePlatform('admin.settings.read'), async (req, res) => {
  const { providerStatus } = await import('../../adapters/voice/index.js');
  const { gatewayUrl } = await import('../receptionist/gateway.js');
  res.json({
    providers: await providerStatus(),
    voicebipRecent: (await import('../receptionist/voicebip.js')).recentWebhooks(),
    demoMode: env.DEMO_MODE,
    // Whether this server can stream calls to the realtime model (VOICE_GATEWAY_MODE).
    gateway: { mode: env.VOICE_GATEWAY_MODE, url: await gatewayUrl() },
  });
});
/**
 * Voicebip live-test check (D-129): post a request signed with the platform secret to our own
 * public webhook URL, the way Voicebip will. Proves APP_URL is reachable and the secret matches.
 */
adminRouter.post(
  '/voice/voicebip/check',
  requirePlatform('admin.settings.write'),
  async (req, res) => {
    const { signVoicebip } = await import('../../adapters/voice/voicebip.js');
    const { providerFetch } = await import('../../adapters/http.js');
    const secret = await getSecret('voice.voicebip.signingSecret');
    if (!secret)
      throw new AppError(
        'NOT_CONFIGURED',
        'Save the API key and click Test connection first (it creates the signing secret).',
        422,
      );
    const url = `${env.APP_URL.replace(/\/$/, '')}/voice/byom-check`;
    const raw = JSON.stringify({ event: 'check', at: new Date().toISOString() });
    const t0 = Date.now();
    let ok = false;
    let error = null;
    try {
      const r = await providerFetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...signVoicebip(secret, raw) },
        body: raw,
        timeoutMs: 10_000,
      });
      ok = Boolean(r.json?.ok);
    } catch (err) {
      error = String(err.message).slice(0, 200);
    }
    res.json({ ok, url, https: url.startsWith('https://'), ms: Date.now() - t0, error });
  },
);
adminRouter.post(
  '/voice/providers/:provider/test',
  requirePlatform('admin.settings.write'),
  validate({
    params: z.object({ provider: z.enum(['telnyx', 'signals', 'voicebip', 'twilio']) }),
  }),
  async (req, res) => {
    const { configuredDriver } = await import('../../adapters/voice/index.js');
    const provider = req.valid.params.provider;
    const driver = await configuredDriver(provider);
    if (!driver) throw new AppError('NOT_CONFIGURED', 'Add this provider’s keys first.', 422);
    let result;
    try {
      result = await driver.testConnection();
    } catch (err) {
      throw new AppError('PROVIDER_ERROR', `The provider said: ${err.message}`, 422);
    }
    // Voicebip: no signing secret saved yet → make one (it's shown only once) and keep it.
    let secretCreated = false;
    if (provider === 'voicebip' && !driver.hasSigningSecret) {
      try {
        const signingSecret = await driver.rotateSigningSecret();
        await setSecret('voice.voicebip.signingSecret', signingSecret);
        secretCreated = true;
      } catch (err) {
        throw new AppError(
          'PROVIDER_ERROR',
          `The key works, but Voicebip didn’t create a signing secret: ${err.message}`,
          422,
        );
      }
    }
    res.json({ ok: true, balance: result?.balance ?? null, secretCreated });
  },
);

/** Bots the site chat can use (Admin → Settings → Maintenance & site), searchable by name. */
adminRouter.get(
  '/bots',
  requirePlatform('admin.settings.read'),
  validate({ query: z.object({ q: z.string().trim().max(80).optional() }) }),
  async (req, res) => {
    const q = req.valid.query.q;
    const rows = await db('bots')
      .join('workspaces', 'workspaces.id', 'bots.workspace_id')
      .whereNull('bots.deleted_at')
      .modify((b) => {
        if (q)
          b.where((w) =>
            w
              .where('bots.name', 'like', `%${q}%`)
              .orWhere('workspaces.name', 'like', `%${q}%`)
              .orWhere('bots.public_id', q),
          );
      })
      .orderBy('bots.created_at', 'desc')
      .limit(25)
      .select('bots.public_id', 'bots.name', 'bots.status', 'workspaces.name as workspace');
    res.json({
      bots: rows.map((r) => ({
        id: r.public_id,
        name: r.name,
        status: r.status,
        workspace: r.workspace,
      })),
    });
  },
);

adminRouter.get('/settings', requirePlatform('admin.settings.read'), async (req, res) => {
  const out = {};
  for (const g of GROUPS) out[g] = await getSetting(g);
  res.json({
    settings: out,
    secrets: await secretStatuses(),
    emailDrivers: EMAIL_DRIVERS,
    voiceGateway: env.VOICE_GATEWAY_MODE,
  });
});

adminRouter.put(
  '/settings/:group',
  requirePlatform('admin.settings.write'),
  validate({ params: z.object({ group: z.enum(GROUPS) }) }),
  async (req, res) => {
    const { group } = req.valid.params;
    if (!GROUP_SCHEMAS[group])
      throw new AppError('READ_ONLY', 'These settings are managed automatically', 422);
    const parsed = GROUP_SCHEMAS[group].safeParse(req.body ?? {});
    if (!parsed.success) {
      const fields = Object.fromEntries(
        parsed.error.issues.map((i) => [i.path.join('.'), i.message]),
      );
      throw new AppError('VALIDATION_FAILED', 'Please check the highlighted fields', 422, {
        details: { fields },
      });
    }
    const botId = group === 'marketing' ? parsed.data.siteChat?.botId : null;
    if (
      botId &&
      !(await db('bots').where({ public_id: botId }).whereNull('deleted_at').first('id'))
    ) {
      throw new AppError('VALIDATION_FAILED', 'Please check the highlighted fields', 422, {
        details: { fields: { 'siteChat.botId': 'That bot no longer exists' } },
      });
    }
    if (group === 'platformKeys' && parsed.data.trial?.enabled !== undefined) {
      // The trial clock starts when the admin turns it on, so existing businesses get the full N days.
      const was = (await getSetting('platformKeys'))?.trial ?? {};
      if (parsed.data.trial.enabled && !was.enabled)
        parsed.data.trial.startedAt = new Date().toISOString();
      if (!parsed.data.trial.enabled) parsed.data.trial.startedAt = null;
    }
    const value = await setSetting(group, parsed.data, req.ctx.user.id);
    invalidateDemoStatus();
    resetSiteChatCache();
    await audit(req, 'admin.settings.updated', {
      targetType: 'settings',
      targetId: group,
      meta: { fields: Object.keys(parsed.data) },
    });
    res.json({ value });
  },
);

adminRouter.put(
  '/secrets/:key',
  requirePlatform('admin.secrets.write'),
  validate({
    params: z.object({ key: z.enum(SECRET_KEYS) }),
    body: z.object({ value: z.string().max(4000) }),
  }),
  async (req, res) => {
    await setSecret(req.valid.params.key, req.valid.body.value, req.ctx.user.id);
    invalidateSettings();
    invalidateDemoStatus();
    // Never log the value itself.
    await audit(req, req.valid.body.value ? 'admin.secret.set' : 'admin.secret.cleared', {
      targetType: 'secret',
      targetId: req.valid.params.key,
    });
    res.json({ secrets: await secretStatuses() });
  },
);

adminRouter.post(
  '/settings/email/test',
  requirePlatform('admin.settings.write'),
  validate({ body: z.object({ to: z.email(), driver: z.enum(EMAIL_DRIVERS).optional() }) }),
  async (req, res) => {
    try {
      const sender = await resolveEmailSender({ driver: req.valid.body.driver });
      const check = await sender.verify();
      const sent = await deliver({
        template: 'welcome',
        to: req.valid.body.to,
        vars: {
          name: req.ctx.user.name,
          workspace: 'Test workspace',
          buttonUrl: env.APP_URL,
          buttonLabel: 'Open the app',
        },
        driverOverride: req.valid.body.driver,
      });
      res.json({ ok: true, driver: sent.driver, isMock: sent.isMock, detail: check.detail });
    } catch (err) {
      res.json({ ok: false, error: err.message });
    }
  },
);

// Where the platform email service should post bounces and spam reports for campaign emails (D-215).
adminRouter.get(
  '/settings/email/events-url',
  requirePlatform('admin.settings.read'),
  async (req, res) => {
    const { platformEventsToken } = await import('../email/webhooks.js');
    const { env } = await import('../../config/env.js');
    const since = new Date(Date.now() - 30 * 86_400_000);
    const r = await db('campaign_recipients')
      .where('sent_at', '>=', since)
      .whereNotNull('provider_id')
      .select(
        db.raw('COUNT(*) as sent'),
        db.raw('SUM(bounced_at IS NOT NULL) as bounced'),
        db.raw('SUM(complained_at IS NOT NULL) as complained'),
        db.raw("SUM(status IN ('delivered','read') OR bounced_at IS NOT NULL) as reported"),
      )
      .first();
    res.json({
      url: `${env.APP_URL.replace(/\/$/, '')}/webhooks/email/events/platform/${platformEventsToken()}`,
      last30: {
        sent: Number(r?.sent ?? 0),
        bounced: Number(r?.bounced ?? 0),
        complained: Number(r?.complained ?? 0),
        reported: Number(r?.reported ?? 0),
      },
    });
  },
);

// Will confirmation / password emails reach the inbox? SPF, DKIM, DMARC of the From domain.
adminRouter.get(
  '/settings/email/deliverability',
  requirePlatform('admin.settings.read'),
  async (req, res) => {
    const { checkSenderDomain } = await import('../mail/deliverability.js');
    res.json(await checkSenderDomain());
  },
);

/** Plain-English advice for the usual S3/R2 setup mistakes. */
function storageHint(message, cfg) {
  const m = String(message);
  let path = '';
  try {
    path = new URL(cfg.s3?.endpoint ?? '').pathname.replace(/\/+$/, '');
  } catch {
    if (cfg.driver === 's3')
      return 'The endpoint must be a full address like https://<account id>.r2.cloudflarestorage.com';
  }
  if (path)
    return `Remove "${path}" from the endpoint: it must be only https://<account id>.r2.cloudflarestorage.com, with the bucket name in the Bucket field.`;
  if (/InvalidAccessKeyId|SignatureDoesNotMatch|Unauthorized|\b401\b|\b403\b/i.test(m))
    return 'The keys were rejected. In Cloudflare → R2 → Manage API tokens, create a token with "Object Read & Write" for this bucket and copy the S3 credentials shown once: the Access Key ID and the Secret Access Key (not the token value).';
  if (/NoSuchBucket/i.test(m))
    return 'No bucket with that name: check the spelling (names are case-sensitive).';
  if (/fetch failed|ENOTFOUND|EAI_AGAIN|ECONNREFUSED/i.test(m))
    return 'Can’t reach the endpoint. Check the account ID in it: https://<account id>.r2.cloudflarestorage.com';
  return null;
}

adminRouter.post(
  '/system/storage/move',
  requirePlatform('admin.system.write'),
  async (req, res) => {
    const { moveFilesToCloud } = await import('../system/storageCheck.js');
    res.json(await moveFilesToCloud());
  },
);

adminRouter.post(
  '/settings/storage/test',
  requirePlatform('admin.settings.write'),
  async (req, res) => {
    const cfg = await getSetting('storage');
    try {
      const storage = await resolveStorage();
      if (cfg.driver === 's3' && storage.name !== 's3')
        throw new Error(
          'S3-compatible is selected, but the endpoint, bucket or secret access key is missing, so files are still saved on the server. Fill in all of them and save.',
        );
      const key = `platform/healthcheck/${randomToken(8)}.txt`;
      const payload = Buffer.from(`ok ${new Date().toISOString()}`);
      await storage.put(key, payload, { contentType: 'text/plain' });
      const back = await storage.get(key);
      await storage.delete(key);
      if (!back || !back.equals(payload)) throw new Error('Read-back did not match');
      res.json({ ok: true, driver: storage.name, detail: 'Write, read and delete all worked' });
    } catch (err) {
      res.json({ ok: false, error: err.message, hint: storageHint(err.message, cfg) });
    }
  },
);

adminRouter.post(
  '/branding/upload',
  requirePlatform('admin.settings.write'),
  express.raw({ type: ['image/*', 'application/octet-stream'], limit: '2mb' }),
  async (req, res) => {
    const kind = z.enum(['logoUrl', 'logoDarkUrl', 'faviconUrl']).parse(req.query.kind);
    const file = await storeUpload({
      buffer: req.body,
      filename: String(req.get('x-filename') ?? 'logo'),
      allowed: IMAGE_TYPES,
      maxBytes: 2 * 1024 * 1024,
      userId: req.ctx.user.id,
      purpose: 'branding',
      visibility: 'public',
    });
    await setSetting('branding', { [kind]: file.url }, req.ctx.user.id);
    await audit(req, 'admin.branding.uploaded', { meta: { kind } });
    res.json({ url: file.url });
  },
);

// ---- feature flags -----------------------------------------------------------------

adminRouter.get('/flags', requirePlatform('admin.settings.read'), async (req, res) => {
  const rows = await db('feature_flags').where({ scope: 'global' }).orderBy('label');
  res.json({
    flags: rows.map((r) => ({
      key: r.key,
      label: r.label,
      enabled: Boolean(r.enabled),
      comingSoon: Boolean(r.coming_soon),
    })),
  });
});

adminRouter.patch(
  '/flags/:key',
  requirePlatform('admin.flags.write'),
  validate({
    params: z.object({ key: z.string().max(64) }),
    body: z.object({ enabled: z.boolean().optional(), comingSoon: z.boolean().optional() }),
  }),
  async (req, res) => {
    const patch = {};
    if (req.valid.body.enabled !== undefined) patch.enabled = req.valid.body.enabled;
    if (req.valid.body.comingSoon !== undefined) patch.coming_soon = req.valid.body.comingSoon;
    const n = await db('feature_flags')
      .where({ key: req.valid.params.key, scope: 'global' })
      .update(patch);
    if (!n) throw notFound('Flag');
    await audit(req, 'admin.flag.updated', {
      targetType: 'flag',
      targetId: req.valid.params.key,
      meta: req.valid.body,
    });
    res.json({ ok: true });
  },
);

// ---- email templates ----------------------------------------------------------------

adminRouter.get('/email-templates', requirePlatform('admin.settings.read'), async (req, res) => {
  const rows = await db('email_templates').orderBy('name');
  res.json({
    templates: rows.map((t) => ({
      key: t.key,
      name: t.name,
      subject: t.subject,
      bodyHtml: t.body_html,
      variables: json(t.variables),
      updatedAt: t.updated_at,
    })),
  });
});

adminRouter.put(
  '/email-templates/:key',
  requirePlatform('admin.content.write'),
  validate({
    params: z.object({ key: z.string().max(64) }),
    body: z.object({
      subject: z.string().trim().min(1).max(255),
      bodyHtml: z.string().min(1).max(100_000),
    }),
  }),
  async (req, res) => {
    const n = await db('email_templates').where({ key: req.valid.params.key }).update({
      subject: req.valid.body.subject,
      body_html: req.valid.body.bodyHtml,
      updated_by: req.ctx.user.id,
    });
    if (!n) throw notFound('Template');
    await audit(req, 'admin.email_template.updated', {
      targetType: 'email_template',
      targetId: req.valid.params.key,
    });
    res.json({ ok: true });
  },
);

adminRouter.post(
  '/email-templates/:key/reset',
  requirePlatform('admin.content.write'),
  async (req, res) => {
    const def = DEFAULT_TEMPLATES.find((t) => t.key === req.params.key);
    if (!def) throw notFound('Template');
    await db('email_templates')
      .where({ key: def.key })
      .update({ subject: def.subject, body_html: def.body_html });
    await audit(req, 'admin.email_template.reset', {
      targetType: 'email_template',
      targetId: def.key,
    });
    res.json({ ok: true });
  },
);

adminRouter.get(
  '/email-templates/:key/preview',
  requirePlatform('admin.settings.read'),
  async (req, res) => {
    const sample = {
      name: 'Adaeze Okafor',
      workspace: 'Adaeze Couture',
      inviter: 'Bisi Adeyemi',
      role: 'agent',
      buttonUrl: `${env.APP_URL}/app`,
      buttonLabel: 'Open the app',
      email: 'customer@example.com',
      company: 'Example Ltd',
      message: 'Hello! I would like a demo.',
    };
    const { subject, html } = await renderTemplate(req.params.key, sample);
    res.json({ subject, html });
  },
);

// ---- jobs ------------------------------------------------------------------------------

adminRouter.get(
  '/jobs',
  requirePlatform('admin.jobs.read'),
  validate({ query: page }),
  async (req, res) => {
    const { q, status } = req.valid.query;
    const query = db('jobs').orderBy('id', 'desc');
    if (status) query.where({ status });
    if (q) query.where('name', 'like', `%${q}%`);
    const [r, counts] = await Promise.all([
      paginate(query, req.valid.query),
      db('jobs').select('status').count({ n: '*' }).groupBy('status'),
    ]);
    res.json({
      ...r,
      counts: Object.fromEntries(counts.map((c) => [c.status, Number(c.n)])),
      handlers: registeredJobs(),
      rows: r.rows.map((j) => ({
        id: j.id,
        name: j.name,
        queue: j.queue,
        status: j.status,
        attempts: j.attempts,
        maxAttempts: j.max_attempts,
        runAt: j.run_at,
        lastError: j.last_error ? String(j.last_error).split('\n')[0].slice(0, 300) : null,
        createdAt: j.created_at,
        finishedAt: j.finished_at,
      })),
    });
  },
);

adminRouter.post(
  '/jobs/:id/retry',
  requirePlatform('admin.jobs.write'),
  validate({ params: z.object({ id: z.coerce.number().int() }) }),
  async (req, res) => {
    const n = await retryJob(req.valid.params.id);
    if (!n) throw new AppError('NOT_RETRYABLE', 'Only dead or failed jobs can be retried', 409);
    await audit(req, 'admin.job.retried', { targetType: 'job', targetId: req.valid.params.id });
    res.json({ ok: true });
  },
);

adminRouter.delete(
  '/jobs/:id',
  requirePlatform('admin.jobs.write'),
  validate({ params: z.object({ id: z.coerce.number().int() }) }),
  async (req, res) => {
    const n = await db('jobs')
      .where({ id: req.valid.params.id })
      .whereNot({ status: 'running' })
      .delete();
    if (!n) throw new AppError('NOT_DELETABLE', 'Running jobs can’t be deleted', 409);
    await audit(req, 'admin.job.deleted', { targetType: 'job', targetId: req.valid.params.id });
    res.json({ ok: true });
  },
);

// ---- logs ------------------------------------------------------------------------------

adminRouter.get(
  '/logs/:kind',
  requirePlatform('admin.logs.read'),
  validate({
    params: z.object({ kind: z.enum(['audit', 'errors', 'emails', 'logins']) }),
    query: page,
  }),
  async (req, res) => {
    const { kind } = req.valid.params;
    const { q } = req.valid.query;
    let query;
    if (kind === 'audit') {
      query = db('audit_logs as l')
        .leftJoin('users as u', 'u.id', 'l.actor_id')
        .leftJoin('users as imp', 'imp.id', 'l.impersonator_id')
        .leftJoin('workspaces as w', 'w.id', 'l.workspace_id')
        .select(
          'l.id',
          'l.action',
          'l.target_type',
          'l.target_id',
          'l.meta',
          'l.ip',
          'l.created_at',
          'u.email as actor',
          'imp.email as impersonator',
          'w.name as workspace',
        )
        .orderBy('l.id', 'desc');
      if (q)
        query.where((w) =>
          w.where('l.action', 'like', `%${q}%`).orWhere('u.email', 'like', `%${q}%`),
        );
    } else if (kind === 'errors') {
      query = db('error_logs')
        .select('id', 'level', 'message', 'request_id', 'method', 'path', 'created_at', 'stack')
        .orderBy('id', 'desc');
      if (q) query.where('message', 'like', `%${q}%`);
    } else if (kind === 'emails') {
      query = db('email_logs')
        .select('id', 'template', 'to_email', 'subject', 'driver', 'status', 'error', 'created_at')
        .orderBy('id', 'desc');
      if (q)
        query.where((w) =>
          w.where('to_email', 'like', `%${q}%`).orWhere('subject', 'like', `%${q}%`),
        );
    } else {
      query = db('login_history')
        .select('id', 'email', 'ip', 'user_agent', 'success', 'reason', 'created_at')
        .orderBy('id', 'desc');
      if (q) query.where('email', 'like', `%${q}%`);
    }
    const r = await paginate(query, req.valid.query);
    res.json({
      ...r,
      rows: r.rows.map((row) => ({ ...row, meta: row.meta ? json(row.meta) : undefined })),
    });
  },
);

adminRouter.get(
  '/logs/emails/:id/preview',
  requirePlatform('admin.logs.read'),
  async (req, res) => {
    const row = await db('email_logs')
      .where({ id: Number(req.params.id) })
      .first('preview_html', 'subject');
    if (!row?.preview_html) throw notFound('Preview');
    res.json({ subject: row.subject, html: row.preview_html });
  },
);

// ---- system ------------------------------------------------------------------------------

adminRouter.get('/system', requirePlatform('admin.logs.read'), async (req, res) => {
  const [[dbSize], cron, jobs, pkg] = await Promise.all([
    db.raw(
      'SELECT COALESCE(SUM(data_length + index_length),0) AS bytes, COUNT(*) AS tables FROM information_schema.tables WHERE table_schema = DATABASE()',
    ),
    db('cron_runs').orderBy('task'),
    db('jobs').select('status').count({ n: '*' }).groupBy('status'),
    fs.readFile(new URL('../../../package.json', import.meta.url), 'utf8').then(JSON.parse),
  ]);
  const files = await db('files').sum({ bytes: 'size' }).count({ n: '*' }).first();
  res.json({
    version: pkg.version,
    node: process.version,
    env: env.NODE_ENV,
    uptimeSeconds: Math.round(process.uptime()),
    memoryMb: Math.round(process.memoryUsage().rss / 1024 / 1024),
    database: {
      engine: capabilities.engine,
      version: capabilities.version,
      skipLocked: capabilities.skipLocked,
      bytes: Number(dbSize[0]?.bytes ?? 0),
      tables: Number(dbSize[0]?.tables ?? 0),
    },
    storage: {
      driver: (await getSetting('storage')).driver,
      files: Number(files.n),
      bytes: Number(files.bytes ?? 0),
      // Files/backups inside the app folder vanish on redeploy (D-086).
      check: await (await import('../system/storageCheck.js')).storageCheck(),
    },
    cron: cron.map((c) => ({
      task: c.task,
      source: c.source,
      lastRunAt: c.last_run_at,
      runs: c.runs,
    })),
    cronEndpoint: `${env.APP_URL}/internal/cron/tick?token=…`,
    jobs: Object.fromEntries(jobs.map((j) => [j.status, Number(j.n)])),
    realtime: realtimeHealth(),
    voiceGateway: { mode: env.VOICE_GATEWAY_MODE, url: env.VOICE_GATEWAY_URL || null },
    demo: await demoStatus(),
  });
});

// ---- backups (D-077) -----------------------------------------------------------------------
adminRouter.get('/system/backups', requirePlatform('admin.system.write'), async (req, res) => {
  const { listBackups } = await import('../system/backup.js');
  res.json({ backups: await listBackups() });
});
adminRouter.post('/system/backups', requirePlatform('admin.system.write'), async (req, res) => {
  const { createBackup, listBackups } = await import('../system/backup.js');
  const b = await createBackup();
  await audit(req, 'admin.backup.create', { targetType: 'backup', targetId: b.name });
  res.status(201).json({ backup: b, backups: await listBackups() });
});
adminRouter.get(
  '/system/backups/:name',
  requirePlatform('admin.system.write'),
  validate({ params: z.object({ name: z.string().max(60) }) }),
  async (req, res) => {
    const { backupPath } = await import('../system/backup.js');
    const file = backupPath(req.valid.params.name);
    if (!file) throw notFound('Backup');
    await audit(req, 'admin.backup.download', {
      targetType: 'backup',
      targetId: req.valid.params.name,
    });
    res.download(file, req.valid.params.name, (err) => {
      if (err && !res.headersSent)
        res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Backup not found' } });
    });
  },
);

adminRouter.get(
  '/contact-messages',
  requirePlatform('admin.users.read'),
  validate({ query: page }),
  async (req, res) => {
    const r = await paginate(db('contact_messages').orderBy('id', 'desc'), req.valid.query);
    res.json(r);
  },
);

// ---- AI ------------------------------------------------------------------------------------

adminRouter.get(
  '/ai/usage',
  requirePlatform('admin.billing.read'),
  validate({ query: z.object({ days: z.coerce.number().int().min(7).max(90).default(30) }) }),
  async (req, res) => {
    res.json(await adminUsage(req.valid.query.days));
  },
);

adminRouter.post(
  '/ai/test/:provider',
  requirePlatform('admin.settings.write'),
  validate({ params: z.object({ provider: z.enum(['openai', 'anthropic', 'voyage']) }) }),
  async (req, res) => {
    const key = await getSecret(`ai.${req.valid.params.provider}.apiKey`);
    if (!key) return res.json({ ok: false, error: 'No platform key saved for this provider yet.' });
    try {
      const out = await buildDriver(
        req.valid.params.provider,
        key,
        await getSetting('ai'),
      ).validateKey();
      res.json({ ok: true, detail: out.detail });
    } catch (err) {
      res.json({ ok: false, error: err.message });
    }
  },
);

adminRouter.post('/ai/resume', requirePlatform('admin.settings.write'), async (req, res) => {
  await setSetting('ai', { globalKey: { disabledUntil: null } }, req.ctx.user.id);
  await audit(req, 'admin.ai.global_key_resumed');
  // Re-check immediately in case spend is still above the cap.
  const tripped = await checkDailyCap(true);
  res.json({ ok: true, stillOverCap: tripped });
});

// ---- Messaging: Meta / WhatsApp Tech Provider setup checklist ----
adminRouter.get(
  '/messaging/checklist',
  requirePlatform('admin.settings.read'),
  async (req, res) => {
    const cfg = await getSetting('messaging');
    const [appSecret, verifyToken, systemToken] = await Promise.all([
      getSecret('messaging.meta.appSecret'),
      getSecret('messaging.meta.webhookVerifyToken'),
      getSecret('messaging.meta.systemUserToken'),
    ]);
    const base = env.APP_URL.replace(/\/$/, '');
    const https = base.startsWith('https://');
    const counts = await db('channels')
      .whereNot({ status: 'disconnected' })
      .whereIn('type', ['whatsapp', 'sms', 'telegram', 'line', 'viber', 'messenger', 'instagram'])
      .select('type', 'provider')
      .count({ n: '*' })
      .groupBy('type', 'provider');
    const step = (key, label, done, help) => ({ key, label, done: Boolean(done), help });
    res.json({
      webhook: {
        callbackUrl: `${base}/webhooks/meta`,
        verifyTokenSet: Boolean(verifyToken),
        https,
      },
      steps: [
        step(
          'app',
          'Create a Meta app (type: Business) and add the WhatsApp product',
          cfg.meta.appId,
          'Paste the App ID below.',
        ),
        step(
          'secret',
          'Save the app secret',
          appSecret,
          'App settings → Basic → App secret. Used to verify webhook signatures and exchange signup codes.',
        ),
        step(
          'webhook',
          'Point the app’s webhook at your callback URL',
          verifyToken && https,
          `Callback URL ${base}/webhooks/meta with your verify token; subscribe to the "messages" field. Needs a public HTTPS address.`,
        ),
        step(
          'config',
          'Create an Embedded Signup configuration (Facebook Login for Business)',
          cfg.meta.configId,
          'Paste the Configuration ID below.',
        ),
        step(
          'social',
          'Facebook & Instagram (Pages): webhook fields and permissions',
          false,
          'In the app dashboard subscribe the Page object to "messages", "messaging_postbacks" and "feed", and the Instagram object to "messages" and "comments". Request Advanced Access (App Review) for pages_show_list, pages_manage_metadata, pages_messaging, pages_read_engagement, pages_manage_posts, pages_manage_engagement, instagram_basic, instagram_manage_messages, instagram_content_publish and instagram_manage_comments. Optional: a Facebook Login for Business configuration with those permissions (Pages configuration ID below).',
        ),
        step(
          'system',
          'Optional: a system user token for platform-level calls',
          systemToken,
          'Business settings → System users.',
        ),
        step(
          'review',
          'Complete business verification and App Review (Tech Provider)',
          false,
          'Done in Meta Business Manager; we can’t check this from here.',
        ),
      ],
      channels: counts.map((c) => ({ type: c.type, provider: c.provider, count: Number(c.n) })),
    });
  },
);

// Gupshup partner account (D-085): check the saved credentials.
adminRouter.post(
  '/messaging/gupshup-partner/test',
  requirePlatform('admin.settings.write'),
  async (req, res) => {
    const { partnerClient, partnerSecrets } = await import('../messaging/gupshup-partner.js');
    const { partnerReady } = await import('../../adapters/channels/gupshup-partner.js');
    const cfg = (await getSetting('messaging')).gupshupPartner ?? {};
    if (!partnerReady(cfg, await partnerSecrets()))
      throw new AppError(
        'PARTNER_NOT_CONFIGURED',
        'Add the partner login email and client secret (or a Universal Token) first.',
        422,
      );
    try {
      const r = await (await partnerClient()).verify();
      await audit(req, 'admin.messaging.gupshup_partner_test', { meta: { ok: true } });
      res.json(r);
    } catch (err) {
      res.json({ ok: false, error: String(err.message).slice(0, 300) });
    }
  },
);

// Platform SMS account (D-127): check the saved Termii key and sender name.
adminRouter.post(
  '/messaging/platform-sms/test',
  requirePlatform('admin.settings.write'),
  async (req, res) => {
    const { testPlatformSms } = await import('../messaging/platform-sms.js');
    try {
      const r = await testPlatformSms();
      await audit(req, 'admin.messaging.platform_sms_test', { meta: { ok: true } });
      res.json(r);
    } catch (err) {
      if (err instanceof AppError && err.status === 422) throw err;
      res.json({ ok: false, error: String(err.message).slice(0, 300) });
    }
  },
);

adminRouter.post(
  '/messaging/360dialog/redirect',
  requirePlatform('admin.settings.write'),
  async (req, res) => {
    const { registerDialog360Redirect } = await import('../messaging/channels.service.js');
    try {
      const url = await registerDialog360Redirect();
      await audit(req, 'admin.messaging.360dialog_redirect', { meta: { url } });
      res.json({ url });
    } catch (err) {
      if (err instanceof AppError) throw err;
      throw new AppError('D360_FAILED', `360dialog refused: ${err.message}`, 502);
    }
  },
);

// ---------------- Phase 11: support tickets, waitlists, domain registrar ----------------

adminRouter.get(
  '/support/tickets',
  requirePlatform('admin.workspaces.read'),
  validate({
    query: z.object({
      status: z.enum(['open', 'waiting', 'solved']).optional(),
      handler: z.enum(['ai', 'team']).optional(),
    }),
  }),
  async (req, res) => {
    const { assistantStatus } = await import('../help/ai.js');
    res.json({
      tickets: await helpService.adminTickets(req.valid.query),
      assistant: await assistantStatus(),
    });
  },
);
adminRouter.get(
  '/support/tickets/:ticketId',
  requirePlatform('admin.workspaces.read'),
  validate({ params: z.object({ ticketId: z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/) }) }),
  async (req, res) => {
    res.json({ ticket: (await helpService.adminTicket(req.valid.params.ticketId)).ticket });
  },
);
adminRouter.post(
  '/support/tickets/:ticketId/replies',
  requirePlatform('admin.workspaces.read'),
  validate({
    params: z.object({ ticketId: z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/) }),
    body: z
      .object({
        body: z.string().trim().max(8000).optional(),
        status: z.enum(['open', 'waiting', 'solved']).optional(),
      })
      .refine((b) => b.body || b.status, 'Write a reply or change the status'),
  }),
  async (req, res) => {
    const ticket = await helpService.staffReply(
      req.valid.params.ticketId,
      req.valid.body,
      req.ctx.user,
    );
    await audit(req, 'support.ticket_replied', { targetType: 'ticket', targetId: ticket.id });
    res.json({ ticket });
  },
);
adminRouter.get('/help/articles', requirePlatform('admin.settings.read'), async (req, res) => {
  const brand = await brandName();
  res.json({
    articles: HELP_ARTICLES.map((a) => ({
      slug: a.slug,
      title: brandArticle(a, brand).title,
      video: a.video ?? null,
    })),
  });
});
adminRouter.get(
  '/waitlist/:feature',
  requirePlatform('admin.workspaces.read'),
  validate({ params: z.object({ feature: z.enum(Object.keys(helpService.WAITLIST_FEATURES)) }) }),
  async (req, res) => {
    res.json(await helpService.waitlistEntries(req.valid.params.feature));
  },
);
