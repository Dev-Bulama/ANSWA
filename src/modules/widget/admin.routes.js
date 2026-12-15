/**
 * Dashboard API for the website widget and channels, registered on the tenant
 * router (/api/w/:ws/...): customiser settings, install check, developer email,
 * WordPress plugin, channel list.
 */
import { z } from 'zod';
import { db } from '../../db/knex.js';
import { validate } from '../../middleware/validate.js';
import { requirePermission } from '../../middleware/tenant.js';
import { rateLimit } from '../../middleware/rateLimit.js';
import { audit } from '../../lib/audit.js';
import { AppError } from '../../lib/errors.js';
import { planLimits } from '../../lib/planLimits.js';
import { escapeHtml } from '../mail/render.js';
import { sendTemplate } from '../mail/mailer.js';
import { brandName } from '../platform/settings.service.js';
import { getBot } from '../bots/service.js';
import { registerOverviewContributor } from '../workspaces/overview.js';
import { widgetConfig, mergeWidget, widgetSchema } from './config.js';
import { ensureWebChannel } from './service.js';
import * as install from './install.js';
import { popupStats } from './popups.js';
import { rawPhoto, storeAvatar } from '../../lib/avatar.js';

const ULID = z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/);
const P = z.object({ ws: ULID, botId: ULID });

/** Channels not built yet (shown as "coming soon" cards). Phone calls live under AI Receptionist. */
/** Channels still being built (shown as "Coming soon"). Business email shipped in 9B. */
const UPCOMING = [];

async function planGates(workspace) {
  const { code } = await planLimits(workspace);
  return {
    plan: code,
    canRemoveBranding: Boolean(code && code !== 'free'),
    canCustomCss: ['pro', 'agency'].includes(code),
  };
}

async function widgetPayload(req, bot) {
  return {
    config: widgetConfig(bot),
    gates: await planGates(req.ctx.workspace),
    embed: {
      key: bot.public_id,
      scriptUrl: install.scriptUrl(),
      snippet: install.snippet(bot.public_id),
      hostedUrl: install.hostedUrl(bot.slug),
      qrUrl: `${install.hostedUrl(bot.slug)}/qr.svg`,
    },
    installs: await install.installs(bot),
    popupStats: await popupStats(bot),
  };
}

