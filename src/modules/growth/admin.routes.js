/**
 * Admin → Growth Agent (D-100): platform switches (global pause, limits, sources), every workspace's agent
 * with its numbers and a staff-only pause, and the house workspace that markets the platform itself.
 */
import { z } from 'zod';
import { db } from '../../db/knex.js';
import { requirePlatform } from '../../middleware/auth.js';
import { validate } from '../../middleware/validate.js';
import { audit } from '../../lib/audit.js';
import { notFound } from '../../lib/errors.js';
import { getSetting, setSetting, setSecret, secretStatuses } from '../platform/settings.service.js';
import { pause, stats } from './service.js';
import * as leads from './review-leads.js';

const ULID = z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/);
const COUNTRY = z.string().regex(/^[A-Z]{2}$/);

const SETTINGS = z.object({
  enabled: z.boolean().optional(),
  globalPaused: z.boolean().optional(),
  houseWorkspaceId: ULID.nullable().optional(),
  dailyCap: z.coerce.number().int().min(1).max(500).optional(),
  discoveryBatch: z.coerce.number().int().min(1).max(200).optional(),
  discoveryEveryHours: z.coerce.number().int().min(1).max(720).optional(),
  minFitScore: z.coerce.number().int().min(0).max(100).optional(),
  minLeadScore: z.coerce.number().int().min(0).max(100).optional(),
  scoreWeights: z
    .object({
      relevance: z.coerce.number().min(0).max(100),
      need: z.coerce.number().min(0).max(100),
      intent: z.coerce.number().min(0).max(100),
      access: z.coerce.number().min(0).max(100),
      fit: z.coerce.number().min(0).max(100),
      contact: z.coerce.number().min(0).max(100),
    })
    .optional(),
  intentSearch: z
    .object({ enabled: z.boolean(), perPlace: z.coerce.number().int().min(1).max(20) })
    .optional(),
  visibilityBait: z.boolean().optional(),
  maxSteps: z.coerce.number().int().min(1).max(4).optional(),
  stepDays: z.array(z.coerce.number().int().min(0).max(60)).length(4).optional(),
  blockedCountries: z.array(COUNTRY).max(100).optional(),
  publishedCountries: z
    .partialRecord(COUNTRY, z.enum(['published', 'corporate', 'off']))
    .optional(),
  brave: z.object({ enabled: z.boolean() }).optional(),
  braveApiKey: z.string().trim().max(200).optional(),
  google: z.object({ enabled: z.boolean() }).optional(),
  googleApiKey: z.string().trim().max(200).optional(),
});

async function overview() {
  const cfg = await getSetting('growth');
  const rows = await db('growth_agents as a')
    .join('workspaces as w', 'w.id', 'a.workspace_id')
    .orderBy('a.updated_at', 'desc')
    .limit(200)
    .select('a.*', 'w.name as workspace', 'w.public_id as workspace_public_id');
  const agents = [];
  for (const a of rows) {
    const s = await stats(a);
    agents.push({
      id: a.public_id,
      workspace: a.workspace,
      workspaceId: a.workspace_public_id,
      status: a.status,
      adminPaused: Boolean(a.admin_paused),
      pauseReason: a.pause_reason,
      lastError: a.last_error,
      house: a.workspace_public_id === cfg.houseWorkspaceId,
      stats: {
        found: s.found,
        emailsSent: s.emailsSent,
        emailsThisWeek: s.emailsThisWeek,
        responded: s.responded,
        responseRate: s.responseRate,
      },
    });
  }
  const house = cfg.houseWorkspaceId
    ? await db('workspaces').where({ public_id: cfg.houseWorkspaceId }).first('public_id', 'name')
    : null;
  const secrets = await secretStatuses('growth.');
  return {
    settings: cfg,
    braveKeySet: Boolean(secrets['growth.brave.apiKey']?.masked),
    googleKeySet: Boolean(secrets['growth.google.apiKey']?.masked),
    house: house ? { id: house.public_id, name: house.name } : null,
    agents,
  };
}

