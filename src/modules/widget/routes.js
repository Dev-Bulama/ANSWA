/**
 * Public widget API (/api/widget/:key/*). Called cross-origin from customers'
 * websites, so it has its own CORS (per-bot domain allow-list), no cookies and
 * no CSRF: visitors authenticate with a signed X-Widget-Token instead (D-033).
 */
import express from 'express';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { db } from '../../db/knex.js';
import { validate } from '../../middleware/validate.js';
import { rateLimit } from '../../middleware/rateLimit.js';
import { AppError } from '../../lib/errors.js';
import { planLimits } from '../../lib/planLimits.js';
import { getSetting } from '../platform/settings.service.js';
import { storeUpload } from '../system/files.service.js';
import { resolveTranscription } from '../ai/resolve.js';
import { recordUsage } from '../ai/metering.js';
import { widgetConfig, hostAllowed } from './config.js';
import { VISITOR_ID } from './token.js';
import { botConfig } from '../ai/guardrails.js';
import { scoped } from '../../lib/tenantRepo.js';
import * as svc from './service.js';
import { askRating, rate } from './csat.js';
import { findPopup, countPopup } from './popups.js';
import { isTyping, setTyping } from '../inbox/service.js';
import { emitToWorkspace } from '../../realtime/io.js';
import { isTrialWorkspace, assertTrialAllowance } from '../onboarding/trial.js';

export const widgetRouter = express.Router({ mergeParams: true });

const ULID = /^[0-9A-HJKMNP-TV-Z]{26}$/;
const POPUP_ID = /^[a-zA-Z0-9_-]{1,24}$/;
const appHost = () => new URL(env.APP_URL).host;
const MAX_UPLOAD = 10 * 1024 * 1024;
const UPLOAD_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'application/pdf'];
const AUDIO_TYPES = [
  'audio/webm',
  'audio/ogg',
  'audio/mpeg',
  'audio/mp4',
  'audio/wav',
  'video/webm',
];

function originHost(req) {
  const origin = req.get('origin');
  if (!origin || origin === 'null') return null;
  try {
    return new URL(origin).host.toLowerCase();
  } catch {
    return null;
  }
}

/** Load the bot, enforce the domain allow-list and answer CORS. */
widgetRouter.use('/:key', async (req, res, next) => {
  try {
    res.set('Cache-Control', 'no-store');
    res.set('Cross-Origin-Resource-Policy', 'cross-origin');
    if (!ULID.test(req.params.key))
      throw new AppError('WIDGET_NOT_FOUND', 'This chat isn’t available right now.', 404);
    const { bot, workspace } = await svc.loadPublicBot(req.params.key);
    const host = originHost(req);
    const cfg = widgetConfig(bot);
    const ours = host === appHost();
    if (host && !ours && !hostAllowed(host.replace(/:\d+$/, ''), cfg.allowedDomains)) {
      throw new AppError('DOMAIN_NOT_ALLOWED', 'This chat isn’t enabled on this website.', 403);
    }
    if (host) {
      res.set('Access-Control-Allow-Origin', req.get('origin'));
      res.set('Vary', 'Origin');
      res.set(
        'Access-Control-Allow-Headers',
        'content-type, x-widget-token, x-filename, x-voice-seconds',
      );
      res.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.set('Access-Control-Max-Age', '600');
    }
    if (req.method === 'OPTIONS') return res.status(204).end();
    req.widget = { bot, workspace, cfg, host, ours };
    next();
  } catch (err) {
    // Even errors need CORS headers or the widget can't read them.
    if (req.get('origin')) res.set('Access-Control-Allow-Origin', req.get('origin'));
    next(err);
  }
});

const needConversation = async (req, res, next) => {
  try {
    req.conv = await svc.conversationFromToken(req.widget.bot, req.get('x-widget-token'));
    next();
  } catch (err) {
    next(err);
  }
};

