/** Growth Agent API for a workspace (D-100): settings, pause/resume, prospects, approvals. */
import { suggestPlaces } from './places.js';
import {
  DRAFT_KINDS,
  addFunding,
  addSchema,
  draftFor,
  fundingAllowed,
  fundingProfile,
  listFunding,
  profileSchema,
  saveProfile,
  startFundingSearch,
  updateFunding,
  updateSchema,
  STATUSES as FUNDING_STATUSES,
} from './funding.js';
import {
  actionSchema,
  outreachAction,
  outreachSchema,
  outreachSettings,
  outreachView,
  saveOutreach,
} from './funding-outreach.js';
import {
  approveTemplates,
  getTemplates,
  previewSchema,
  previewTemplates,
  saveTemplates,
  templatesSchema,
} from './templates.js';
import { z } from 'zod';
import { db } from '../../db/knex.js';
import { validate } from '../../middleware/validate.js';
import { requirePermission } from '../../middleware/tenant.js';
import { audit as auditLog } from '../../lib/audit.js';
import { enqueue } from '../../jobs/queue.js';
import { CATEGORIES } from './catalog.js';
import { suggestSetup } from './suggest.js';
import { planSearch } from './plan.js';
import { PLATFORMS, draftReply, listPosts, updatePost } from './posts.js';
import {
  MAX_TRACKS,
  createTrack,
  deleteTrack,
  isArtist,
  listTracks,
  trackSchema,
  updateTrack,
  uploadTrackFile,
} from './music.js';
import express from 'express';
import { searchReady } from '../../adapters/prospects/index.js';
import {
  addManualProspects,
  assertProspectRoom,
  approveMessage,
  discardMessage,
  editMessage,
  getAgent,
  listMessages,
  listProspects,
  pause,
  resume,
  runAgent,
  sendQueue,
  planAllowance,
  sendingWindow,
  serializeAgent,
  serializeProspect,
  settingsOf,
  settingsSchema,
  stats,
  updateProspect,
  refreshIcp,
  updateSettings,
} from './service.js';

const ULID = z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/);
const WS = z.object({ ws: ULID });
const MANAGE = requirePermission('campaigns.manage');
const STATUSES = [
  'found',
  'qualified',
  'contacting',
  'responded',
  'replied',
  'clicked',
  'signed_up',
  'converted',
  'unsubscribed',
  'bounced',
  'finished',
  'skipped',
];

async function overview(ws) {
  const agent = await getAgent(ws);
  const addresses = await db('email_addresses as a')
    .join('email_domains as d', 'd.id', 'a.domain_id')
    .where('a.workspace_id', ws.id)
    .whereNull('a.deleted_at')
    .whereNot('a.kind', 'personal')
    .leftJoin('email_mailbox_connections as c', 'c.address_id', 'a.id')
    .select('a.public_id', 'a.local_part', 'd.domain', 'd.sending_verified_at', 'c.id as conn_id');
  const win = sendingWindow(ws.timezone, new Date(), settingsOf(agent).sendHours);
  return {
    agent: await serializeAgent(agent),
    stats: await stats(agent),
    sending: { open: win.open, nextAt: win.nextAt, timezone: win.timezone },
    queue: await sendQueue(agent),
    plan: await planAllowance(ws),
    templates: await getTemplates(ws),
    // D-172: the Music tab only shows for artists and music producers.
    artist: await isArtist(ws, settingsOf(agent)),
    // D-211: the Funding tab only shows for NGOs and charities.
    ngo: fundingAllowed(ws),
    searchReady: await searchReady(),
    platforms: Object.entries(PLATFORMS).map(([key, p]) => ({ key, label: p.label })),
    addresses: addresses.map((a) => ({
      id: a.public_id,
      address: `${a.local_part}@${a.domain}`,
      ready: Boolean(a.sending_verified_at || a.conn_id),
    })),
  };
}

