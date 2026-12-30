/**
 * Dashboard API for messaging channels (WhatsApp, SMS, Telegram, Messenger,
 * Instagram), WhatsApp templates, US SMS registration and the fee estimator.
 * Registered on the tenant router (/api/w/:ws/...).
 */
import { z } from 'zod';
import { validate } from '../../middleware/validate.js';
import { requirePermission } from '../../middleware/tenant.js';
import { rateLimit } from '../../middleware/rateLimit.js';
import { audit } from '../../lib/audit.js';
import { AppError, notFound } from '../../lib/errors.js';
import { getBot } from '../bots/service.js';
import { getConversation } from '../inbox/service.js';
import * as svc from './channels.service.js';
import * as partner from './gupshup-partner.js';
import * as platformSms from './platform-sms.js';
import * as smsCredits from './sms-credits.js';
import { bulkSms, growthNumbers } from './bulk-sms.js';
import * as agent from './sms-agent.js';
import express from 'express';
import * as tpl from './templates.js';
import * as reg from './sms-registration.js';
import { catalogInfo, setChannelCatalog } from '../commerce/wa-catalog.js';

const ULID = z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/);
const WS = z.object({ ws: ULID });
const CH = z.object({ ws: ULID, channelId: ULID });
const TP = z.object({ ws: ULID, templateId: ULID });
const RG = z.object({ ws: ULID, regId: ULID });
const CV = z.object({ ws: ULID, conversationId: ULID });

const cred = z.string().trim().min(1).max(2000);
const connectSchema = z.discriminatedUnion('provider', [
  z.object({ provider: z.literal('demo'), type: z.enum(svc.MESSAGING_TYPES) }),
  z.object({
    provider: z.literal('manual'),
    type: z.literal('whatsapp'),
    credentials: z.object({
      accessToken: cred,
      phoneNumberId: cred,
      wabaId: cred,
      appSecret: cred,
    }),
  }),
  z.object({
    provider: z.literal('dialog360'),
    type: z.literal('whatsapp'),
    credentials: z.object({ apiKey: cred }),
    address: z.string().max(32).optional(),
  }),
  z.object({
    provider: z.literal('gupshup'),
    type: z.literal('whatsapp'),
    credentials: z.object({
      appName: z.string().trim().min(1).max(100),
      apiKey: cred,
      source: z
        .string()
        .trim()
        .regex(/^\+?[0-9 ()-]{7,20}$/, 'Your WhatsApp number with country code'),
      appId: z.string().trim().max(64).optional(),
    }),
  }),
  z.object({
    provider: z.literal('twilio'),
    type: z.enum(['whatsapp', 'sms']),
    credentials: z.object({
      accountSid: z.string().regex(/^AC[0-9a-f]{32}$/i, 'Account SIDs start with AC'),
      authToken: cred,
      from: z.string().trim().max(32).optional(),
      messagingServiceSid: z.string().trim().max(64).optional(),
    }),
  }),
  z.object({
    provider: z.literal('termii'),
    type: z.literal('sms'),
    credentials: z.object({ apiKey: cred, senderId: z.string().trim().min(3).max(11) }),
  }),
  z.object({
    provider: z.literal('africastalking'),
    type: z.literal('sms'),
    credentials: z.object({
      username: cred,
      apiKey: cred,
      from: z.string().trim().max(32).optional(),
    }),
  }),
  z.object({
    provider: z.literal('telegram'),
    type: z.literal('telegram'),
    credentials: z.object({
      botToken: z
        .string()
        .trim()
        .regex(/^\d{5,}:[A-Za-z0-9_-]{30,}$/, 'That doesn’t look like a BotFather token'),
    }),
  }),
  z.object({
    provider: z.literal('line'),
    type: z.literal('line'),
    credentials: z.object({
      accessToken: z.string().trim().min(20, 'Paste the long-lived channel access token').max(400),
      channelSecret: z
        .string()
        .trim()
        .regex(
          /^[0-9a-f]{32}$/i,
          'The channel secret is 32 letters and numbers (Basic settings tab)',
        ),
    }),
  }),
  z.object({
    provider: z.literal('viber'),
    type: z.literal('viber'),
    credentials: z.object({
      authToken: z
        .string()
        .trim()
        .min(20, 'Paste the bot’s token from the Viber Admin Panel')
        .max(200),
      senderName: z.string().trim().max(28).optional(),
    }),
  }),
  z.object({
    provider: z.literal('meta'),
    type: z.enum(['messenger', 'instagram']),
    credentials: z.object({ pageToken: cred, pageId: cred }),
  }),
]);
const common = z.object({
  name: z.string().trim().min(1).max(160).optional(),
  botId: ULID.optional(),
});