const byIp = (name, limit, windowSec, persist = false) =>
  rateLimit({
    name,
    limit,
    windowSec,
    persist,
    key: (req) => `${req.ip}:${req.params.key}`,
    message: 'You’re sending messages too quickly. Please wait a moment.',
  });

const ModeQuery = z.object({
  page: z.string().max(1000).optional(),
  mode: z.enum(['widget', 'preview', 'fullpage', 'trial', 'demo']).default('widget'),
});

widgetRouter.get('/:key/config', validate({ query: ModeQuery }), async (req, res) => {
  const { bot, workspace, host, ours } = req.widget;
  const { mode, page } = req.valid.query;
  if (host && !ours && mode === 'widget')
    await svc.recordInstall(bot, host.replace(/:\d+$/, ''), page);
  const [branding, plan] = await Promise.all([getSetting('branding'), planLimits(workspace)]);
  const { whiteLabelFor } = await import('../agency/service.js');
  const wl = await whiteLabelFor(workspace.id);
  const brand = wl?.hide
    ? null
    : {
        name: branding.name || appHost(),
        url: `${env.APP_URL}/?ref=widget&utm_source=${encodeURIComponent(workspace.slug)}`,
      };
  res.json({ config: await svc.publicConfig({ bot, workspace, brand, plan }) });
});

const profile = z
  .object({
    name: z.string().trim().max(120).optional(),
    email: z.union([z.email().max(191), z.literal('')]).optional(),
    phone: z
      .string()
      .trim()
      .regex(/^(\+?[0-9 ()-]{7,20})?$/, 'Check the phone number')
      .optional(),
  })
  .default({});

widgetRouter.post(
  '/:key/session',
  express.json({ limit: '16kb' }),
  byIp('widget-session', 30, 600),
  validate({
    body: z.object({
      visitorId: z.string().regex(VISITOR_ID),
      profile,
      page: z.string().max(1000).optional(),
      mode: z.enum(['widget', 'preview', 'fullpage', 'trial', 'demo']).default('widget'),
      popup: z.string().regex(POPUP_ID).optional(),
    }),
  }),
  async (req, res) => {
    const { bot, workspace } = req.widget;
    const { visitorId, profile: p, page, mode, popup } = req.valid.body;
    const { conversation, contact, token } = await svc.startSession({
      bot,
      workspace,
      visitorId,
      token: req.get('x-widget-token'),
      profile: { ...p, phone: p.phone?.replace(/[^\d+]/g, '') },
      page,
      mode,
      popup,
    });
    res.json({
      token,
      conversationId: conversation.public_id,
      botPaused: Boolean(conversation.bot_paused),
      rated: conversation.rating != null,
      askRating: await askRating(conversation, widgetConfig(bot)),
      contact: { name: contact.name, email: contact.email, phone: contact.phone_e164 },
      messages: await svc.listMessages(conversation),
    });
  },
);

widgetRouter.get(
  '/:key/messages',
  needConversation,
  byIp('widget-poll', 120, 60),
  validate({
    query: z.object({ after: z.string().regex(ULID).optional(), seen: z.enum(['1']).optional() }),
  }),
  async (req, res) => {
    // seen=1: the visitor has the chat open, so everything so far is read (read receipts).
    if (req.valid.query.seen) {
      await db('conversations')
        .where({ id: req.conv.id })
        .update({ contact_last_read_at: new Date() });
      emitToWorkspace(req.conv.workspace_id, 'conversation.read', {
        conversationId: req.conv.public_id,
      });
    }
    const conv = await db('conversations').where({ id: req.conv.id }).first();
    const agent = isTyping(conv.public_id, 'agent');
    res.json({
      messages: await svc.listMessages(conv, { after: req.valid.query.after }),
      botPaused: Boolean(conv.bot_paused),
      agentTyping: agent ? agent.name : null,
      askRating: await askRating(conv, widgetConfig(req.widget.bot)),
    });
  },
);