export function registerGrowthRoutes(r) {
  r.get('/growth/categories', MANAGE, validate({ params: WS }), (req, res) => {
    res.json({ categories: CATEGORIES.map(({ key, label }) => ({ key, label })) });
  });

  // "Write with AI": a draft offer, ideal customer and categories the owner can edit.
  r.post(
    '/growth/suggest',
    MANAGE,
    validate({
      params: WS,
      body: z.object({
        offer: z.string().max(600).optional(),
        idealCustomer: z.string().max(400).optional(),
      }),
    }),
    async (req, res) => {
      res.json({ suggestion: await suggestSetup(req.ctx.workspace, req.valid.body) });
    },
  );

  // D-165: "Describe who you want" → suggested settings (nothing saved until the owner presses Save).
  r.post(
    '/growth/plan',
    MANAGE,
    validate({ params: WS, body: z.object({ text: z.string().trim().min(10).max(1500) }) }),
    async (req, res) => {
      res.json({ plan: await planSearch(req.ctx.workspace, req.valid.body.text) });
    },
  );

  // D-196: "Suggest places": cities for "Where to look" (AI, else a built-in list) + fixes for wrong entries.
  r.post(
    '/growth/places/suggest',
    MANAGE,
    validate({
      params: WS,
      body: z.object({
        area: z.string().trim().max(200).default(''),
        count: z.coerce.number().int().min(1).max(40).default(15),
        existing: z.array(z.string().trim().max(160)).max(100).default([]),
        service: z.string().trim().max(200).default(''),
        categories: z.array(z.string().max(40)).max(20).default([]),
      }),
    }),
    async (req, res) => res.json(await suggestPlaces(req.ctx.workspace, req.valid.body)),
  );

  // D-165: re-read the business (products, services, knowledge) and rebuild who buys from it.
  // D-206: the business's own emails (Pro and up), previewed and approved before the agent uses them.
  r.get('/growth/templates', MANAGE, validate({ params: WS }), async (req, res) => {
    res.json(await getTemplates(req.ctx.workspace));
  });
  r.put(
    '/growth/templates',
    MANAGE,
    validate({ params: WS, body: templatesSchema }),
    async (req, res) => {
      const out = await saveTemplates(req.ctx.workspace, req.valid.body);
      await auditLog(req, 'growth.templates.save', { targetType: 'growth_agent' });
      res.json(out);
    },
  );
  r.post(
    '/growth/templates/preview',
    MANAGE,
    validate({ params: WS, body: previewSchema }),
    async (req, res) => res.json(await previewTemplates(req.ctx.workspace, req.valid.body)),
  );
  r.post('/growth/templates/approve', MANAGE, validate({ params: WS }), async (req, res) => {
    const out = await approveTemplates(req.ctx.workspace, req.ctx.user?.id);
    await auditLog(req, 'growth.templates.approve', { targetType: 'growth_agent' });
    res.json(out);
  });

  r.post('/growth/icp', MANAGE, validate({ params: WS }), async (req, res) => {
    res.json({ icp: await refreshIcp(req.ctx.workspace) });
  });

  r.get('/growth', MANAGE, validate({ params: WS }), async (req, res) => {
    res.json(await overview(req.ctx.workspace));
  });

  r.put('/growth', MANAGE, validate({ params: WS, body: settingsSchema }), async (req, res) => {
    await updateSettings(req.ctx.workspace, req.valid.body);
    await auditLog(req, 'growth.settings', { targetType: 'growth_agent' });
    res.json(await overview(req.ctx.workspace));
  });

  r.post('/growth/resume', MANAGE, validate({ params: WS }), async (req, res) => {
    await resume(req.ctx.workspace);
    await auditLog(req, 'growth.resume', { targetType: 'growth_agent' });
    res.json(await overview(req.ctx.workspace));
  });

  r.post('/growth/pause', MANAGE, validate({ params: WS }), async (req, res) => {
    await pause(req.ctx.workspace, 'Paused by you');
    await auditLog(req, 'growth.pause', { targetType: 'growth_agent' });
    res.json(await overview(req.ctx.workspace));
  });

  // Write to the prospects that are due now, even outside business hours (daily caps still apply).
  r.post('/growth/send-now', MANAGE, validate({ params: WS }), async (req, res) => {
    const ws = req.ctx.workspace;
    let agent = await getAgent(ws);
    if (agent.status !== 'running') await resume(ws);
    agent = await getAgent(ws);
    const result = await runAgent(agent, { ignoreHours: true, batch: 25 });
    await auditLog(req, 'growth.send_now', { targetType: 'growth_agent', meta: result });
    // Only a sending problem from this run: a place search that failed earlier is not about sending.
    res.json({ result, error: result.error ?? null, ...(await overview(ws)) });
  });

  // Look for new businesses now instead of waiting for the next daily run.
  r.post('/growth/discover', MANAGE, validate({ params: WS }), async (req, res) => {
    const ws = req.ctx.workspace;
    const agent = await getAgent(ws);
    await assertProspectRoom(ws);
    if (agent.status !== 'running') await resume(ws);
    await db('growth_agents').where({ id: agent.id }).update({ next_discovery_at: new Date() });
    await enqueue(
      'growth.discover',
      { agentId: agent.id },
      {
        workspaceId: ws.id,
        uniqueKey: `growth.discover:${agent.id}:manual:${Math.floor(Date.now() / 300_000)}`,
      },
    );
    res.json({ ok: true });
  });

  r.get(
    '/growth/prospects',
    MANAGE,
    validate({
      params: WS,
      query: z.object({
        status: z.enum(STATUSES).optional(),
        temperature: z.enum(['hot', 'warm', 'cold', 'unqualified']).optional(),
        party: z.enum(['individual', 'business']).optional(),
        q: z.string().trim().max(100).optional(),
        page: z.coerce.number().int().min(1).max(1000).optional(),
      }),
    }),
    async (req, res) => {
      res.json(await listProspects(req.ctx.workspace, req.valid.query));
    },
  );

  // The user's own contacts: typed, pasted or imported (CSV/TSV), with emails and/or phone numbers (D-151).
  r.post(
    '/growth/prospects',
    MANAGE,
    validate({
      params: WS,
      body: z.object({
        text: z.string().max(500_000),
        category: z
          .enum(CATEGORIES.map((c) => c.key))
          .nullable()
          .optional(),
      }),
    }),
    async (req, res) => {
      const r = await addManualProspects(req.ctx.workspace, req.valid.body);
      await auditLog(req, 'growth.prospects.add', {
        targetType: 'growth_agent',
        meta: { added: r.added, duplicates: r.duplicates, phoneOnly: r.phoneOnly },
      });
      res.status(201).json(r);
    },
  );

  r.patch(
    '/growth/prospects/:prospectId',
    MANAGE,
    validate({
      params: z.object({ ws: ULID, prospectId: ULID }),
      body: z.object({
        action: z.enum([
          'exclude',
          'converted',
          'stop',
          'resume',
          'meeting',
          'negotiating',
          'lost',
          'reopen',
        ]),
      }),
    }),
    async (req, res) => {
      const p = await updateProspect(
        req.ctx.workspace,
        req.valid.params.prospectId,
        req.valid.body,
      );
      res.json({ prospect: serializeProspect(p) });
    },
  );

  r.get(
    '/growth/messages',
    MANAGE,
    validate({
      params: WS,
      query: z.object({ status: z.enum(['pending_approval', 'sent', 'failed']).optional() }),
    }),
    async (req, res) => {
      res.json({ messages: await listMessages(req.ctx.workspace, req.valid.query) });
    },
  );

  const MSG = z.object({ ws: ULID, messageId: ULID });
  const EDIT = z.object({
    subject: z.string().trim().min(2).max(200).optional(),
    body: z.string().trim().min(10).max(4000).optional(),
  });

  r.patch(
    '/growth/messages/:messageId',
    MANAGE,
    validate({ params: MSG, body: EDIT }),
    async (req, res) => {
      const m = await editMessage(req.ctx.workspace, req.valid.params.messageId, req.valid.body);
      res.json({ ok: true, id: m.public_id });
    },
  );

  r.post(
    '/growth/messages/:messageId/approve',
    MANAGE,
    validate({ params: MSG, body: EDIT.optional() }),
    async (req, res) => {
      await approveMessage(req.ctx.workspace, req.valid.params.messageId, req.valid.body ?? {});
      res.json({ ok: true });
    },
  );

  // D-171: buyer posts (people publicly asking for what we sell).
  const POST = z.object({ ws: ULID, buyerPostId: ULID });
  r.get(
    '/growth/posts',
    MANAGE,
    validate({
      params: WS,
      query: z.object({
        status: z.enum(['new', 'replied', 'won', 'dismissed']).optional(),
        page: z.coerce.number().int().min(1).max(200).optional(),
      }),
    }),
    async (req, res) => {
      res.json(await listPosts(req.ctx.workspace, req.valid.query));
    },
  );
  r.patch(
    '/growth/posts/:buyerPostId',
    MANAGE,
    validate({
      params: POST,
      body: z.object({ status: z.enum(['new', 'replied', 'won', 'dismissed']) }),
    }),
    async (req, res) => {
      res.json({
        post: await updatePost(req.ctx.workspace, req.valid.params.buyerPostId, req.valid.body),
      });
    },
  );
  r.post(
    '/growth/posts/:buyerPostId/reply',
    MANAGE,
    validate({ params: POST }),
    async (req, res) => {
      res.json(await draftReply(req.ctx.workspace, req.valid.params.buyerPostId));
    },
  );

  // D-211: Funding Finder (NGOs and charities only).
  const FUND = z.object({ ws: ULID, opportunityId: ULID });
  r.get(
    '/growth/funding',
    MANAGE,
    validate({
      params: WS,
      query: z.object({
        status: z.enum(['open', 'all', ...FUNDING_STATUSES]).default('open'),
        kind: z.enum(['call', 'funder']).optional(),
      }),
    }),
    async (req, res) => {
      const ws = req.ctx.workspace;
      const list = await listFunding(ws, req.valid.query);
      res.json({
        ...list,
        profile: await fundingProfile(ws),
        searchReady: await searchReady(),
        outreachOn: (await outreachSettings(ws)).enabled,
      });
    },
  );
  r.put(
    '/growth/funding/profile',
    MANAGE,
    validate({ params: WS, body: profileSchema }),
    async (req, res) => {
      res.json({ profile: await saveProfile(req.ctx.workspace, req.valid.body) });
    },
  );
  r.post('/growth/funding/search', MANAGE, validate({ params: WS }), async (req, res) => {
    res.json(await startFundingSearch(req.ctx.workspace));
  });
  r.post('/growth/funding', MANAGE, validate({ params: WS, body: addSchema }), async (req, res) => {
    res.status(201).json({ opportunity: await addFunding(req.ctx.workspace, req.valid.body) });
  });
  r.get('/growth/funding/outreach', MANAGE, validate({ params: WS }), async (req, res) => {
    res.json(await outreachView(req.ctx.workspace));
  });
  r.put(
    '/growth/funding/outreach',
    MANAGE,
    validate({ params: WS, body: outreachSchema }),
    async (req, res) => {
      res.json(await saveOutreach(req.ctx.workspace, req.valid.body));
    },
  );
  r.post(
    '/growth/funding/:opportunityId/outreach',
    MANAGE,
    validate({ params: FUND, body: actionSchema }),
    async (req, res) => {
      await outreachAction(req.ctx.workspace, req.valid.params.opportunityId, req.valid.body);
      res.json({ ok: true });
    },
  );
  r.patch(
    '/growth/funding/:opportunityId',
    MANAGE,
    validate({ params: FUND, body: updateSchema }),
    async (req, res) => {
      res.json({
        opportunity: await updateFunding(
          req.ctx.workspace,
          req.valid.params.opportunityId,
          req.valid.body,
        ),
      });
    },
  );
  r.post(
    '/growth/funding/:opportunityId/draft',
    MANAGE,
    validate({
      params: FUND,
      body: z.object({ kind: z.enum(Object.keys(DRAFT_KINDS)).default('concept') }),
    }),
    async (req, res) => {
      res.json(
        await draftFor(req.ctx.workspace, req.valid.params.opportunityId, req.valid.body.kind),
      );
    },
  );

  // D-172: artists' songs (preview page linked from the emails).
  const TRACK = z.object({ ws: ULID, trackId: ULID });
  r.get('/growth/tracks', MANAGE, validate({ params: WS }), async (req, res) => {
    res.json({ tracks: await listTracks(req.ctx.workspace), max: MAX_TRACKS });
  });
  r.post(
    '/growth/tracks',
    MANAGE,
    validate({ params: WS, body: trackSchema }),
    async (req, res) => {
      res.status(201).json({ track: await createTrack(req.ctx.workspace, req.valid.body) });
    },
  );
  r.patch(
    '/growth/tracks/:trackId',
    MANAGE,
    validate({ params: TRACK, body: trackSchema.partial() }),
    async (req, res) => {
      res.json({
        track: await updateTrack(req.ctx.workspace, req.valid.params.trackId, req.valid.body),
      });
    },
  );
  r.delete('/growth/tracks/:trackId', MANAGE, validate({ params: TRACK }), async (req, res) => {
    await deleteTrack(req.ctx.workspace, req.valid.params.trackId);
    res.json({ ok: true });
  });
  r.put(
    '/growth/tracks/:trackId/:kind',
    MANAGE,
    express.raw({ type: () => true, limit: '31mb' }),
    validate({
      params: z.object({ ws: ULID, trackId: ULID, kind: z.enum(['preview', 'song', 'cover']) }),
    }),
    async (req, res) => {
      const track = await uploadTrackFile(
        req.ctx.workspace,
        req.ctx.user,
        req.valid.params.trackId,
        req.valid.params.kind,
        { buffer: req.body, filename: String(req.get('x-filename') ?? '').slice(0, 200) },
      );
      res.json({ track });
    },
  );

  r.post(
    '/growth/messages/:messageId/discard',
    MANAGE,
    validate({ params: MSG }),
    async (req, res) => {
      await discardMessage(req.ctx.workspace, req.valid.params.messageId);
      res.json({ ok: true });
    },
  );
}