export function registerMessagingRoutes(r) {
  // Prepaid SMS credits + bulk SMS (D-156).
  r.get('/sms-credits', requirePermission('workspace.read'), async (req, res) => {
    const ws = req.ctx.workspace;
    const option = await platformSms.platformSmsOption();
    const channels = await req.ctx.repo
      .table('channels')
      .where({ type: 'sms', status: 'active' })
      .select('public_id', 'name', 'provider');
    res.json({
      offered: Boolean(option) && (await smsCredits.creditSettings()).enabled,
      usage: await platformSms.smsUsage(ws),
      packs: await smsCredits.creditPacks(ws),
      history: await smsCredits.creditHistory(ws.id),
      channels: channels.map((c) => ({
        id: c.public_id,
        name: c.name,
        platform: c.provider === 'platform_sms',
      })),
    });
  });
  r.post(
    '/sms-credits/buy',
    requirePermission('billing.manage'),
    validate({ body: z.object({ pack: z.number().int().min(0).max(20) }) }),
    async (req, res) => {
      const out = await smsCredits.buyCredits(req.ctx.workspace, req.valid.body.pack);
      await audit(req, 'sms_credits.buy', {
        targetType: 'invoice',
        targetId: out.invoice.public_id,
      });
      res.status(201).json({ ...out, invoice: { id: out.invoice.public_id } });
    },
  );
  // Growth Agent phone numbers for the Bulk SMS box (D-157).
  r.get(
    '/sms/bulk/growth-numbers',
    requirePermission('campaigns.manage'),
    validate({
      query: z.object({
        which: z.enum(['interested', 'all']).default('interested'),
        category: z.string().trim().max(80).optional(),
      }),
    }),
    async (req, res) => {
      res.json(
        await growthNumbers(req.ctx.workspace, {
          which: req.valid.query.which,
          category: req.valid.query.category || null,
        }),
      );
    },
  );
  r.post(
    '/sms/bulk',
    requirePermission('campaigns.manage'),
    rateLimit({ name: 'bulk-sms', limit: 30, windowSec: 600, key: (req) => req.ctx.workspace.id }),
    validate({
      body: z.object({
        audience: z.enum(['numbers', 'tag', 'all']),
        numbers: z.string().max(600_000).default(''),
        tagId: z.string().max(40).nullish(),
        message: z.string().trim().min(1).max(1600),
        channelId: z.string().max(40).nullish(),
        consent: z.boolean().default(false),
        name: z.string().trim().max(120).nullish(),
        respectQuietHours: z.boolean().default(true),
        dryRun: z.boolean().default(false),
      }),
    }),
    async (req, res) => {
      const out = await bulkSms(req.ctx.workspace, { ...req.valid.body, userId: req.ctx.user.id });
      if (out.campaign)
        await audit(req, 'sms.bulk_send', {
          targetType: 'campaign',
          targetId: out.campaign.id,
          meta: { recipients: out.recipients },
        });
      res.status(out.campaign ? 201 : 200).json(out);
    },
  );

  // SMS sending agent (D-214): large sends in batches, yearly Growth and Pro.
  const BLAST = z.object({ blastId: ULID });
  const blastBody = z.object({
    name: z.string().trim().max(160).optional(),
    message: z.string().max(1600).optional(),
    optOutLine: z.boolean().optional(),
    perMinute: z.coerce.number().int().min(1).max(100_000).optional(),
    finishBy: z.iso.datetime({ offset: true }).nullish(),
    windowStart: z.string().max(5).optional(),
    windowEnd: z.string().max(5).optional(),
    channelId: ULID.optional(),
  });
  r.get('/sms/blasts', requirePermission('campaigns.manage'), async (req, res) => {
    const ws = req.ctx.workspace;
    const channels = await req.ctx.repo
      .table('channels')
      .where({ type: 'sms', status: 'active' })
      .select('public_id', 'name', 'provider');
    res.json({
      allowance: await agent.allowance(ws),
      settings: await agent.settings(),
      channels: channels.map((c) => ({
        id: c.public_id,
        name: c.name,
        platform: c.provider === 'platform_sms',
      })),
      blasts: await agent.listBlasts(ws),
    });
  });
  r.post(
    '/sms/blasts',
    requirePermission('campaigns.manage'),
    validate({ body: blastBody }),
    async (req, res) => {
      const b = await agent.createBlast(req.ctx.workspace, req.valid.body, req.ctx.user.id);
      res.status(201).json({ blast: await agent.blastView(req.ctx.workspace, b.public_id) });
    },
  );
  r.post(
    '/sms/blasts/improve',
    requirePermission('campaigns.manage'),
    rateLimit({
      name: 'sms-improve',
      limit: 30,
      windowSec: 600,
      key: (req) => req.ctx.workspace.id,
    }),
    validate({
      body: z.object({
        message: z.string().trim().min(1).max(1600),
        goal: z.string().trim().max(300).optional(),
      }),
    }),
    async (req, res) => {
      res.json(await agent.improveMessage(req.ctx.workspace, req.valid.body));
    },
  );
  r.get(
    '/sms/blasts/:blastId',
    requirePermission('campaigns.manage'),
    validate({ params: BLAST }),
    async (req, res) => {
      res.json({ blast: await agent.blastView(req.ctx.workspace, req.valid.params.blastId) });
    },
  );
  r.patch(
    '/sms/blasts/:blastId',
    requirePermission('campaigns.manage'),
    validate({ params: BLAST, body: blastBody }),
    async (req, res) => {
      await agent.updateBlast(req.ctx.workspace, req.valid.params.blastId, req.valid.body);
      res.json({ blast: await agent.blastView(req.ctx.workspace, req.valid.params.blastId) });
    },
  );
  r.delete(
    '/sms/blasts/:blastId',
    requirePermission('campaigns.manage'),
    validate({ params: BLAST }),
    async (req, res) => {
      await agent.deleteBlast(req.ctx.workspace, req.valid.params.blastId);
      res.json({ ok: true });
    },
  );
  r.post(
    '/sms/blasts/:blastId/numbers',
    requirePermission('campaigns.manage'),
    rateLimit({
      name: 'sms-numbers',
      limit: 400,
      windowSec: 600,
      key: (req) => req.ctx.workspace.id,
    }),
    express.text({ type: () => true, limit: '3mb' }),
    validate({ params: BLAST }),
    async (req, res) => {
      res.json(
        await agent.addNumbers(req.ctx.workspace, req.valid.params.blastId, String(req.body ?? '')),
      );
    },
  );
  r.delete(
    '/sms/blasts/:blastId/numbers',
    requirePermission('campaigns.manage'),
    validate({ params: BLAST }),
    async (req, res) => {
      await agent.clearNumbers(req.ctx.workspace, req.valid.params.blastId);
      res.json({ blast: await agent.blastView(req.ctx.workspace, req.valid.params.blastId) });
    },
  );
  r.post(
    '/sms/blasts/:blastId/contacts',
    requirePermission('campaigns.manage'),
    validate({ params: BLAST, body: z.object({ tagId: ULID.nullish() }) }),
    async (req, res) => {
      res.json(
        await agent.addContacts(req.ctx.workspace, req.valid.params.blastId, {
          tagId: req.valid.body.tagId ?? null,
        }),
      );
    },
  );
  r.get(
    '/sms/blasts/:blastId/check',
    requirePermission('campaigns.manage'),
    validate({ params: BLAST }),
    async (req, res) => {
      res.json(await agent.preflight(req.ctx.workspace, req.valid.params.blastId));
    },
  );
  r.post(
    '/sms/blasts/:blastId/test',
    requirePermission('campaigns.manage'),
    rateLimit({ name: 'sms-test', limit: 10, windowSec: 600, key: (req) => req.ctx.workspace.id }),
    validate({ params: BLAST, body: z.object({ phone: z.string().trim().min(5).max(30) }) }),
    async (req, res) => {
      res.json(
        await agent.testSend(req.ctx.workspace, req.valid.params.blastId, req.valid.body.phone),
      );
    },
  );
  r.post(
    '/sms/blasts/:blastId/start',
    requirePermission('campaigns.manage'),
    validate({ params: BLAST, body: z.object({ consent: z.boolean().default(false) }) }),
    async (req, res) => {
      const b = await agent.startBlast(req.ctx.workspace, req.valid.params.blastId, req.valid.body);
      await audit(req, 'sms.blast_start', { targetType: 'sms_blast', targetId: b.public_id });
      res.json({ blast: await agent.blastView(req.ctx.workspace, b.public_id) });
    },
  );
  r.post(
    '/sms/blasts/:blastId/action',
    requirePermission('campaigns.manage'),
    validate({
      params: BLAST,
      body: z.object({ action: z.enum(['pause', 'resume', 'cancel']) }),
    }),
    async (req, res) => {
      const b = await agent.blastAction(
        req.ctx.workspace,
        req.valid.params.blastId,
        req.valid.body.action,
      );
      await audit(req, `sms.blast_${req.valid.body.action}`, {
        targetType: 'sms_blast',
        targetId: b.public_id,
      });
      res.json({ blast: await agent.blastView(req.ctx.workspace, b.public_id) });
    },
  );
  r.get(
    '/sms/blasts/:blastId/failed.csv',
    requirePermission('campaigns.manage'),
    validate({ params: BLAST }),
    async (req, res) => {
      res.set('Content-Type', 'text/csv; charset=utf-8');
      res.set('Content-Disposition', 'attachment; filename="sms-not-sent.csv"');
      res.send(await agent.failedCsv(req.ctx.workspace, req.valid.params.blastId));
    },
  );

  r.get('/messaging/options', requirePermission('bots.read'), async (req, res) => {
    res.json(await svc.connectOptions());
  });

  r.post(
    '/channels/connect',
    requirePermission('channels.manage'),
    rateLimit({
      name: 'channel-connect',
      limit: 20,
      windowSec: 600,
      key: (req) => req.ctx.workspace.id,
    }),
    async (req, res) => {
      const parsed = connectSchema.safeParse(req.body);
      const extra = common.safeParse(req.body);
      if (!parsed.success || !extra.success) {
        const fields = {};
        for (const issue of (parsed.error ?? extra.error).issues)
          fields[issue.path.join('.') || 'body'] ??= issue.message;
        throw new AppError('VALIDATION_FAILED', 'Please check the highlighted fields', 422, {
          details: { fields },
        });
      }
      const bot = extra.data.botId ? await getBot(req.ctx.repo, extra.data.botId) : null;
      const ch = await svc.connectChannel(req.ctx.workspace, {
        ...parsed.data,
        ...extra.data,
        botId: bot?.id ?? null,
      });
      await audit(req, 'channel.connect', {
        targetType: 'channel',
        targetId: ch.public_id,
        meta: { type: ch.type, provider: ch.provider },
      });
      res.status(201).json({ channel: svc.serializeChannel(ch) });
    },
  );

  r.post(
    '/channels/whatsapp/embedded-signup',
    requirePermission('channels.manage'),
    validate({
      params: WS,
      body: z.object({
        code: z.string().min(4).max(2000),
        wabaId: z.string().regex(/^\d{5,30}$/),
        phoneNumberId: z.string().regex(/^\d{5,30}$/),
        botId: ULID.optional(),
        pin: z
          .string()
          .regex(/^\d{6}$/)
          .optional(),
      }),
    }),
    async (req, res) => {
      const b = req.valid.body;
      const bot = b.botId ? await getBot(req.ctx.repo, b.botId) : null;
      const ch = await svc.completeEmbeddedSignup(req.ctx.workspace, {
        ...b,
        botId: bot?.id ?? null,
      });
      await audit(req, 'channel.connect', {
        targetType: 'channel',
        targetId: ch.public_id,
        meta: { type: 'whatsapp', provider: 'meta' },
      });
      res.status(201).json({ channel: svc.serializeChannel(ch) });
    },
  );

  r.post(
    '/channels/whatsapp/360dialog',
    requirePermission('channels.manage'),
    validate({
      params: WS,
      body: z.object({
        client: z.string().trim().min(1).max(64),
        channels: z.preprocess(
          (v) =>
            typeof v === 'string'
              ? v
                  .replace(/[[\]\s]/g, '')
                  .split(',')
                  .filter(Boolean)
              : v,
          z
            .array(z.string().regex(/^[A-Za-z0-9_-]{1,64}$/))
            .min(1)
            .max(10),
        ),
        botId: ULID.optional(),
      }),
    }),
    async (req, res) => {
      const b = req.valid.body;
      const bot = b.botId ? await getBot(req.ctx.repo, b.botId) : null;
      const chans = await svc.completeDialog360(req.ctx.workspace, {
        ...b,
        botId: bot?.id ?? null,
      });
      for (const ch of chans)
        await audit(req, 'channel.connect', {
          targetType: 'channel',
          targetId: ch.public_id,
          meta: { type: 'whatsapp', provider: 'dialog360' },
        });
      res.status(201).json({ channels: chans.map((c) => svc.serializeChannel(c)) });
    },
  );

  /* WhatsApp through the platform's Gupshup partner account: the business enters its number (D-085). */
  r.post(
    '/channels/whatsapp/partner/start',
    requirePermission('channels.manage'),
    rateLimit({
      name: 'partner-start',
      limit: 10,
      windowSec: 600,
      key: (req) => req.ctx.workspace.id,
    }),
    validate({
      params: WS,
      body: z.object({
        phone: z
          .string()
          .trim()
          .regex(/^\+?[0-9 ()-]{7,20}$/, 'Your WhatsApp number with country code'),
        businessName: z.string().trim().max(100).optional(),
        botId: ULID.optional(),
      }),
    }),
    async (req, res) => {
      const b = req.valid.body;
      const bot = b.botId ? await getBot(req.ctx.repo, b.botId) : null;
      const { channel, link } = await partner.startPartnerSignup(req.ctx.workspace, {
        ...b,
        botId: bot?.id ?? null,
      });
      await audit(req, 'channel.partner_start', {
        targetType: 'channel',
        targetId: channel.public_id,
        meta: { type: 'whatsapp', provider: 'gupshup_partner' },
      });
      res.status(201).json({ channel: svc.serializeChannel(channel), link });
    },
  );

  // ---- SMS through the platform's Termii account (D-127) ----
  r.post(
    '/channels/sms/platform',
    requirePermission('channels.manage'),
    validate({
      params: WS,
      body: z.object({
        senderId: z.string().trim().max(11).optional().or(z.literal('')),
        botId: ULID.optional(),
      }),
    }),
    async (req, res) => {
      const b = req.valid.body;
      const bot = b.botId ? await getBot(req.ctx.repo, b.botId) : null;
      const ch = await platformSms.connectPlatformSms(req.ctx.workspace, {
        senderId: b.senderId || null,
        botId: bot?.id ?? null,
      });
      await audit(req, 'channel.connect', {
        targetType: 'channel',
        targetId: ch.public_id,
        meta: { type: 'sms', provider: 'platform_sms' },
      });
      res.status(201).json({ channel: svc.serializeChannel(ch) });
    },
  );

  r.post(
    '/channels/:channelId/sender',
    requirePermission('channels.manage'),
    rateLimit({
      name: 'sms-sender',
      limit: 5,
      windowSec: 3600,
      key: (req) => req.ctx.workspace.id,
    }),
    validate({ params: CH, body: z.object({ senderId: z.string().trim().max(11) }) }),
    async (req, res) => {
      const ch = await svc.getChannel(req.ctx.repo, req.valid.params.channelId);
      if (ch.provider !== 'platform_sms') throw notFound('Channel');
      const after = await platformSms.requestSender(ch, req.ctx.workspace, req.valid.body.senderId);
      res.json({ channel: svc.serializeChannel(after) });
    },
  );

  const partnerChannel = async (req) => {
    const ch = await svc.getChannel(req.ctx.repo, req.valid.params.channelId);
    if (ch.provider !== 'gupshup_partner') throw notFound('Channel');
    return ch;
  };

  r.post(
    '/channels/:channelId/partner/link',
    requirePermission('channels.manage'),
    rateLimit({
      name: 'partner-link',
      limit: 10,
      windowSec: 600,
      key: (req) => req.ctx.workspace.id,
    }),
    validate({ params: CH }),
    async (req, res) => {
      const ch = await partnerChannel(req);
      if (ch.status !== 'pending')
        throw new AppError('ALREADY_LIVE', 'This number has already finished signup.', 409);
      res.json({ link: await partner.signupLinkFor(ch, { regenerate: true }) });
    },
  );

  r.post(
    '/channels/:channelId/partner/check',
    requirePermission('bots.read'),
    rateLimit({
      name: 'partner-check',
      limit: 60,
      windowSec: 300,
      key: (req) => req.ctx.workspace.id,
    }),
    validate({ params: CH }),
    async (req, res) => {
      const ch = await partnerChannel(req);
      let after;
      try {
        after = await partner.checkPartnerSignup(ch);
      } catch (err) {
        // Gupshup unreachable for a moment: keep waiting, the page asks again.
        return res.json({ channel: svc.serializeChannel(ch), error: err.message });
      }
      res.json({ channel: svc.serializeChannel(after) });
    },
  );

  r.post(
    '/channels/:channelId/partner/test-finish',
    requirePermission('channels.manage'),
    validate({ params: CH }),
    async (req, res) => {
      const ch = await partnerChannel(req);
      const after = await partner.finishTestSignup(ch);
      res.json({ channel: svc.serializeChannel(after) });
    },
  );

  // WhatsApp catalogue (D-143)
  r.get(
    '/channels/:channelId/catalog',
    requirePermission('bots.read'),
    validate({ params: CH }),
    async (req, res) => {
      const ch = await svc.getChannel(req.ctx.repo, req.valid.params.channelId);
      if (ch.type !== 'whatsapp')
        throw new AppError('NOT_WHATSAPP', 'Catalogues are for WhatsApp numbers.', 422);
      res.json({ catalog: await catalogInfo(req.ctx.workspace, ch) });
    },
  );
  r.put(
    '/channels/:channelId/catalog',
    requirePermission('channels.manage'),
    validate({
      params: CH,
      body: z.object({
        catalogId: z
          .string()
          .trim()
          .regex(/^\d{5,30}$/, 'The catalogue ID is the long number in Commerce Manager')
          .nullable()
          .or(z.literal('')),
        catalogMessages: z.boolean().default(true),
      }),
    }),
    async (req, res) => {
      const catalog = await setChannelCatalog(
        req.ctx.workspace,
        req.valid.params.channelId,
        req.valid.body,
      );
      await audit(req, 'channel.catalog', {
        targetType: 'channel',
        targetId: req.valid.params.channelId,
      });
      res.json({ catalog });
    },
  );

  r.get(
    '/channels/:channelId',
    requirePermission('bots.read'),
    validate({ params: CH }),
    async (req, res) => {
      const ch = await svc.getChannel(req.ctx.repo, req.valid.params.channelId);
      const [bot, convs, templates, failed] = await Promise.all([
        ch.bot_id
          ? req.ctx.repo.table('bots').where({ id: ch.bot_id }).first('public_id', 'name')
          : null,
        req.ctx.repo
          .table('conversations')
          .where({ channel_id: ch.id })
          .where('created_at', '>=', new Date(Date.now() - 30 * 86400_000))
          .count({ n: '*' })
          .first(),
        req.ctx.repo
          .table('wa_templates')
          .where({ channel_id: ch.id })
          .select('status')
          .count({ n: '*' })
          .groupBy('status'),
        req.ctx.repo
          .table('messages')
          .join('conversations', 'conversations.id', 'messages.conversation_id')
          .where('conversations.channel_id', ch.id)
          .where('messages.status', 'failed')
          .where('messages.created_at', '>=', new Date(Date.now() - 7 * 86400_000))
          .count({ n: '*' })
          .first(),
      ]);
      res.json({
        channel: svc.serializeChannel(ch, {
          bot: bot ? { id: bot.public_id, name: bot.name } : null,
          conversations30d: Number(convs?.n ?? 0),
          failed7d: Number(failed?.n ?? 0),
          ...(ch.provider === 'platform_sms'
            ? { smsUsage: await platformSms.smsUsage(req.ctx.workspace) }
            : {}),
          templates: Object.fromEntries(templates.map((t) => [t.status, Number(t.n)])),
          ...(ch.provider === 'gupshup_partner'
            ? { usage: await partner.partnerUsage(ch.workspace_id) }
            : {}),
        }),
      });
    },
  );

  r.patch(
    '/channels/:channelId',
    requirePermission('channels.manage'),
    validate({
      params: CH,
      body: z.object({
        name: z.string().trim().min(1).max(160).optional(),
        botId: ULID.nullable().optional(),
      }),
    }),
    async (req, res) => {
      const ch = await svc.getChannel(req.ctx.repo, req.valid.params.channelId);
      const b = req.valid.body;
      const patch = {};
      if (b.name) patch.name = b.name;
      if (b.botId !== undefined)
        patch.bot_id = b.botId ? (await getBot(req.ctx.repo, b.botId)).id : null;
      if (Object.keys(patch).length)
        await req.ctx.repo.table('channels').where({ id: ch.id }).update(patch);
      res.json({
        channel: svc.serializeChannel(
          await req.ctx.repo.table('channels').where({ id: ch.id }).first(),
        ),
      });
    },
  );

  r.delete(
    '/channels/:channelId',
    requirePermission('channels.manage'),
    validate({ params: CH }),
    async (req, res) => {
      const ch = await svc.getChannel(req.ctx.repo, req.valid.params.channelId);
      if (ch.status === 'disconnected') return res.status(204).end();
      await svc.disconnectChannel(ch);
      await audit(req, 'channel.disconnect', { targetType: 'channel', targetId: ch.public_id });
      res.status(204).end();
    },
  );

  r.post(
    '/channels/:channelId/test',
    requirePermission('channels.manage'),
    rateLimit({
      name: 'channel-test',
      limit: 10,
      windowSec: 60,
      key: (req) => req.ctx.workspace.id,
    }),
    validate({ params: CH }),
    async (req, res) => {
      const ch = await svc.getChannel(req.ctx.repo, req.valid.params.channelId);
      if (ch.status === 'disconnected')
        throw new AppError('CHANNEL_DISCONNECTED', 'Reconnect this channel first.', 409);
      res.json(await svc.testChannel(ch));
    },
  );

  r.post(
    '/channels/:channelId/simulate',
    requirePermission('channels.manage'),
    rateLimit({
      name: 'channel-sim',
      limit: 30,
      windowSec: 60,
      key: (req) => req.ctx.workspace.id,
    }),
    validate({
      params: CH,
      body: z.object({
        from: z.string().trim().max(32).optional(),
        name: z.string().trim().max(80).optional(),
        text: z.string().trim().max(1000).default(''),
        // A pretend voice note (D-220): Demo Mode "hears" a fixed question.
        voice: z.boolean().optional(),
      }),
    }),
    async (req, res) => {
      if (!req.valid.body.voice && !req.valid.body.text)
        throw new AppError('EMPTY_MESSAGE', 'Type a message first', 422);
      const ch = await svc.getChannel(req.ctx.repo, req.valid.params.channelId);
      await svc.simulateInbound(ch, req.valid.body);
      res.status(202).json({ ok: true });
    },
  );

  r.get(
    '/channels/:channelId/click-to-chat',
    requirePermission('bots.read'),
    validate({ params: CH, query: z.object({ text: z.string().max(500).default('') }) }),
    async (req, res) => {
      const ch = await svc.getChannel(req.ctx.repo, req.valid.params.channelId);
      res.json(await svc.clickToChat(ch, req.valid.query.text));
    },
  );

  r.get(
    '/messaging/fees',
    requirePermission('bots.read'),
    validate({
      params: WS,
      query: z.object({
        country: z.string().length(2).toUpperCase(),
        category: z.enum(['MARKETING', 'UTILITY', 'AUTHENTICATION', 'SERVICE']),
        count: z.coerce.number().int().min(1).max(10_000_000).default(1000),
      }),
    }),
    async (req, res) => {
      res.json(await svc.estimateFees(req.valid.query));
    },
  );

  // ---------- WhatsApp templates ----------
  r.get(
    '/channels/:channelId/templates',
    requirePermission('bots.read'),
    validate({ params: CH }),
    async (req, res) => {
      const ch = await svc.getChannel(req.ctx.repo, req.valid.params.channelId);
      const rows = await req.ctx.repo
        .table('wa_templates')
        .where({ channel_id: ch.id })
        .orderBy('updated_at', 'desc');
      res.json({ templates: rows.map((t) => tpl.serializeTemplate(t, ch)) });
    },
  );

  r.post(
    '/channels/:channelId/templates',
    requirePermission('channels.manage'),
    validate({
      params: CH,
      body: tpl.templateSchema.extend({ submit: z.boolean().default(false) }),
    }),
    async (req, res) => {
      const ch = await svc.getChannel(req.ctx.repo, req.valid.params.channelId);
      let t = await tpl.saveTemplate(req.ctx.repo, ch, req.valid.body);
      if (req.valid.body.submit) t = await tpl.submitTemplate(req.ctx.repo, ch, t);
      res.status(201).json({ template: tpl.serializeTemplate(t, ch) });
    },
  );

  r.post(
    '/channels/:channelId/templates/sync',
    requirePermission('channels.manage'),
    rateLimit({ name: 'tpl-sync', limit: 6, windowSec: 60, key: (req) => req.ctx.workspace.id }),
    validate({ params: CH }),
    async (req, res) => {
      const ch = await svc.getChannel(req.ctx.repo, req.valid.params.channelId);
      try {
        res.json({ updated: await tpl.syncTemplates(ch) });
      } catch (err) {
        throw new AppError('SYNC_FAILED', `Couldn’t fetch templates: ${err.message}`, 502);
      }
    },
  );

  const templateChannel = async (req, t) => {
    const ch = await req.ctx.repo.table('channels').where({ id: t.channel_id }).first();
    if (!ch) throw notFound('Template');
    return ch;
  };

  r.patch(
    '/templates/:templateId',
    requirePermission('channels.manage'),
    validate({ params: TP, body: tpl.templateSchema }),
    async (req, res) => {
      const t = await tpl.getTemplate(req.ctx.repo, req.valid.params.templateId);
      const ch = await templateChannel(req, t);
      res.json({
        template: tpl.serializeTemplate(
          await tpl.saveTemplate(req.ctx.repo, ch, req.valid.body, t),
          ch,
        ),
      });
    },
  );

  r.post(
    '/templates/:templateId/submit',
    requirePermission('channels.manage'),
    validate({ params: TP }),
    async (req, res) => {
      const t = await tpl.getTemplate(req.ctx.repo, req.valid.params.templateId);
      const ch = await templateChannel(req, t);
      res.json({
        template: tpl.serializeTemplate(await tpl.submitTemplate(req.ctx.repo, ch, t), ch),
      });
    },
  );

  r.delete(
    '/templates/:templateId',
    requirePermission('channels.manage'),
    validate({ params: TP }),
    async (req, res) => {
      const t = await tpl.getTemplate(req.ctx.repo, req.valid.params.templateId);
      await req.ctx.repo.table('wa_templates').where({ id: t.id }).delete();
      res.status(204).end();
    },
  );

  // Approved templates usable in a conversation (for the inbox picker).
  r.get(
    '/inbox/conversations/:conversationId/templates',
    requirePermission('inbox.read'),
    validate({ params: CV }),
    async (req, res) => {
      const conv = await getConversation(req.ctx.repo, req.valid.params.conversationId);
      const ch = await req.ctx.repo.table('channels').where({ id: conv.channel_id }).first();
      if (ch?.type !== 'whatsapp') return res.json({ templates: [], windowExpiresAt: null });
      const rows = await req.ctx.repo
        .table('wa_templates')
        .where({ channel_id: ch.id, status: 'approved' })
        .orderBy('name');
      res.json({
        templates: rows.map((t) => tpl.serializeTemplate(t, ch)),
        windowExpiresAt: conv.window_expires_at,
      });
    },
  );

  r.post(
    '/inbox/conversations/:conversationId/template',
    requirePermission('inbox.reply'),
    validate({
      params: CV,
      body: z.object({
        templateId: ULID,
        variables: z.array(z.string().trim().min(1).max(200)).max(20).default([]),
      }),
    }),
    async (req, res) => {
      const conv = await getConversation(req.ctx.repo, req.valid.params.conversationId);
      const t = await tpl.getTemplate(req.ctx.repo, req.valid.body.templateId);
      if (t.channel_id !== conv.channel_id)
        throw new AppError('WRONG_CHANNEL', 'That template belongs to another number.', 422);
      const { message } = await tpl.sendTemplate(
        conv,
        t,
        req.valid.body.variables,
        req.ctx.user.id,
      );
      res.status(201).json({ message });
    },
  );

  // ---------- US SMS registration (A2P 10DLC / toll-free) ----------
  r.get('/sms-registrations', requirePermission('bots.read'), async (req, res) => {
    const rows = await req.ctx.repo.table('sms_registrations').orderBy('created_at', 'desc');
    const chans = await req.ctx.repo
      .table('channels')
      .where({ type: 'sms' })
      .select('id', 'public_id');
    res.json({
      registrations: rows.map((x) =>
        reg.serializeRegistration(
          x,
          chans.find((c) => c.id === x.channel_id),
        ),
      ),
      useCases: reg.USE_CASES,
    });
  });

  r.post(
    '/sms-registrations',
    requirePermission('channels.manage'),
    validate({ params: WS, body: reg.registrationSchema }),
    async (req, res) => {
      const row = await reg.saveRegistration(req.ctx.repo, req.valid.body);
      res.status(201).json({
        registration: reg.serializeRegistration(
          row,
          req.valid.body.channelId ? { public_id: req.valid.body.channelId } : null,
        ),
      });
    },
  );

  r.patch(
    '/sms-registrations/:regId',
    requirePermission('channels.manage'),
    validate({ params: RG, body: reg.registrationSchema }),
    async (req, res) => {
      const r0 = await reg.getRegistration(req.ctx.repo, req.valid.params.regId);
      const row = await reg.saveRegistration(req.ctx.repo, req.valid.body, r0);
      res.json({
        registration: reg.serializeRegistration(
          row,
          req.valid.body.channelId ? { public_id: req.valid.body.channelId } : null,
        ),
      });
    },
  );

  r.post(
    '/sms-registrations/:regId/submit',
    requirePermission('channels.manage'),
    validate({ params: RG }),
    async (req, res) => {
      const r0 = await reg.getRegistration(req.ctx.repo, req.valid.params.regId);
      const row = await reg.submitRegistration(req.ctx.repo, r0);
      await audit(req, 'sms_registration.submit', {
        targetType: 'sms_registration',
        targetId: row.public_id,
        meta: { kind: row.kind },
      });
      const ch = row.channel_id
        ? await req.ctx.repo.table('channels').where({ id: row.channel_id }).first('public_id')
        : null;
      res.json({ registration: reg.serializeRegistration(row, ch) });
    },
  );
}
