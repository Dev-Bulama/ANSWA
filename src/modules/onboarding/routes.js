/**
 * Onboarding wizard API (/api/w/:ws/onboarding): business → website learn →
 * brand & greeting → preview → install. State lives in workspaces.onboarding.
 */
import { z } from 'zod';
import { db } from '../../db/knex.js';
import { validate } from '../../middleware/validate.js';
import { requirePermission } from '../../middleware/tenant.js';
import { rateLimit } from '../../middleware/rateLimit.js';
import { audit } from '../../lib/audit.js';
import { INDUSTRIES } from '../../config/countries.js';
import * as kb from '../kb/service.js';
import { createBot, publicBot } from '../bots/service.js';
import { botConfig } from '../ai/guardrails.js';
import { widgetConfig, mergeWidget } from '../widget/config.js';
import { fetchSiteProfile, suggestFromProfile } from './learn.js';

export const STEPS = ['business', 'website', 'brand', 'preview', 'install', 'done'];
const parse = (v) => (typeof v === 'string' ? JSON.parse(v) : (v ?? {}));

async function firstBot(ctx, create = false) {
  const bot = await ctx.repo.table('bots').whereNull('deleted_at').orderBy('id').first();
  if (bot || !create) return bot ?? null;
  return createBot(ctx, { name: `${ctx.workspace.name} Assistant`.slice(0, 120) });
}

async function state(ctx) {
  const ws = await db('workspaces').where({ id: ctx.workspace.id }).first();
  const ob = parse(ws.onboarding);
  const bot = await firstBot(ctx);
  const source = bot
    ? await ctx.repo
        .table('kb_sources')
        .where({ bot_id: bot.id })
        .whereIn('type', ['crawl', 'url', 'sitemap'])
        .whereNull('deleted_at')
        .orderBy('id', 'desc')
        .first()
    : null;
  return {
    step: STEPS.includes(ob.step) ? ob.step : 'business',
    completed: ob.completed ?? [],
    business: {
      name: ws.name,
      industry: ws.industry,
      websiteUrl: ws.website_url,
      ...(parse(ws.settings).profile ?? {}),
    },
    suggestions: ob.suggestions ?? null,
    bot: bot ? { ...publicBot(bot), widget: widgetConfig(bot) } : null,
    source: source ? kb.publicSource(source) : null,
  };
}

const business = z
  .object({
    name: z.string().trim().min(2).max(120),
    industry: z.enum(INDUSTRIES).nullable(),
    description: z.string().trim().max(500),
    phone: z.string().trim().max(32),
    email: z.union([z.email().max(191), z.literal('')]),
  })
  .partial();
