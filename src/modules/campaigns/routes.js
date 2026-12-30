/** Dashboard API: broadcast campaigns and drip sequences. */
import { z } from 'zod';
import { db } from '../../db/knex.js';
import { validate } from '../../middleware/validate.js';
import { requirePermission } from '../../middleware/tenant.js';
import { audit } from '../../lib/audit.js';
import { AppError, notFound } from '../../lib/errors.js';
import { newPublicId } from '../../lib/ids.js';
import * as svc from './service.js';
import { VARIABLES } from './personalize.js';
import { enroll } from './jobs.js';
import { bulkEmail } from './bulk-email.js';
import { rateLimit } from '../../middleware/rateLimit.js';

const ULID = z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/);
const WS = z.object({ ws: ULID });
const CP = z.object({ ws: ULID, campaignId: ULID });
const DP = z.object({ ws: ULID, dripId: ULID });
const json = (v) => (typeof v === 'string' ? JSON.parse(v) : (v ?? null));

const filters = z
  .object({
    q: z.string().max(80),
    lifecycle: z.enum(['visitor', 'lead', 'customer']),
    tags: z.array(ULID).max(20),
    tagMode: z.enum(['any', 'all']),
    scoreMin: z.number().int().min(0).max(100),
    hasEmail: z.boolean(),
    hasPhone: z.boolean(),
    channel: z.enum(['web', 'whatsapp', 'sms', 'telegram', 'messenger', 'instagram', 'voice']),
    lastSeenDays: z.number().int().min(1).max(3650),
    createdAfter: z.string().max(40),
  })
  .partial();
const variant = z.object({
  key: z.enum(['A', 'B']),
  subject: z.string().trim().max(200).nullish(),
  body: z.string().max(1600).nullish(),
  templateId: ULID.nullish(),
  templateVars: z.array(z.string().max(200)).max(10).default([]),
});
const campaignSchema = z.object({
  name: z.string().trim().min(1).max(160),
  channelType: z.enum(['sms', 'whatsapp', 'email']),
  channelId: ULID.nullish(),
  audience: z.object({ segmentId: ULID.nullish(), filters: filters.optional() }).prefault({}),
  variants: z.array(variant).min(1).max(2),
  abSplit: z.number().int().min(0).max(90).default(0),
  throttlePerMinute: z.number().int().min(1).max(10000).default(60),
  respectQuietHours: z.boolean().default(true),
  attributionDays: z.number().int().min(1).max(90).default(7),
  scheduledAt: z.iso.datetime({ offset: true }).nullish(),
});

async function channelIdFor(ws, type, publicId) {
  if (type === 'email' || !publicId) return null;
  const ch = await db('channels')
    .where({ workspace_id: ws.id, public_id: publicId, type })
    .first('id');
  if (!ch)
    throw new AppError('VALIDATION_FAILED', 'Please check the highlighted fields', 422, {
      details: { fields: { channelId: 'Unknown channel' } },
    });
  return ch.id;
}

async function detail(ws, c, withStats = true) {
  return svc.serializeCampaign(
    { ...c, channel_public_id: undefined },
    await svc.variantsOf(c.id),
    withStats ? await svc.stats(c) : null,
  );
}

