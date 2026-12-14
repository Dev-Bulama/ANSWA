/**
 * Phase 11 tenant routes: analytics (+ CSV/PDF), developer API keys, help centre (articles, tickets)
 * and feature waitlists. Registered on the tenant router so the isolation manifest sees them.
 */
import { z } from 'zod';
import { validate } from '../../middleware/validate.js';
import { requirePermission } from '../../middleware/tenant.js';
import { rateLimit } from '../../middleware/rateLimit.js';
import { audit } from '../../lib/audit.js';
import { brandName, getSetting } from '../platform/settings.service.js';
import * as analytics from './service.js';
import { analyticsPdf } from './pdf.js';
import { earningsOverview } from './earnings.js';
import { SCOPES, createKey, listKeys, revokeKey } from '../developer/keys.js';
import { ARTICLES, CATEGORIES as HELP_CATEGORIES, brandArticle } from '../help/articles.js';
import * as help from '../help/service.js';
import { supportBot } from '../help/ai.js';

const ULID = z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/);
const WS = z.object({ ws: ULID });
const RANGE = z.object({
  range: z.enum(['7d', '30d', '90d']).default('30d'),
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
});
const READ = requirePermission('analytics.read');

export function registerAnalyticsRoutes(r) {
  // ---------------- analytics ----------------
  r.get('/analytics', READ, validate({ params: WS, query: RANGE }), async (req, res) => {
    const [overview, questions] = await Promise.all([
      analytics.overview(req.ctx.workspace, req.valid.query),
      analytics.questions(req.ctx.workspace, req.valid.query),
    ]);
    res.json({ overview, questions, digest: analytics.digestSettings(req.ctx.workspace) });
  });
  r.get('/analytics/earnings', READ, validate({ params: WS }), async (req, res) => {
    res.json(await earningsOverview(req.ctx.workspace));
  });
  r.get('/analytics/export.csv', READ, validate({ params: WS, query: RANGE }), async (req, res) => {
    const { rows } = await analytics.dailyRows(req.ctx.workspace, req.valid.query);
    res
      .type('text/csv')
      .attachment(`analytics-${new Date().toISOString().slice(0, 10)}.csv`)
      .send(analytics.toCsv(rows));
  });
  r.get(
    '/analytics/report.pdf',
    READ,
    rateLimit({ name: 'analytics-pdf', limit: 20, windowSec: 600 }),
    validate({ params: WS, query: RANGE }),
    async (req, res) => {
      const [overview, questions] = await Promise.all([
        analytics.overview(req.ctx.workspace, req.valid.query),
        analytics.questions(req.ctx.workspace, req.valid.query),
      ]);
      const pdf = await analyticsPdf({
        business: req.ctx.workspace.name,
        brand: await brandName(),
        overview,
        questions,
      });
      res
        .type('application/pdf')
        .attachment(`report-${new Date().toISOString().slice(0, 10)}.pdf`)
        .send(pdf);
    },
  );
  r.put(
    '/analytics/digest',
    requirePermission('settings.manage'),
    validate({
      params: WS,
      body: z.object({ weeklyDigest: z.boolean(), monthlyReport: z.boolean() }).partial(),
    }),
    async (req, res) => {
      res.json({ digest: await analytics.setDigestSettings(req.ctx.workspace, req.valid.body) });
    },
  );

  // ---------------- developer API keys ----------------
  const KEYS = requirePermission('settings.manage');
  r.get('/developer/keys', KEYS, validate({ params: WS }), async (req, res) => {
    res.json({
      keys: await listKeys(req.ctx.repo),
      scopes: Object.entries(SCOPES).map(([key, label]) => ({ key, label })),
    });
  });
  r.post(
    '/developer/keys',
    KEYS,
    rateLimit({ name: 'api-key-create', limit: 20, windowSec: 3600 }),
    validate({
      params: WS,
      body: z.object({
        name: z.string().trim().min(1, 'Give the key a name').max(80),
        scopes: z.array(z.enum(Object.keys(SCOPES))).min(1, 'Pick at least one permission'),
      }),
    }),
    async (req, res) => {
      const out = await createKey(req.ctx.repo, req.valid.body, req.ctx.user.id);
      await audit(req, 'api_key.created', { targetType: 'api_key', targetId: out.key.id });
      res.status(201).json(out);
    },
  );
  r.delete(
    '/developer/keys/:keyId',
    KEYS,
    validate({ params: WS.extend({ keyId: ULID }) }),
    async (req, res) => {
      await revokeKey(req.ctx.repo, req.valid.params.keyId);
      await audit(req, 'api_key.revoked', {
        targetType: 'api_key',
        targetId: req.valid.params.keyId,
      });
      res.json({ keys: await listKeys(req.ctx.repo) });
    },
  );

  // ---------------- help centre ----------------
  r.get('/help/articles', validate({ params: WS }), async (req, res) => {
    const [brand, cfg, sb] = await Promise.all([brandName(), getSetting('help'), supportBot()]);
    // Dogfooding: the platform's own assistant (Site chat bot, else the built-in one) answers in Help.
    const bot = sb?.bot ?? null;
    res.json({
      categories: HELP_CATEGORIES.map(([key, label]) => ({ key, label })),
      articles: ARTICLES.map((a) => ({
        ...brandArticle(a, brand),
        videoUrl: (a.video && cfg?.videos?.[a.video]) || null,
      })),
      ticketsEnabled: cfg?.ticketsEnabled !== false,
      supportEmail: cfg?.supportEmail || null,
      supportChatUrl: bot ? `/c/${bot.slug}` : null,
    });
  });
  r.get('/help/tickets', validate({ params: WS }), async (req, res) => {
    res.json({ tickets: await help.listTickets(req.ctx.repo) });
  });
  r.post(
    '/help/tickets',
    rateLimit({ name: 'ticket-open', limit: 10, windowSec: 3600 }),
    validate({
      params: WS,
      body: z.object({
        subject: z.string().trim().min(3, 'Add a short subject').max(200),
        category: z.enum(help.CATEGORIES).default('question'),
        body: z.string().trim().min(10, 'Tell us a bit more (at least 10 characters)').max(8000),
        page: z.string().trim().max(300).nullish(),
        priority: z.enum(['normal', 'high']).default('normal'),
      }),
    }),
    async (req, res) => {
      res.status(201).json({ ticket: await help.openTicket(req.ctx, req.valid.body) });
    },
  );
  r.get(
    '/help/tickets/:ticketId',
    validate({ params: WS.extend({ ticketId: ULID }) }),
    async (req, res) => {
      res.json({ ticket: await help.getTicket(req.ctx.repo, req.valid.params.ticketId) });
    },
  );
  r.post(
    '/help/tickets/:ticketId/replies',
    rateLimit({ name: 'ticket-reply', limit: 60, windowSec: 3600 }),
    validate({
      params: WS.extend({ ticketId: ULID }),
      body: z.object({ body: z.string().trim().min(1).max(8000) }),
    }),
    async (req, res) => {
      res.json({
        ticket: await help.replyAsCustomer(req.ctx, req.valid.params.ticketId, req.valid.body.body),
      });
    },
  );

  r.post(
    '/help/tickets/:ticketId/escalate',
    rateLimit({ name: 'ticket-reply', limit: 60, windowSec: 3600 }),
    validate({ params: WS.extend({ ticketId: ULID }) }),
    async (req, res) => {
      res.json({ ticket: await help.escalateByCustomer(req.ctx, req.valid.params.ticketId) });
    },
  );
  r.post(
    '/help/tickets/:ticketId/solve',
    validate({ params: WS.extend({ ticketId: ULID }) }),
    async (req, res) => {
      res.json({ ticket: await help.solveByCustomer(req.ctx, req.valid.params.ticketId) });
    },
  );

  // ---------------- waitlists (Domains & Hosting) ----------------
  r.get(
    '/waitlist/:feature',
    validate({ params: WS.extend({ feature: z.enum(Object.keys(help.WAITLIST_FEATURES)) }) }),
    async (req, res) => {
      const cfg = await getSetting(req.valid.params.feature);
      res.json({
        joined: await help.onWaitlist(req.valid.params.feature, req.ctx.workspace.id),
        message: cfg?.launchMessage ?? null,
      });
    },
  );
  r.post(
    '/waitlist/:feature',
    rateLimit({ name: 'waitlist', limit: 10, windowSec: 3600 }),
    validate({
      params: WS.extend({ feature: z.enum(Object.keys(help.WAITLIST_FEATURES)) }),
      body: z.object({ note: z.string().trim().max(500).nullish() }),
    }),
    async (req, res) => {
      res.json(
        await help.joinWaitlist({
          feature: req.valid.params.feature,
          workspaceId: req.ctx.workspace.id,
          user: req.ctx.user,
          note: req.valid.body.note ?? null,
        }),
      );
    },
  );
}