widgetRouter.post(
  '/:key/messages',
  express.json({ limit: '16kb' }),
  needConversation,
  byIp('widget-msg', 20, 60),
  byIp('widget-msg-day', 400, 86_400, true),
  // Per assistant, across all visitors: stops a distributed flood from draining one business's quota.
  rateLimit({
    name: 'widget-msg-bot',
    limit: 600,
    windowSec: 60,
    key: (req) => String(req.params.key),
    message: 'This chat is very busy right now. Please try again in a minute.',
  }),
  validate({
    body: z.object({
      text: z.string().max(2000).default(''),
      files: z.array(z.string().regex(ULID)).max(5).default([]),
      // A recorded voice note (D-218): the files hold the audio, the text its transcript.
      voiceSeconds: z.number().int().min(1).max(300).optional(),
      buttonId: z
        .string()
        .regex(/^(shop|book):[\w:-]{1,200}$/)
        .optional(),
    }),
  }),
  async (req, res) => {
    const { bot, workspace } = req.widget;
    const { text, files, buttonId, voiceSeconds } = req.valid.body;
    let fileIds = [];
    let voice = null;
    if (files.length) {
      const found = await db('files')
        .where({ workspace_id: workspace.id, purpose: `chat:${req.conv.public_id}` })
        .whereIn('public_id', files)
        .select('id', 'mime');
      const rows = found.map((f) => f.id);
      if (voiceSeconds && found.some((f) => f.mime.startsWith('audio/')))
        voice = { seconds: voiceSeconds, transcribed: Boolean(text.trim()) };
      if (rows.length !== files.length)
        throw new AppError(
          'FILE_NOT_FOUND',
          'That file is no longer available. Please attach it again.',
          404,
        );
      fileIds = rows;
    }
    if (!text.trim() && !fileIds.length)
      throw new AppError('EMPTY_MESSAGE', 'Type a message first', 422);
    if (isTrialWorkspace(workspace)) await assertTrialAllowance(bot);

    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      'X-Accel-Buffering': 'no',
    });
    res.flushHeaders?.();
    const send = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    const abort = new AbortController();
    res.on('close', () => abort.abort());
    try {
      await svc.visitorMessage({
        bot,
        workspace,
        conv: req.conv,
        text,
        fileIds,
        buttonId,
        voice,
        signal: abort.signal,
        onEvent: (e) => send(e.type, e),
      });
    } catch (err) {
      if (!abort.signal.aborted) {
        send('error', {
          code: err.code ?? 'INTERNAL',
          message:
            err instanceof AppError
              ? err.message
              : 'Sorry, I couldn’t reply to that just now. Please send it again in a moment.',
        });
      }
    }
    res.end();
  },
);

widgetRouter.post(
  '/:key/upload',
  needConversation,
  byIp('widget-upload', 10, 600),
  express.raw({ type: () => true, limit: MAX_UPLOAD }),
  async (req, res) => {
    const { workspace, cfg } = req.widget;
    if (!cfg.allowUploads)
      throw new AppError('UPLOADS_OFF', 'File uploads are turned off for this chat.', 403);
    const file = await storeUpload({
      buffer: Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0),
      filename: String(req.get('x-filename') || 'upload')
        .replace(/[^\w.\- ]+/g, '_')
        .slice(0, 120),
      allowed: UPLOAD_TYPES,
      maxBytes: MAX_UPLOAD,
      workspaceId: workspace.id,
      purpose: `chat:${req.conv.public_id}`,
    });
    res
      .status(201)
      .json({ file: { id: file.id, mime: file.mime, size: file.size, url: file.url } });
  },
);