export function registerCampaignRoutes(r) {
  r.get('/campaigns/meta', requirePermission('workspace.read'), async (req, res) => {
    const ws = req.ctx.workspace;
    const channels = await db('channels')
      .where({ workspace_id: ws.id, status: 'active' })
      .whereIn('type', ['sms', 'whatsapp'])
      .select('public_id', 'type', 'name');
    const templates = await db('wa_templates as t')
      .join('channels as c', 'c.id', 't.channel_id')
      .where({ 't.workspace_id': ws.id, 't.status': 'approved' })
      .select(
        't.public_id',
        't.name',
        't.language',
        't.category',
        't.components',
        'c.public_id as channel_id',
      );
    const segments = await db('segments')
      .where({ workspace_id: ws.id })
      .orderBy('name')
      .select('public_id', 'name');
    res.json({
      channels: channels.map((c) => ({ id: c.public_id, type: c.type, name: c.name })),
      templates: templates.map((t) => ({
        id: t.public_id,
        name: t.name,
        language: t.language,
        category: t.category,
        channelId: t.channel_id,
        body: json(t.components)?.body ?? '',
      })),
      segments: segments.map((s) => ({ id: s.public_id, name: s.name })),
      variables: VARIABLES.map(([k, label]) => ({ key: k, label })),
    });
  });

  // Bulk email (D-215): paste or import addresses, a tag or everyone → one email campaign.
  r.get('/email/bulk/info', requirePermission('campaigns.manage'), async (req, res) => {
    const ws = req.ctx.workspace;
    const { emailAllowance, ownSendingDomain } = await import('./email.js');
    const { getSetting } = await import('../platform/settings.service.js');
    const own = await ownSendingDomain(ws);
    const hasDomain = Boolean(await db('email_domains').where({ workspace_id: ws.id }).first('id'));
    res.json({
      allowance: await emailAllowance(ws),
      sender: own
        ? { address: own.address, own: true }
        : { address: (await getSetting('email')).fromEmail, own: false, hasDomain },
    });
  });
  r.post(
    '/email/bulk',
    requirePermission('campaigns.manage'),
    rateLimit({
      name: 'bulk-email',
      limit: 30,
      windowSec: 600,
      key: (req) => String(req.ctx.workspace.id),
    }),
    validate({
      body: z.object({
        audience: z.enum(['emails', 'tag', 'all']),
        emails: z.string().max(900_000).default(''),
        tagId: z.string().max(40).nullish(),
        subject: z.string().trim().min(1).max(200),
        message: z.string().trim().min(1).max(20_000),
        consent: z.boolean().default(false),
        name: z.string().trim().max(120).nullish(),
        dryRun: z.boolean().default(false),
      }),
    }),
    async (req, res) => {
      const out = await bulkEmail(req.ctx.workspace, {
        ...req.valid.body,
        userId: req.ctx.user.id,
      });
      if (out.campaign)
        await audit(req, 'email.bulk_send', {
          targetType: 'campaign',
          targetId: out.campaign.id,
          meta: { recipients: out.recipients },
        });
      res.status(out.campaign ? 201 : 200).json(out);
    },
  );

  r.get('/campaigns', requirePermission('workspace.read'), async (req, res) => {
    const rows = await req.ctx.repo.table('campaigns').orderBy('id', 'desc').limit(200);
    const out = [];
    for (const c of rows) out.push(svc.serializeCampaign(c, [], await svc.stats(c)));
    res.json({ campaigns: out });
  });
  r.post(
    '/campaigns',
    requirePermission('campaigns.manage'),
    validate({ params: WS, body: campaignSchema }),
    async (req, res) => {
      const ws = req.ctx.workspace;
      const b = req.valid.body;
      const publicId = newPublicId();
      const [id] = await req.ctx.repo.insert('campaigns', {
        public_id: publicId,
        name: b.name,
        channel_type: b.channelType,
        channel_id: await channelIdFor(ws, b.channelType, b.channelId),
        audience: JSON.stringify(b.audience),
        ab_split: b.variants.length > 1 ? b.abSplit || 50 : 0,
        throttle_per_minute: b.throttlePerMinute,
        respect_quiet_hours: b.respectQuietHours,
        attribution_days: b.attributionDays,
        scheduled_at: b.scheduledAt ? new Date(b.scheduledAt) : null,
        created_by: req.ctx.user.id,
      });
      const c = await db('campaigns').where({ id }).first();
      await svc.saveVariants(ws, c, b.variants);
      await audit(req, 'campaign.create', { targetType: 'campaign', targetId: publicId });
      res.status(201).json({ campaign: await detail(ws, c, false) });
    },
  );
  r.get(
    '/campaigns/:campaignId',
    requirePermission('workspace.read'),
    validate({ params: CP }),
    async (req, res) => {
      const c = await svc.getCampaign(req.ctx.repo, req.valid.params.campaignId);
      const ch = c.channel_id
        ? await db('channels').where({ id: c.channel_id }).first('public_id', 'name')
        : null;
      res.json({
        campaign: {
          ...(await detail(req.ctx.workspace, c)),
          channel: ch ? { id: ch.public_id, name: ch.name } : null,
        },
      });
    },
  );
  r.put(
    '/campaigns/:campaignId',
    requirePermission('campaigns.manage'),
    validate({ params: CP, body: campaignSchema }),
    async (req, res) => {
      const ws = req.ctx.workspace;
      const c = await svc.getCampaign(req.ctx.repo, req.valid.params.campaignId);
      if (!['draft', 'scheduled'].includes(c.status))
        throw new AppError(
          'CAMPAIGN_LOCKED',
          'Sent campaigns can’t be edited. Duplicate it instead.',
          409,
        );
      const b = req.valid.body;
      await req.ctx.repo
        .table('campaigns')
        .where({ id: c.id })
        .update({
          name: b.name,
          channel_type: b.channelType,
          channel_id: await channelIdFor(ws, b.channelType, b.channelId),
          audience: JSON.stringify(b.audience),
          ab_split: b.variants.length > 1 ? b.abSplit || 50 : 0,
          throttle_per_minute: b.throttlePerMinute,
          respect_quiet_hours: b.respectQuietHours,
          attribution_days: b.attributionDays,
          scheduled_at: b.scheduledAt ? new Date(b.scheduledAt) : null,
          status: 'draft',
        });
      const fresh = await db('campaigns').where({ id: c.id }).first();
      await svc.saveVariants(ws, fresh, b.variants);
      // A rescheduled campaign drops its pending recipients; they're rebuilt on send.
      await db('campaign_recipients').where({ campaign_id: c.id, status: 'queued' }).delete();
      res.json({ campaign: await detail(ws, fresh, false) });
    },
  );
  r.post(
    '/campaigns/:campaignId/preview',
    requirePermission('workspace.read'),
    validate({ params: CP }),
    async (req, res) => {
      const c = await svc.getCampaign(req.ctx.repo, req.valid.params.campaignId);
      res.json({ preview: await svc.preview(req.ctx.workspace, c) });
    },
  );
  r.post(
    '/campaigns/:campaignId/send',
    requirePermission('campaigns.manage'),
    validate({ params: CP }),
    async (req, res) => {
      const c = await svc.getCampaign(req.ctx.repo, req.valid.params.campaignId);
      const fresh = await svc.launch(req.ctx.workspace, c, { userId: req.ctx.user.id });
      await audit(req, fresh.status === 'scheduled' ? 'campaign.schedule' : 'campaign.send', {
        targetType: 'campaign',
        targetId: c.public_id,
      });
      res.json({ campaign: await detail(req.ctx.workspace, fresh) });
    },
  );
  r.post(
    '/campaigns/:campaignId/:action',
    requirePermission('campaigns.manage'),
    validate({ params: CP.extend({ action: z.enum(['pause', 'resume', 'cancel', 'duplicate']) }) }),
    async (req, res) => {
      const ws = req.ctx.workspace;
      const c = await svc.getCampaign(req.ctx.repo, req.valid.params.campaignId);
      const a = req.valid.params.action;
      if (a === 'duplicate') {
        const pid = newPublicId();
        const [id] = await req.ctx.repo.insert('campaigns', {
          public_id: pid,
          name: `${c.name} (copy)`.slice(0, 160),
          channel_type: c.channel_type,
          channel_id: c.channel_id,
          audience: JSON.stringify(json(c.audience) ?? {}),
          ab_split: c.ab_split,
          throttle_per_minute: c.throttle_per_minute,
          respect_quiet_hours: c.respect_quiet_hours,
          attribution_days: c.attribution_days,
          created_by: req.ctx.user.id,
        });
        const copy = await db('campaigns').where({ id }).first();
        const vs = await svc.variantsOf(c.id);
        await svc.saveVariants(
          ws,
          copy,
          vs.map((v) => ({
            key: v.key,
            subject: v.subject,
            body: v.body,
            templateId: v.template_public_id,
            templateVars: json(v.template_vars) ?? [],
          })),
        );
        return res.status(201).json({ campaign: await detail(ws, copy, false) });
      }
      const next = {
        pause: ['sending', 'paused'],
        resume: ['paused', 'sending'],
        cancel: [null, 'cancelled'],
      }[a];
      if (a === 'cancel' ? ['sent', 'cancelled'].includes(c.status) : c.status !== next[0])
        throw new AppError('BAD_STATUS', `You can’t ${a} a campaign that is ${c.status}.`, 409);
      await req.ctx.repo
        .table('campaigns')
        .where({ id: c.id })
        .update({
          status: next[1],
          ...(a === 'cancel' ? { finished_at: new Date() } : {}),
          ...(a === 'resume' ? { pause_reason: null } : {}),
        });
      if (a === 'cancel')
        await db('campaign_recipients')
          .where({ campaign_id: c.id })
          .whereIn('status', ['queued', 'deferred'])
          .update({ status: 'skipped', skip_reason: 'Campaign cancelled' });
      if (a === 'resume') {
        const { enqueue } = await import('../../jobs/queue.js');
        await enqueue('campaigns.batch', { campaignId: c.id }, { workspaceId: ws.id });
      }
      await audit(req, `campaign.${a}`, { targetType: 'campaign', targetId: c.public_id });
      res.json({ campaign: await detail(ws, await db('campaigns').where({ id: c.id }).first()) });
    },
  );
  r.delete(
    '/campaigns/:campaignId',
    requirePermission('campaigns.manage'),
    validate({ params: CP }),
    async (req, res) => {
      const c = await svc.getCampaign(req.ctx.repo, req.valid.params.campaignId);
      if (!['draft', 'scheduled', 'cancelled'].includes(c.status))
        throw new AppError('CAMPAIGN_LOCKED', 'Sent campaigns are kept for reporting.', 409);
      await req.ctx.repo.table('campaigns').where({ id: c.id }).delete();
      res.json({ ok: true });
    },
  );
  r.get(
    '/campaigns/:campaignId/recipients',
    requirePermission('workspace.read'),
    validate({
      params: CP,
      query: z.object({
        status: z
          .enum([
            'queued',
            'deferred',
            'sent',
            'delivered',
            'read',
            'failed',
            'skipped',
            'clicked',
            'replied',
          ])
          .optional(),
        page: z.coerce.number().int().min(1).max(10000).default(1),
      }),
    }),
    async (req, res) => {
      const c = await svc.getCampaign(req.ctx.repo, req.valid.params.campaignId);
      const { status, page } = req.valid.query;
      const q = () => {
        const qb = db('campaign_recipients as r')
          .join('contacts as c', 'c.id', 'r.contact_id')
          .where('r.campaign_id', c.id);
        if (status === 'clicked') qb.whereNotNull('r.clicked_at');
        else if (status === 'replied') qb.whereNotNull('r.replied_at');
        else if (status) qb.where('r.status', status);
        return qb;
      };
      const [{ n }] = await q().count({ n: '*' });
      const rows = await q()
        .orderBy('r.id')
        .limit(50)
        .offset((page - 1) * 50)
        .select('r.*', 'c.public_id as contact_public_id', 'c.name as contact_name');
      res.json({
        total: Number(n),
        page,
        recipients: rows.map((x) => ({
          contact: { id: x.contact_public_id, name: x.contact_name },
          address: x.address,
          variant: x.variant,
          status: x.status,
          reason: x.skip_reason ?? x.error,
          sentAt: x.sent_at,
          deliveredAt: x.delivered_at,
          readAt: x.read_at,
          clickedAt: x.clicked_at,
          repliedAt: x.replied_at,
          unsubscribedAt: x.unsubscribed_at,
        })),
      });
    },
  );

  // ---------------- drips ----------------
  const stepSchema = z.object({
    delayMinutes: z
      .number()
      .int()
      .min(0)
      .max(60 * 24 * 90),
    subject: z.string().trim().max(200).nullish(),
    body: z.string().max(1600).nullish(),
    templateId: ULID.nullish(),
    templateVars: z.array(z.string().max(200)).max(10).default([]),
  });
  const dripSchema = z.object({
    name: z.string().trim().min(1).max(160),
    trigger: z.enum([
      'contact_created',
      'tag_added',
      'lead_received',
      'order_paid',
      'booking_completed',
    ]),
    triggerValue: ULID.nullish(),
    channelType: z.enum(['sms', 'whatsapp', 'email']),
    channelId: ULID.nullish(),
    stopOnReply: z.boolean().default(true),
    active: z.boolean().default(false),
    steps: z.array(stepSchema).min(1).max(10),
  });
  const serializeDrip = async (s) => {
    const steps = await db('drip_steps as d')
      .leftJoin('wa_templates as t', 't.id', 'd.template_id')
      .where('d.sequence_id', s.id)
      .orderBy('d.position')
      .select('d.*', 't.public_id as template_public_id');
    const counts = await db('drip_enrollments')
      .where({ sequence_id: s.id })
      .groupBy('status')
      .select('status')
      .count({ n: '*' });
    const ch = s.channel_id
      ? await db('channels').where({ id: s.channel_id }).first('public_id')
      : null;
    return {
      id: s.public_id,
      name: s.name,
      trigger: s.trigger,
      triggerValue: s.trigger_value,
      channelType: s.channel_type,
      channelId: ch?.public_id ?? null,
      stopOnReply: Boolean(s.stop_on_reply),
      active: Boolean(s.active),
      steps: steps.map((x) => ({
        delayMinutes: x.delay_minutes,
        subject: x.subject,
        body: x.body,
        templateId: x.template_public_id,
        templateVars: json(x.template_vars) ?? [],
      })),
      enrollments: Object.fromEntries(counts.map((c) => [c.status, Number(c.n)])),
    };
  };
  async function saveDrip(req, s, b) {
    const ws = req.ctx.workspace;
    if (b.channelType === 'whatsapp' && b.steps.some((x) => !x.templateId))
      throw new AppError('VALIDATION_FAILED', 'Please check the highlighted fields', 422, {
        details: { fields: { steps: 'Each WhatsApp step needs an approved template' } },
      });
    if (b.channelType !== 'whatsapp' && b.steps.some((x) => !String(x.body ?? '').trim()))
      throw new AppError('VALIDATION_FAILED', 'Please check the highlighted fields', 422, {
        details: { fields: { steps: 'Write a message for each step' } },
      });
    if (b.trigger === 'tag_added' && !b.triggerValue)
      throw new AppError('VALIDATION_FAILED', 'Please check the highlighted fields', 422, {
        details: { fields: { triggerValue: 'Pick a tag' } },
      });
    const row = {
      name: b.name,
      trigger: b.trigger,
      trigger_value: b.triggerValue ?? null,
      channel_type: b.channelType,
      channel_id: await channelIdFor(ws, b.channelType, b.channelId),
      stop_on_reply: b.stopOnReply,
      active: b.active,
    };
    let id = s?.id;
    if (s) await req.ctx.repo.table('drip_sequences').where({ id }).update(row);
    else [id] = await req.ctx.repo.insert('drip_sequences', { public_id: newPublicId(), ...row });
    await db('drip_steps').where({ sequence_id: id }).delete();
    for (const [i, st] of b.steps.entries()) {
      const t = st.templateId
        ? await db('wa_templates')
            .where({ public_id: st.templateId, workspace_id: ws.id })
            .first('id')
        : null;
      await req.ctx.repo.insert('drip_steps', {
        sequence_id: id,
        position: i,
        delay_minutes: st.delayMinutes,
        subject: st.subject ?? null,
        body: st.body ?? null,
        template_id: t?.id ?? null,
        template_vars: JSON.stringify(st.templateVars ?? []),
      });
    }
    return db('drip_sequences').where({ id }).first();
  }
  const dripBy = async (repo, id) => {
    const s = await repo.table('drip_sequences').where({ public_id: id }).first();
    if (!s) throw notFound('Sequence');
    return s;
  };
  r.get('/drips', requirePermission('workspace.read'), async (req, res) => {
    const rows = await req.ctx.repo.table('drip_sequences').orderBy('id');
    res.json({ drips: await Promise.all(rows.map(serializeDrip)) });
  });
  r.post(
    '/drips',
    requirePermission('campaigns.manage'),
    validate({ params: WS, body: dripSchema }),
    async (req, res) => {
      const s = await saveDrip(req, null, req.valid.body);
      await audit(req, 'drip.create', { targetType: 'drip', targetId: s.public_id });
      res.status(201).json({ drip: await serializeDrip(s) });
    },
  );
  r.get(
    '/drips/:dripId',
    requirePermission('workspace.read'),
    validate({ params: DP }),
    async (req, res) => {
      res.json({ drip: await serializeDrip(await dripBy(req.ctx.repo, req.valid.params.dripId)) });
    },
  );
  r.put(
    '/drips/:dripId',
    requirePermission('campaigns.manage'),
    validate({ params: DP, body: dripSchema }),
    async (req, res) => {
      const s = await saveDrip(
        req,
        await dripBy(req.ctx.repo, req.valid.params.dripId),
        req.valid.body,
      );
      res.json({ drip: await serializeDrip(s) });
    },
  );
  r.delete(
    '/drips/:dripId',
    requirePermission('campaigns.manage'),
    validate({ params: DP }),
    async (req, res) => {
      const s = await dripBy(req.ctx.repo, req.valid.params.dripId);
      await req.ctx.repo.table('drip_sequences').where({ id: s.id }).delete();
      res.json({ ok: true });
    },
  );
  r.post(
    '/drips/:dripId/enroll',
    requirePermission('campaigns.manage'),
    validate({ params: DP, body: z.object({ contactIds: z.array(ULID).min(1).max(500) }) }),
    async (req, res) => {
      const s = await dripBy(req.ctx.repo, req.valid.params.dripId);
      const ids = await req.ctx.repo
        .table('contacts')
        .whereIn('public_id', req.valid.body.contactIds)
        .whereNull('deleted_at')
        .pluck('id');
      let n = 0;
      for (const id of ids) if (await enroll(s, id)) n++;
      res.json({ enrolled: n });
    },
  );
}