export function registerWidgetRoutes(r) {
  r.get(
    '/bots/:botId/widget',
    requirePermission('bots.read'),
    validate({ params: P }),
    async (req, res) => {
      const bot = await getBot(req.ctx.repo, req.valid.params.botId);
      res.json(await widgetPayload(req, bot));
    },
  );

  r.patch(
    '/bots/:botId/widget',
    requirePermission('bots.manage'),
    validate({ params: P, body: widgetSchema }),
    async (req, res) => {
      const bot = await getBot(req.ctx.repo, req.valid.params.botId);
      const patch = req.valid.body;
      const gates = await planGates(req.ctx.workspace);
      if (patch.removeBranding && !gates.canRemoveBranding) {
        throw new AppError(
          'PLAN_FEATURE',
          'Removing the “Powered by” badge is available on paid plans.',
          402,
          { cta: ['upgrade'] },
        );
      }
      if (patch.customCss?.trim() && !gates.canCustomCss) {
        throw new AppError('PLAN_FEATURE', 'Custom CSS is available on the Pro plan.', 402, {
          cta: ['upgrade'],
        });
      }
      if (
        patch.customCss &&
        /<\/?style|@import|url\s*\(\s*['"]?\s*javascript:/i.test(patch.customCss)
      ) {
        throw new AppError(
          'VALIDATION_FAILED',
          'Custom CSS can’t contain <style> tags, @import or javascript: URLs',
          422,
          {
            details: { fields: { customCss: 'Remove <style>, @import and javascript: URLs' } },
          },
        );
      }
      const next = mergeWidget(bot, patch);
      await req.ctx.repo
        .table('bots')
        .where({ id: bot.id })
        .update({ widget: JSON.stringify(next) });
      await audit(req, 'widget.updated', {
        targetType: 'bot',
        targetId: bot.public_id,
        meta: { fields: Object.keys(patch) },
      });
      res.json(await widgetPayload(req, { ...bot, widget: next }));
    },
  );

  /** The assistant's photo (header of the chat, and the launcher when "Avatar image" is chosen). */
  r.post(
    '/bots/:botId/widget/avatar',
    requirePermission('bots.manage'),
    validate({ params: P }),
    rawPhoto,
    async (req, res) => {
      const bot = await getBot(req.ctx.repo, req.valid.params.botId);
      const url = await storeAvatar(req.body, {
        userId: req.ctx.user.id,
        workspaceId: req.ctx.workspace.id,
      });
      const next = mergeWidget(bot, { avatarUrl: url });
      await req.ctx.repo
        .table('bots')
        .where({ id: bot.id })
        .update({ widget: JSON.stringify(next) });
      await audit(req, 'widget.avatar_changed', { targetType: 'bot', targetId: bot.public_id });
      res.json(await widgetPayload(req, { ...bot, widget: next }));
    },
  );

  r.delete(
    '/bots/:botId/widget/avatar',
    requirePermission('bots.manage'),
    validate({ params: P }),
    async (req, res) => {
      const bot = await getBot(req.ctx.repo, req.valid.params.botId);
      const next = mergeWidget(bot, { avatarUrl: '' });
      await req.ctx.repo
        .table('bots')
        .where({ id: bot.id })
        .update({ widget: JSON.stringify(next) });
      res.json(await widgetPayload(req, { ...bot, widget: next }));
    },
  );

  r.post(
    '/bots/:botId/widget/check',
    requirePermission('bots.read'),
    rateLimit({ name: 'widget-check', limit: 20, windowSec: 600, key: (req) => req.params.ws }),
    validate({ params: P, body: z.object({ url: z.string().trim().min(3).max(500) }) }),
    async (req, res) => {
      const bot = await getBot(req.ctx.repo, req.valid.params.botId);
      const result = await install.checkSite(bot, req.valid.body.url);
      if (result.status === 'installed') await markInstallDone(req.ctx.workspace);
      res.json({ result, installs: await install.installs(bot) });
    },
  );

  r.post(
    '/bots/:botId/widget/email',
    requirePermission('bots.manage'),
    rateLimit({
      name: 'widget-email',
      limit: 5,
      windowSec: 3600,
      key: (req) => req.params.ws,
      persist: true,
    }),
    validate({
      params: P,
      body: z.object({ email: z.email().max(191), note: z.string().trim().max(1000).optional() }),
    }),
    async (req, res) => {
      const bot = await getBot(req.ctx.repo, req.valid.params.botId);
      const { email, note } = req.valid.body;
      await sendTemplate(
        'widget_install',
        email,
        {
          sender: req.ctx.user.name,
          business: req.ctx.workspace.name,
          note: note ?? '',
          snippet: `<pre style="background:#f3f4f6;padding:12px;border-radius:8px;white-space:pre-wrap;word-break:break-all;font-size:13px">${escapeHtml(install.snippet(bot.public_id))}</pre>`,
          buttonUrl: install.hostedUrl(bot.slug),
          buttonLabel: 'Try the assistant',
        },
        { workspaceId: req.ctx.workspace.id },
      );
      await audit(req, 'widget.instructions_emailed', {
        targetType: 'bot',
        targetId: bot.public_id,
      });
      res.json({ ok: true });
    },
  );

  r.get(
    '/bots/:botId/widget/wordpress.zip',
    requirePermission('bots.read'),
    validate({ params: P }),
    async (req, res) => {
      const bot = await getBot(req.ctx.repo, req.valid.params.botId);
      const { filename, buffer } = await install.wordpressZip({ bot, brand: await brandName() });
      res.set('Content-Type', 'application/zip');
      res.set('Content-Disposition', `attachment; filename="${filename}"`);
      res.send(buffer);
    },
  );

  r.get('/channels', requirePermission('bots.read'), async (req, res) => {
    const bots = await req.ctx.repo.table('bots').whereNull('deleted_at').orderBy('created_at');
    for (const b of bots) await ensureWebChannel(req.ctx.workspace, b);
    const [channels, pings, convs, lines] = await Promise.all([
      req.ctx.repo.table('channels').whereNot({ status: 'disconnected' }).orderBy('created_at'),
      req.ctx.repo
        .table('widget_installs')
        .select('bot_id')
        .count({ n: '*' })
        .max({ last: 'last_seen_at' })
        .groupBy('bot_id'),
      req.ctx.repo
        .table('conversations')
        .where('created_at', '>=', new Date(Date.now() - 30 * 86400_000))
        .select('channel_id')
        .count({ n: '*' })
        .groupBy('channel_id'),
      req.ctx.repo
        .table('phone_numbers')
        .where({ status: 'active' })
        .orderBy('created_at')
        .select('e164', 'forwarded_from'),
    ]);
    res.json({
      channels: channels.map((c) => {
        const bot = bots.find((b) => b.id === c.bot_id);
        const ping = pings.find((p) => p.bot_id === c.bot_id);
        return {
          id: c.public_id,
          type: c.type,
          provider: c.provider,
          name: c.name,
          status: c.status,
          address: c.address ?? null,
          lastError: c.last_error ?? null,
          isDemo: c.provider === 'demo',
          bot: bot ? { id: bot.public_id, name: bot.name, slug: bot.slug } : null,
          installedOn: c.type === 'web' ? Number(ping?.n ?? 0) : null,
          lastSeenAt: c.type === 'web' ? (ping?.last ?? null) : c.last_seen_at,
          conversations30d: Number(convs.find((x) => x.channel_id === c.id)?.n ?? 0),
        };
      }),
      // AI receptionist lines (set up under AI Receptionist → Phone numbers).
      phoneLines: lines.map((l) => ({ number: l.e164, forwardedFrom: l.forwarded_from ?? null })),
      upcoming: UPCOMING,
      emailAddresses: Number(
        (
          await req.ctx.repo
            .table('email_addresses')
            .whereNull('deleted_at')
            .count({ n: '*' })
            .first()
        ).n,
      ),
    });
  });
}

/** Mark the "install the widget" checklist item done. */
export async function markInstallDone(workspace) {
  const ob =
    typeof workspace.onboarding === 'string'
      ? JSON.parse(workspace.onboarding)
      : (workspace.onboarding ?? {});
  if ((ob.completed ?? []).includes('install')) return;
  ob.completed = [...(ob.completed ?? []), 'install'];
  await db('workspaces')
    .where({ id: workspace.id })
    .update({ onboarding: JSON.stringify(ob) });
}

// Checklist: the install item is done once the widget has loaded on any non-preview site.
registerOverviewContributor(async (ctx, result) => {
  const item = result.checklist.find((c) => c.key === 'install');
  if (!item) return;
  delete item.comingInPhase;
  if (!item.done && (await ctx.repo.table('widget_installs').first('id'))) item.done = true;
  const conv = await ctx.repo
    .table('conversations')
    .where('created_at', '>=', new Date(Date.now() - 30 * 86400_000))
    .count({ n: '*' })
    .first();
  result.metrics.conversations = Number(conv.n);
  const leads = await ctx.repo
    .table('contacts')
    .where('lifecycle', 'lead')
    .where('created_at', '>=', new Date(Date.now() - 30 * 86400_000))
    .count({ n: '*' })
    .first();
  result.metrics.leads = Number(leads.n);
});