/** Turn a recording into text and meter it. Returns null when no transcription is available. */
async function transcribeVoice({ bot, workspace }, buffer, mime, seconds) {
  const stt = await resolveTranscription(workspace);
  if (!stt) return null;
  const t0 = Date.now();
  const { text } = await stt.driver.transcribe(buffer, {
    model: stt.model,
    mime: mime === 'video/webm' ? 'audio/webm' : mime,
    filename: `voice.${mime.split('/')[1]}`,
  });
  const ai = await getSetting('ai');
  await recordUsage({
    workspaceId: workspace.id,
    botId: bot.id,
    kind: 'stt',
    provider: stt.keySource === 'mock' ? 'mock' : 'openai',
    model: stt.model,
    units: seconds,
    costMicros:
      stt.keySource === 'mock' ? 0 : Math.round(((ai.sttUsdPerMinute ?? 0) * 1e6 * seconds) / 60),
    keySource: stt.keySource,
    latencyMs: Date.now() - t0,
  });
  return text?.trim() || null;
}

/** Audio types a browser recorder produces, as stored (video/* containers hold audio only here). */
const VOICE_STORED = {
  'audio/webm': 'audio/webm',
  'video/webm': 'audio/webm',
  'video/x-matroska': 'audio/webm',
  'audio/ogg': 'audio/ogg',
  'audio/opus': 'audio/ogg',
  'audio/mp4': 'audio/mp4',
  'video/mp4': 'audio/mp4',
  'audio/x-m4a': 'audio/mp4',
  'audio/aac': 'audio/aac',
  'audio/mpeg': 'audio/mpeg',
  'audio/wav': 'audio/wav',
};

/**
 * WhatsApp-style voice note (D-218): keep the recording so the team can play it in the inbox, and
 * return its transcript so the assistant can answer what was said.
 */
widgetRouter.post(
  '/:key/voice-note',
  needConversation,
  byIp('widget-voice', 20, 600),
  express.raw({ type: () => true, limit: 4 * 1024 * 1024 }),
  async (req, res) => {
    const { workspace, cfg } = req.widget;
    if (!cfg.allowVoice)
      throw new AppError('VOICE_OFF', 'Voice notes are turned off for this chat.', 403);
    const sent = String(req.get('content-type') || '')
      .split(';')[0]
      .trim();
    const mime = VOICE_STORED[sent];
    if (!mime) throw new AppError('FILE_TYPE', 'That audio format isn’t supported', 415);
    const buffer = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    if (buffer.length < 200) throw new AppError('EMPTY_FILE', 'The recording is empty', 400);
    const file = await storeUpload({
      buffer,
      filename: `voice-note.${mime.split('/')[1]}`,
      allowed: Object.keys(VOICE_STORED),
      maxBytes: 4 * 1024 * 1024,
      workspaceId: workspace.id,
      purpose: `chat:${req.conv.public_id}`,
      forceMime: mime,
    });
    const seconds = Math.min(300, Math.max(1, Number(req.get('x-voice-seconds')) || 10));
    const text = await transcribeVoice(req.widget, buffer, mime, seconds).catch(() => null);
    res.status(201).json({
      file: { id: file.id, mime: file.mime, size: file.size, url: file.url },
      text: text ?? '',
    });
  },
);

widgetRouter.post(
  '/:key/stt',
  needConversation,
  byIp('widget-stt', 20, 600),
  express.raw({ type: () => true, limit: 4 * 1024 * 1024 }),
  async (req, res) => {
    const { bot, workspace, cfg } = req.widget;
    if (!cfg.allowVoice)
      throw new AppError('VOICE_OFF', 'Voice notes are turned off for this chat.', 403);
    const mime = String(req.get('content-type') || '')
      .split(';')[0]
      .trim();
    if (!AUDIO_TYPES.includes(mime))
      throw new AppError('FILE_TYPE', 'That audio format isn’t supported', 415);
    if (!req.body?.length) throw new AppError('EMPTY_FILE', 'The recording is empty', 400);
    const stt = await resolveTranscription(workspace);
    if (!stt)
      throw new AppError(
        'STT_UNAVAILABLE',
        'Voice notes aren’t available right now. Please type your message.',
        503,
      );
    const t0 = Date.now();
    const { text } = await stt.driver.transcribe(req.body, {
      model: stt.model,
      mime: mime === 'video/webm' ? 'audio/webm' : mime,
      filename: `voice.${mime.split('/')[1]}`,
    });
    const seconds = Math.min(120, Math.max(1, Number(req.get('x-voice-seconds')) || 10));
    const ai = await getSetting('ai');
    await recordUsage({
      workspaceId: workspace.id,
      botId: bot.id,
      kind: 'stt',
      provider: stt.keySource === 'mock' ? 'mock' : 'openai',
      model: stt.model,
      units: seconds,
      costMicros:
        stt.keySource === 'mock' ? 0 : Math.round(((ai.sttUsdPerMinute ?? 0) * 1e6 * seconds) / 60),
      keySource: stt.keySource,
      latencyMs: Date.now() - t0,
    });
    res.json({ text });
  },
);