const brand = z
  .object({
    color: z.string().regex(/^#[0-9a-fA-F]{6}$/),
    greeting: z.string().trim().min(2).max(300),
    quickReplies: z.array(z.string().trim().min(1).max(60)).max(6),
    whatsappNumber: z
      .string()
      .trim()
      .regex(/^(\+?[0-9 ()-]{7,20})?$/),
    phoneNumber: z
      .string()
      .trim()
      .regex(/^(\+?[0-9 ()-]{7,20})?$/),
  })
  .partial();

export function registerOnboardingRoutes(r) {
  r.get('/onboarding', requirePermission('workspace.read'), async (req, res) => {
    res.json(await state(req.ctx));
  });

  // Read the website: profile + suggestions now, full knowledge-base crawl in the background.
  r.post(
    '/onboarding/learn',
    requirePermission('workspace.update'),
    rateLimit({
      name: 'onboarding-learn',
      limit: 10,
      windowSec: 3600,
      key: (req) => req.params.ws,
    }),
    validate({ body: z.object({ url: z.string().trim().min(3).max(500) }) }),
    async (req, res) => {
      const { ctx } = req;
      const profile = await fetchSiteProfile(req.valid.body.url);
      const suggestions = await suggestFromProfile(ctx.workspace, profile);
      const bot = await firstBot(ctx, true);
      const existing = await ctx.repo
        .table('kb_sources')
        .where({ bot_id: bot.id, uri: profile.url })
        .whereNull('deleted_at')
        .first();
      const source =
        existing ??
        (await kb.createSource(ctx, bot, {
          type: 'crawl',
          title: profile.host,
          uri: profile.url,
          resync: 'weekly',
          options: { maxPages: 20, depth: 2 },
        }));
      const ws = await db('workspaces').where({ id: ctx.workspace.id }).first();
      const settings = parse(ws.settings);
      settings.profile = {
        ...settings.profile,
        description: settings.profile?.description || suggestions.summary || '',
        phone: settings.profile?.phone || profile.phone || '',
        email: settings.profile?.email || profile.email || '',
        logoUrl: profile.logoUrl,
      };
      const ob = parse(ws.onboarding);
      ob.suggestions = {
        ...suggestions,
        color: profile.color,
        whatsapp: profile.whatsapp,
        phone: profile.phone,
        name: profile.name,
        topics: profile.topics,
      };
      ob.completed = [...new Set([...(ob.completed ?? []), 'website'])];
      ob.step = 'brand';
      await db('workspaces')
        .where({ id: ws.id })
        .update({
          website_url: profile.url,
          settings: JSON.stringify(settings),
          onboarding: JSON.stringify(ob),
        });
      await audit(req, 'onboarding.website_learned', {
        meta: { host: profile.host, by: suggestions.by },
      });
      res.json({ ...(await state(ctx)), profile: { ...profile, text: undefined } });
    },
  );

  r.patch(
    '/onboarding',
    requirePermission('workspace.update'),
    validate({
      body: z.object({
        step: z.enum(STEPS).optional(),
        business: business.optional(),
        brand: brand.optional(),
        skipWebsite: z.boolean().optional(),
      }),
    }),
    async (req, res) => {
      const { ctx } = req;
      const { step, business: b, brand: br, skipWebsite } = req.valid.body;
      const ws = await db('workspaces').where({ id: ctx.workspace.id }).first();
      const ob = parse(ws.onboarding);
      const settings = parse(ws.settings);
      const row = {};
      if (b) {
        if (b.name) row.name = b.name;
        if (b.industry !== undefined) row.industry = b.industry;
        settings.profile = {
          ...settings.profile,
          ...(b.description !== undefined ? { description: b.description } : {}),
          ...(b.phone !== undefined ? { phone: b.phone } : {}),
          ...(b.email !== undefined ? { email: b.email } : {}),
        };
        row.settings = JSON.stringify(settings);
      }
      if (br) {
        const bot = await firstBot(ctx, true);
        const { persona } = botConfig(bot);
        const widget = mergeWidget(bot, {
          ...(br.color ? { color: br.color } : {}),
          ...(br.quickReplies ? { quickReplies: br.quickReplies } : {}),
          ...(br.whatsappNumber !== undefined ? { whatsappNumber: br.whatsappNumber } : {}),
          ...(br.phoneNumber !== undefined ? { phoneNumber: br.phoneNumber } : {}),
        });
        await ctx.repo
          .table('bots')
          .where({ id: bot.id })
          .update({
            widget: JSON.stringify(widget),
            ...(br.greeting
              ? {
                  persona: JSON.stringify({
                    ...parse(bot.persona),
                    greeting: br.greeting || persona.greeting,
                  }),
                }
              : {}),
          });
      }
      if (skipWebsite) ob.completed = [...new Set([...(ob.completed ?? []), 'website_skipped'])];
      if (step) {
        ob.step = step;
        if (step === 'done') ob.completed = [...new Set([...(ob.completed ?? []), 'wizard'])];
      }
      row.onboarding = JSON.stringify(ob);
      await db('workspaces').where({ id: ws.id }).update(row);
      res.json(await state(ctx));
    },
  );
}