export function registerAdminGrowthRoutes(r) {
  r.get('/growth', requirePlatform('admin.settings.read'), async (req, res) => {
    res.json(await overview());
  });

  r.put(
    '/growth',
    requirePlatform('admin.settings.write'),
    validate({ body: SETTINGS }),
    async (req, res) => {
      const { braveApiKey, googleApiKey, ...rest } = req.valid.body;
      if (
        rest.houseWorkspaceId &&
        !(await db('workspaces').where({ public_id: rest.houseWorkspaceId }).first('id'))
      )
        throw notFound('Workspace');
      if (Object.keys(rest).length) await setSetting('growth', rest, req.ctx.user.id);
      if (braveApiKey !== undefined)
        await setSecret('growth.brave.apiKey', braveApiKey, req.ctx.user.id);
      if (googleApiKey !== undefined)
        await setSecret('growth.google.apiKey', googleApiKey, req.ctx.user.id);
      await audit(req, 'admin.growth.settings', {
        targetType: 'platform_settings',
        targetId: 'growth',
        meta: { keys: Object.keys(req.valid.body).filter((k) => !/ApiKey$/.test(k)) },
      });
      res.json(await overview());
    },
  );

  // ---- Review leads (D-187) ----
  r.get(
    '/growth/review-leads',
    requirePlatform('admin.settings.read'),
    validate({
      query: z.object({
        status: z.enum(['new', 'emailed', 'skipped']).optional(),
        q: z.string().trim().max(100).optional(),
      }),
    }),
    async (req, res) => res.json(await leads.listLeads(req.valid.query)),
  );
  r.post(
    '/growth/review-leads/search',
    requirePlatform('admin.settings.write'),
    validate({
      body: z.object({
        query: z.string().trim().min(3).max(200),
        maxRating: z.number().min(1).max(5).default(3.9),
        minReviews: z.number().int().min(0).max(10000).default(5),
      }),
    }),
    async (req, res) => {
      const out = await leads.searchLeads(req.valid.body);
      await audit(req, 'admin.growth.review_leads.search', {
        targetType: 'review_leads',
        targetId: 'search',
        meta: { query: req.valid.body.query, found: out.leads.length },
      });
      res.json(out);
    },
  );
  r.get(
    '/growth/review-leads/:leadId/draft',
    requirePlatform('admin.settings.write'),
    validate({ params: z.object({ leadId: ULID }) }),
    async (req, res) =>
      res.json(await leads.draftEmail(await leads.leadFor(req.valid.params.leadId))),
  );
  r.post(
    '/growth/review-leads/:leadId/send',
    requirePlatform('admin.settings.write'),
    validate({
      params: z.object({ leadId: ULID }),
      body: z.object({
        subject: z.string().trim().min(3).max(200),
        body: z.string().trim().min(20).max(5000),
        email: z.email().trim().max(254).nullish(),
      }),
    }),
    async (req, res) => {
      const lead = await leads.emailLead(req.valid.params.leadId, req.valid.body);
      await audit(req, 'admin.growth.review_leads.send', {
        targetType: 'review_lead',
        targetId: req.valid.params.leadId,
      });
      res.json({ lead });
    },
  );
  r.post(
    '/growth/review-leads/:leadId/:action',
    requirePlatform('admin.settings.write'),
    validate({
      params: z.object({ leadId: ULID, action: z.enum(['skip', 'restore', 'find-email']) }),
    }),
    async (req, res) => {
      const { leadId, action } = req.valid.params;
      const lead =
        action === 'find-email'
          ? await leads.recheckEmail(leadId)
          : await leads.setLeadStatus(leadId, action === 'skip' ? 'skipped' : 'new');
      res.json({ lead });
    },
  );

  r.post(
    '/growth/agents/:agentId/:action',
    requirePlatform('admin.settings.write'),
    validate({ params: z.object({ agentId: ULID, action: z.enum(['pause', 'resume']) }) }),
    async (req, res) => {
      const { agentId, action } = req.valid.params;
      const agent = await db('growth_agents').where({ public_id: agentId }).first();
      if (!agent) throw notFound('Agent');
      if (action === 'pause') {
        await db('growth_agents').where({ id: agent.id }).update({ admin_paused: true });
        await pause(agent, 'Paused by the platform team');
      } else {
        // Lifting the staff pause leaves the agent paused: its owner resumes it when ready.
        await db('growth_agents')
          .where({ id: agent.id })
          .update({ admin_paused: false, pause_reason: 'Ready to resume' });
      }
      await audit(req, `admin.growth.${action}`, { targetType: 'growth_agent', targetId: agentId });
      res.json(await overview());
    },
  );
}