widgetRouter.post(
  '/:key/typing',
  needConversation,
  byIp('widget-typing', 30, 60),
  async (req, res) => {
    setTyping(req.conv.public_id, 'visitor');
    emitToWorkspace(req.conv.workspace_id, 'conversation.typing', {
      conversationId: req.conv.public_id,
      who: 'visitor',
    });
    res.json({ ok: true });
  },
);

widgetRouter.post(
  '/:key/handoff',
  express.json({ limit: '4kb' }),
  needConversation,
  byIp('widget-handoff', 5, 600),
  async (req, res) => {
    const { bot } = req.widget;
    const changed = await svc.handoff(req.conv, 'manual');
    let message = null;
    if (changed) {
      const { persona } = botConfig(bot);
      message = (
        await svc.addMessage(req.conv, {
          direction: 'out',
          sender: 'system',
          body: persona.handoffMessage,
        })
      ).message;
    }
    res.json({ message, botPaused: true });
  },
);

widgetRouter.post(
  '/:key/profile',
  express.json({ limit: '4kb' }),
  needConversation,
  byIp('widget-profile', 10, 600),
  validate({ body: profile }),
  async (req, res) => {
    const repo = scoped(db, Number(req.conv.workspace_id));
    const contact = await repo.table('contacts').where({ id: req.conv.contact_id }).first();
    const p = req.valid.body;
    await svc.updateProfile(repo, contact, { ...p, phone: p.phone?.replace(/[^\d+]/g, '') });
    res.json({ ok: true });
  },
);

widgetRouter.post(
  '/:key/rating',
  express.json({ limit: '4kb' }),
  needConversation,
  byIp('widget-rating', 10, 600),
  validate({
    body: z.object({
      rating: z.number().int().min(1).max(5),
      comment: z.string().trim().max(1000).optional(),
    }),
  }),
  async (req, res) => {
    await rate(req.conv, req.valid.body.rating, req.valid.body.comment);
    res.json({ ok: true });
  },
);

/** Popup counters (D-140): the widget reports when a popup is shown and when it's clicked. */
widgetRouter.post(
  '/:key/popup',
  express.json({ limit: '2kb' }),
  byIp('widget-popup', 30, 600),
  validate({
    body: z.object({ id: z.string().regex(POPUP_ID), event: z.enum(['shown', 'clicked']) }),
  }),
  async (req, res) => {
    const { bot } = req.widget;
    if (findPopup(widgetConfig(bot), req.valid.body.id))
      await countPopup(bot, req.valid.body.id, req.valid.body.event);
    res.json({ ok: true });
  },
);

widgetRouter.post(
  '/:key/transcript',
  express.json({ limit: '4kb' }),
  needConversation,
  rateLimit({
    name: 'widget-transcript',
    limit: 3,
    windowSec: 3600,
    persist: true,
    key: (req) => req.ip,
  }),
  validate({ body: z.object({ email: z.email().max(191) }) }),
  async (req, res) => {
    const { bot, workspace, cfg } = req.widget;
    if (!cfg.emailTranscript)
      throw new AppError('TRANSCRIPT_OFF', 'Transcripts are turned off for this chat.', 403);
    await svc.emailTranscript({ bot, workspace, conv: req.conv, email: req.valid.body.email });
    res.json({ ok: true });
  },
);
