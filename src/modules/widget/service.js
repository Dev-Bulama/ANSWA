/**
 * Web chat conversations: visitor → contact → conversation → messages. Used by
 * the public widget API, the hosted chat page and the homepage demo/trial bots.
 */
import { db } from '../../db/knex.js';
import { scoped } from '../../lib/tenantRepo.js';
import { newPublicId } from '../../lib/ids.js';
import { AppError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { emit } from '../../lib/events.js';
import { escapeHtml } from '../mail/render.js';
import { sendTemplate } from '../mail/mailer.js';
import { signedUrl } from '../../adapters/storage/index.js';
import { emitToWorkspace } from '../../realtime/io.js';
import { notify, notifyWorkspace } from '../notifications/service.js';
import { autoAssign, inboxRules, matchesKeyword } from '../inbox/assign.js';
import { normalizePhone } from '../../lib/phone.js';
import { queueOutbound } from '../messaging/outbound.js';
import { chatAction, numberedChoice, productCardsFor } from '../commerce/chat.js';
import { commerceSettings } from '../commerce/settings.js';
import { utilityStarters } from '../commerce/utility-chat.js';
import { findDuplicate, mergeContacts } from '../crm/contacts.js';
import { respond } from '../ai/chat.service.js';
import { resolveSpeech } from '../ai/resolve.js';
import { recordUsage } from '../ai/metering.js';
import { getSetting } from '../platform/settings.service.js';
import { storeUpload } from '../system/files.service.js';
import { botConfig } from '../ai/guardrails.js';
import { widgetConfig, isOpen } from './config.js';

/**
 * Our own uploaded photos are /files/public/... paths. They stay relative: the widget prefixes the
 * origin it was loaded from (`abs()`), which is right even when APP_URL differs (www, agency domains).
 */
const absUrl = (u) => u || '';
import { publicPopups, findPopup, countPopup } from './popups.js';
import { signVisitorToken, verifyVisitorToken } from './token.js';

const json = (v) => (typeof v === 'string' ? JSON.parse(v) : (v ?? null));
const now = () => new Date();

/** Bot + workspace for a public widget key (the bot's public id). 404 if unavailable. */
export async function loadPublicBot(key) {
  const bot = await db('bots').where({ public_id: key }).whereNull('deleted_at').first();
  const workspace =
    bot && (await db('workspaces').where({ id: bot.workspace_id }).whereNull('deleted_at').first());
  if (!bot || !workspace || workspace.status === 'suspended') {
    throw new AppError('WIDGET_NOT_FOUND', 'This chat isn’t available right now.', 404);
  }
  return { bot, workspace };
}

/** The web channel row for a bot (created on first use). */
export async function ensureWebChannel(workspace, bot) {
  const repo = scoped(db, Number(workspace.id));
  const found = await repo
    .table('channels')
    .where({ type: 'web', external_id: bot.public_id })
    .first();
  if (found) return found;
  await db.raw(
    `INSERT IGNORE INTO channels (public_id, workspace_id, type, provider, name, bot_id, external_id, status)
     VALUES (?,?,?,?,?,?,?,?)`,
    [
      newPublicId(),
      workspace.id,
      'web',
      'widget',
      `Website chat · ${bot.name}`,
      bot.id,
      bot.public_id,
      'active',
    ],
  );
  return repo.table('channels').where({ type: 'web', external_id: bot.public_id }).first();
}

/** Record that the widget loaded on `host` (install verification). */
export async function recordInstall(bot, host, pageUrl) {
  if (!host) return;
  await db.raw(
    `INSERT INTO widget_installs (workspace_id, bot_id, host, last_page_url, hits, first_seen_at, last_seen_at)
     VALUES (?,?,?,?,1,NOW(3),NOW(3))
     ON DUPLICATE KEY UPDATE hits = hits + 1, last_seen_at = NOW(3), last_page_url = VALUES(last_page_url)`,
    [bot.workspace_id, bot.id, host.slice(0, 191), pageUrl ? String(pageUrl).slice(0, 1000) : null],
  );
}

/** The public part of the widget config (no allow-list, no internals). */
export async function publicConfig({ bot, workspace, brand, plan }) {
  const w = widgetConfig(bot);
  const { persona } = botConfig(bot);
  const paid = plan.code && plan.code !== 'free';
  return {
    key: bot.public_id,
    name: w.title || bot.name,
    business: workspace.name,
    subtitle: w.subtitle,
    greeting: persona.greeting,
    color: w.color,
    position: w.position,
    theme: w.theme,
    launcherIcon: w.launcherIcon,
    launcherText: w.launcherText,
    avatarUrl: absUrl(w.avatarUrl),
    radius: w.radius,
    quickReplies: w.quickReplies,
    openOnLoad: w.openOnLoad,
    openDelaySec: w.openDelaySec,
    preChat: w.preChat,
    allowUploads: w.allowUploads,
    allowVoice: w.allowVoice,
    sound: w.sound,
    showHuman: w.showHuman,
    emailTranscript: w.emailTranscript,
    rating: w.rating,
    ratingAuto: w.ratingAuto,
    popups: publicPopups(w),
    whatsappNumber: w.whatsappNumber.replace(/[^\d]/g, ''),
    phoneNumber: w.phoneNumber,
    language: w.language,
    online: isOpen(w.businessHours, workspace.timezone) && bot.status === 'active',
    offlineMessage: w.businessHours.offlineMessage,
    // Branding can only be removed on paid plans; custom CSS is Pro and up.
    poweredBy: paid && w.removeBranding ? null : brand,
    customCss: ['pro', 'agency'].includes(plan.code) ? w.customCss : '',
  };
}

async function findOrCreateContact(repo, visitorId) {
  const link = await repo
    .table('contact_channels')
    .where({ type: 'web', address: visitorId })
    .first('contact_id');
  if (link) {
    const c = await repo.table('contacts').where({ id: link.contact_id }).first();
    if (c) return c;
  }
  const [id] = await repo.insert('contacts', {
    public_id: newPublicId(),
    // Details from the pre-chat form are applied by updateProfile (normalised, de-duplicated).
    lifecycle: 'visitor',
    source: 'widget',
    last_seen_at: now(),
  });
  await db.raw(
    'INSERT IGNORE INTO contact_channels (workspace_id, contact_id, type, address) VALUES (?,?,?,?)',
    [repo.workspaceId, id, 'web', visitorId],
  );
  emit('contact.created', { workspaceId: repo.workspaceId, contactId: id, source: 'widget' });
  return repo.table('contacts').where({ id }).first();
}

/** Update the contact from the pre-chat form (only fills in what's given). */
/**
 * Update the contact from the pre-chat form (only fills in what's given). If
 * the email or phone belongs to someone we already know (another channel, an
 * earlier visit), this visitor is merged into that contact.
 */
export async function updateProfile(repo, contact, profile) {
  const ws = await db('workspaces').where({ id: repo.workspaceId }).first('country');
  const patch = {};
  if (profile.name) patch.name = profile.name;
  if (profile.email) patch.email = profile.email.toLowerCase();
  if (profile.phone) patch.phone_e164 = normalizePhone(profile.phone, ws?.country) ?? null;
  const dupe =
    patch.email || patch.phone_e164
      ? await findDuplicate(repo, { email: patch.email, phone: patch.phone_e164 }, contact.id)
      : null;
  if (dupe) {
    const merged = await mergeContacts(repo.workspaceId, dupe, contact);
    const keepPatch = { last_seen_at: now() };
    if (patch.name && !merged.name) keepPatch.name = patch.name;
    if (patch.email && !merged.email) keepPatch.email = patch.email;
    if (patch.phone_e164 && !merged.phone_e164) keepPatch.phone_e164 = patch.phone_e164;
    await repo.table('contacts').where({ id: dupe.id }).update(keepPatch);
    return dupe.id;
  }
  if (patch.email || patch.phone_e164)
    patch.lifecycle = db.raw("IF(lifecycle = 'customer', 'customer', 'lead')");
  patch.last_seen_at = now();
  await repo.table('contacts').where({ id: contact.id }).update(patch);
  if (patch.email || patch.phone_e164) {
    emit('lead.captured', {
      workspaceId: repo.workspaceId,
      contactId: contact.id,
      source: 'widget',
    });
  }
  return contact.id;
}

/**
 * Start or resume a visitor's conversation. A valid token for this bot resumes
 * it; otherwise a new conversation is opened for this visitor.
 */
export async function startSession({
  bot,
  workspace,
  visitorId,
  token,
  profile = {},
  page,
  mode,
  popup = null,
}) {
  const repo = scoped(db, Number(workspace.id));
  const claims = verifyVisitorToken(token);
  let conv = null;
  if (claims && claims.bot === bot.public_id) {
    conv = await repo
      .table('conversations')
      .where({ public_id: claims.conversation })
      .whereNull('deleted_at')
      .first();
  }
  const vid = conv ? claims.visitor : visitorId;
  const contact = conv
    ? await repo.table('contacts').where({ id: conv.contact_id }).first()
    : await findOrCreateContact(repo, vid);
  if (!conv) {
    const channel = await ensureWebChannel(workspace, bot);
    const publicId = newPublicId();
    await repo.insert('conversations', {
      public_id: publicId,
      channel_id: channel.id,
      contact_id: contact.id,
      bot_id: bot.id,
      status: 'open',
      meta: JSON.stringify({ page: page ?? null, mode: mode ?? 'widget' }),
    });
    conv = await repo.table('conversations').where({ public_id: publicId }).first();
    // Started from a popup (D-140): its message opens the thread, so the team sees what was offered.
    const p = findPopup(widgetConfig(bot), popup);
    if (p) {
      await repo.table('conversations').where({ id: conv.id }).update({ popup_id: p.id });
      await addMessage(conv, {
        direction: 'out',
        sender: 'bot',
        body: p.message,
        payload: { popup: p.id },
      });
      if (mode !== 'preview') await countPopup(bot, p.id, 'chat');
      conv = await repo.table('conversations').where({ id: conv.id }).first();
    }
  }
  let current = contact;
  if (Object.values(profile).some(Boolean)) {
    const id = await updateProfile(repo, contact, profile);
    current = await repo.table('contacts').where({ id }).first();
    // The visitor filled in the "Before we start" form: say we got it.
    const text = preChatThanks(widgetConfig(bot), profile.name);
    if (text)
      await addMessage(conv, {
        direction: 'out',
        sender: 'bot',
        body: text,
        payload: { preChat: true },
      });
  }
  return {
    conversation: conv,
    contact: current,
    token: signVisitorToken({ conversation: conv.public_id, bot: bot.public_id, visitor: vid }),
  };
}

/** Thank-you line after the pre-chat form ('' turns it off). `{name}` is the visitor's first name. */
export function preChatThanks(cfg, name) {
  const tpl = cfg.preChat?.thanks ?? '';
  if (!tpl.trim()) return '';
  const first =
    String(name ?? '')
      .trim()
      .split(/\s+/)[0] ?? '';
  return tpl
    .replace(/\s*\{name\}/g, first ? ` ${first}` : '')
    .replace(/^[\s,]+/, '')
    .replace(/\s+([!,.?])/g, '$1');
}

/** Resolve a widget token to its conversation (and check it belongs to this bot). */
export async function conversationFromToken(bot, token) {
  const claims = verifyVisitorToken(token);
  if (!claims || claims.bot !== bot.public_id) {
    throw new AppError('WIDGET_TOKEN', 'Your chat session expired. Please refresh the page.', 401);
  }
  const conv = await scoped(db, Number(bot.workspace_id))
    .table('conversations')
    .where({ public_id: claims.conversation })
    .whereNull('deleted_at')
    .first();
  if (!conv)
    throw new AppError('WIDGET_TOKEN', 'Your chat session expired. Please refresh the page.', 401);
  return conv;
}

export function publicMessage(m, files = [], avatars = null) {
  const payload = json(m.payload) ?? {};
  return {
    id: m.public_id,
    from: m.sender === 'contact' ? 'visitor' : m.sender,
    type: m.type,
    text: m.body ?? '',
    citations: json(m.citations) ?? [],
    files: files.map((f) => ({
      id: f.public_id,
      name: f.filename,
      mime: f.mime,
      size: Number(f.size),
      url: signedUrl(f.storage_key, 3600),
    })),
    agentName: payload.agentName ?? null,
    agentAvatar:
      m.sender === 'agent' && m.sender_user_id
        ? absUrl(avatars?.get(m.sender_user_id)) || null
        : null,
    buttons: payload.buttons ?? null,
    cards: payload.cards ?? null,
    link: payload.link ?? null,
    seconds: payload.voiceSeconds ?? null,
    at: m.created_at,
  };
}

/** Messages the visitor can see (no internal notes), oldest first, after a message id. */
export async function listMessages(conv, { after = null, limit = 100 } = {}) {
  const repo = scoped(db, Number(conv.workspace_id));
  let q = repo
    .table('messages')
    .where({ conversation_id: conv.id })
    .whereNotIn('type', ['note', 'event'])
    .orderBy('id', 'asc')
    .limit(limit);
  if (after) {
    const ref = await repo
      .table('messages')
      .where({ public_id: after, conversation_id: conv.id })
      .first('id');
    if (ref) q = q.where('messages.id', '>', ref.id);
  }
  const rows = await q;
  const files = rows.length
    ? await db('message_attachments as a')
        .join('files as f', 'f.id', 'a.file_id')
        .whereIn(
          'a.message_id',
          rows.map((r) => r.id),
        )
        .select('a.message_id', 'f.public_id', 'f.filename', 'f.mime', 'f.size', 'f.storage_key')
    : [];
  // Teammates' current photos (so a new photo shows on their earlier replies too).
  const people = [
    ...new Set(rows.filter((r) => r.sender === 'agent').map((r) => r.sender_user_id)),
  ].filter(Boolean);
  const avatars = new Map(
    people.length
      ? (await db('users').whereIn('id', people).select('id', 'avatar_url')).map((u) => [
          u.id,
          u.avatar_url,
        ])
      : [],
  );
  return rows.map((m) =>
    publicMessage(
      m,
      files.filter((f) => f.message_id === m.id),
      avatars,
    ),
  );
}

/** Insert a message and update the conversation's counters; pushes it to the inbox in real time. */
export async function addMessage(
  conv,
  {
    direction,
    sender,
    type = 'text',
    body = null,
    payload = null,
    citations = null,
    confidence = null,
    fileIds = [],
    senderUserId = null,
  },
) {
  const repo = scoped(db, Number(conv.workspace_id));
  const publicId = newPublicId();
  const [id] = await repo.insert('messages', {
    public_id: publicId,
    conversation_id: conv.id,
    direction,
    sender,
    sender_user_id: senderUserId,
    type,
    body,
    payload: payload ? JSON.stringify(payload) : null,
    citations: citations ? JSON.stringify(citations) : null,
    ai_confidence: confidence,
  });
  if (fileIds.length) {
    await repo.insert(
      'message_attachments',
      fileIds.map((fid) => ({ message_id: id, file_id: fid })),
    );
  }
  const inbound = direction === 'in';
  await repo
    .table('conversations')
    .where({ id: conv.id })
    .update({
      last_message_at: now(),
      ...(inbound
        ? {
            last_inbound_at: now(),
            unread: db.raw('unread + 1'),
            status: db.raw("IF(status = 'closed', 'open', status)"),
            closed_at: null,
          }
        : {}),
    });
  if (inbound)
    emit('message.received', {
      workspaceId: conv.workspace_id,
      conversationId: conv.id,
      contactId: conv.contact_id,
    });
  const row = await repo.table('messages').where({ id }).first();
  // Anything said to the customer on a messaging channel is queued for delivery there.
  if (direction === 'out' && !['note', 'event'].includes(type)) await queueOutbound(conv, row);
  const files = fileIds.length
    ? await db('files')
        .whereIn('id', fileIds)
        .select('public_id', 'filename', 'mime', 'size', 'storage_key')
    : [];
  const msg = publicMessage(row, files);
  emitToWorkspace(conv.workspace_id, 'message.new', {
    conversationId: conv.public_id,
    message: msg,
  });
  return { row, message: msg };
}

const HANDOFF_LABEL = {
  asked: 'asked for a person',
  manual: 'asked for a person',
  abuse: 'used abusive language',
  sentiment: 'sounds unhappy',
  high_value: 'is a high-value enquiry',
  low_confidence: 'asked something the assistant couldn’t answer',
  ai_unavailable: 'couldn’t get an automatic reply',
  offline: 'left a message while you were closed',
  keyword: 'mentioned something you asked to handle yourself',
};

/** Flag a conversation for a human. Pauses the bot when the visitor asked for a person. */
export async function handoff(conv, reason) {
  const repo = scoped(db, Number(conv.workspace_id));
  const fresh = await repo.table('conversations').where({ id: conv.id }).first();
  const pause = ['asked', 'manual', 'abuse'].includes(reason);
  // Already with a person: only escalate further when this request pauses the bot.
  if (fresh.handoff_reason && (fresh.bot_paused || !pause)) return false;

  await repo
    .table('conversations')
    .where({ id: conv.id })
    .update({ handoff_reason: reason, status: 'open', ...(pause ? { bot_paused: true } : {}) });
  const open = await repo
    .table('handoffs')
    .where({ conversation_id: conv.id })
    .whereNull('resolved_at')
    .first('id');
  if (!open) await repo.insert('handoffs', { conversation_id: conv.id, reason });
  const contact = await repo
    .table('contacts')
    .where({ id: conv.contact_id })
    .first('name', 'email');
  const who = contact?.name || contact?.email || 'A website visitor';
  const ws = await db('workspaces').where({ id: conv.workspace_id }).first('public_id');
  const assignee = fresh.assigned_user_id ?? (await autoAssign(fresh));
  const payload = {
    type: 'handoff',
    title: `${who} ${HANDOFF_LABEL[reason] ?? 'needs a person'}`,
    body: 'Open the conversation to reply.',
    link: `/app/w/${ws.public_id}/inbox/${conv.public_id}`,
    data: { conversationId: conv.public_id, reason },
  };
  // The assignee hears about it; with nobody assigned, everyone who can reply does.
  if (assignee) await notify({ ...payload, userId: assignee, workspaceId: conv.workspace_id });
  else await notifyWorkspace(conv.workspace_id, ['owner', 'admin', 'agent'], payload);
  emitToWorkspace(conv.workspace_id, 'conversation.updated', {
    conversationId: conv.public_id,
    handoffReason: reason,
    botPaused: pause || Boolean(fresh.bot_paused),
  });
  emit('conversation.handoff', { workspaceId: conv.workspace_id, conversationId: conv.id, reason });
  return true;
}

function historyFrom(rows) {
  return rows
    .filter((m) => m.type === 'text' && m.body && m.sender !== 'system')
    .map((m) => ({ role: m.sender === 'contact' ? 'user' : 'assistant', content: m.body }));
}

/**
 * Handle one visitor message: store it, then (unless a person has taken over)
 * stream the AI reply through onEvent and store that too.
 * Events: {type:'ack', message} {type:'meta'} {type:'delta', text} {type:'reset'}
 *         {type:'done', message, handoff} {type:'queued', message?}
 */
const BUTTON_MAX = 20; // WhatsApp and Messenger cut button titles at 20 characters

/** Shorten at a word boundary: "What are your opening hours?" → "What are your…". */
function shortLabel(text, max) {
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 1);
  const space = cut.lastIndexOf(' ');
  return `${(space > max / 2 ? cut.slice(0, space) : cut).replace(/[\s,.;:?!-]+$/, '')}…`;
}

/**
 * The bot's quick replies as messaging buttons (max 3). If one is too long for a button, the full
 * questions are also listed, numbered, in the message, and the buttons show "1. What are your…".
 * @param {string[]} replies
 */
export function quickReplyButtons(replies) {
  const list = (replies ?? []).filter(Boolean).slice(0, 3);
  if (!list.length) return null;
  const long = list.some((q) => q.length > BUTTON_MAX);
  return {
    buttons: list.map((q, i) => ({
      id: `qr_${i}`,
      title: long ? shortLabel(`${i + 1}. ${q}`, BUTTON_MAX) : q,
    })),
    text: long ? `\n\n${list.map((q, i) => `${i + 1}. ${q}`).join('\n')}` : '',
  };
}

export async function visitorMessage({
  bot,
  workspace,
  conv,
  text,
  fileIds = [],
  onEvent = () => {},
  signal,
  channel = 'widget',
  inbound: stored = null,
  buttonId = null,
  voice = null,
}) {
  const body = String(text ?? '')
    .trim()
    .slice(0, 2000);
  if (!body && !fileIds.length && !stored)
    throw new AppError('EMPTY_MESSAGE', 'Type a message first', 422);
  const priorRows = await scoped(db, Number(workspace.id))
    .table('messages')
    .where({ conversation_id: conv.id })
    .orderBy('id', 'desc')
    .limit(12);
  // Messaging channels store the inbound message (with media) before calling us.
  if (stored) priorRows.shift();
  const inbound =
    stored ??
    (await addMessage(conv, {
      direction: 'in',
      sender: 'contact',
      type: voice ? 'audio' : fileIds.length ? 'file' : 'text',
      body: body || null,
      payload: voice ? { voiceSeconds: voice.seconds, transcribed: voice.transcribed } : null,
      fileIds,
    }));
  onEvent({ type: 'ack', message: inbound.message });
  await db('contacts').where({ id: conv.contact_id }).update({ last_seen_at: now() });

  const fresh = await db('conversations').where({ id: conv.id }).first();
  const w = widgetConfig(bot);
  const open = isOpen(w.businessHours, workspace.timezone);

  // A person has taken over, the bot is paused, or there's nothing for the AI to read.
  if (fresh.bot_paused || bot.status !== 'active' || !body) {
    let auto = null;
    if (!open && !priorRows.some((m) => m.sender === 'system' && m.type === 'text')) {
      auto = (
        await addMessage(conv, {
          direction: 'out',
          sender: 'system',
          body: w.businessHours.offlineMessage,
        })
      ).message;
    }
    onEvent({ type: 'queued', message: auto });
    return { queued: true };
  }

  // A quick-reply button (tapped, or answered with its number) asks its full question, even when
  // the button itself showed a shortened label.
  const picked = buttonId ?? (await numberedChoice(conv, body));
  const qr = /^qr_(\d+)$/.exec(picked ?? '');
  const ask = (qr && w.quickReplies[Number(qr[1])]) || body;

  // Shop, orders and bookings: button taps and clear intents are handled without the AI.
  const action = await chatAction({ workspace, conv, text: ask, buttonId, channel });
  if (action) {
    const { message } = await addMessage(conv, {
      direction: 'out',
      sender: 'bot',
      body: action.body,
      payload: action.payload,
    });
    onEvent({ type: 'reset' });
    onEvent({ type: 'done', message, handoff: null });
    return { message, handoff: null };
  }

  // A message that asks for something a form covers gets the form (D-143).
  if (!buttonId) {
    const { offerForm } = await import('../forms/service.js');
    const sent = await offerForm(conv, ask);
    if (sent) {
      const message = sent;
      onEvent({ type: 'reset' });
      onEvent({ type: 'done', message, handoff: null });
      return { message, handoff: null };
    }
  }

  const rules = await inboxRules(workspace.id);
  const keyword = matchesKeyword(ask, rules.handoffKeywords);
  if (keyword) await handoff(conv, 'keyword');

  let result;
  try {
    result = await respond({
      workspace,
      bot,
      message: ask,
      history: historyFrom(priorRows.slice().reverse()),
      channel,
      contactId: conv.contact_id,
      onEvent: (e) => {
        if (e.type === 'delta' || e.type === 'reset') onEvent(e);
      },
      signal,
    });
  } catch (err) {
    if (signal?.aborted) throw err;
    // Quota, spend cap, provider outage: tell the visitor a person will reply and alert the team.
    logger.warn({ err: err.message, code: err.code, bot: bot.public_id }, 'widget AI reply failed');
    const reply = open
      ? 'Thanks for your message! A member of our team will reply here shortly.'
      : w.businessHours.offlineMessage;
    onEvent({ type: 'reset' });
    onEvent({ type: 'delta', text: reply });
    const { message } = await addMessage(conv, { direction: 'out', sender: 'system', body: reply });
    await handoff(conv, 'ai_unavailable');
    onEvent({ type: 'done', message, handoff: 'ai_unavailable' });
    return { queued: true };
  }

  const cited = result.citations
    .map((n) => result.sources[n - 1])
    .filter((s) => s?.url)
    .map((s) => ({ title: s.title, url: s.url }));
  // On messaging channels the first reply offers the bot's quick replies as buttons.
  const firstReply = !priorRows.some((m) => m.sender === 'bot');
  // A business that sells airtime, data or tokens offers "Buy airtime"-style buttons that start
  // the purchase instead (D-168): buying is what most of its customers came for.
  const starters =
    channel !== 'widget' && channel !== 'voice' && firstReply && commerceSettings(workspace).enabled
      ? await utilityStarters(workspace)
      : [];
  const suggestions = starters.length
    ? { buttons: starters, text: '' }
    : channel !== 'widget' && firstReply
      ? quickReplyButtons(w.quickReplies)
      : null;
  const buttons = suggestions?.buttons ?? null;
  // Shopping questions get matching product cards (widget) or a numbered list with buttons.
  const products = await productCardsFor(workspace, conv, ask, channel, result.answer);
  const payload = products
    ? {
        cards: products.cards ?? null,
        buttons: products.buttons,
        options: products.options,
        ...(products.cardsText
          ? { cardsText: products.cardsText, cardButtons: products.cardButtons }
          : {}),
      }
    : buttons
      ? { buttons, options: buttons }
      : null;
  // Voice-note reply (D-219): the assistant speaks its answer when the customer spoke, or always.
  // WhatsApp gets an Ogg Opus voice note, sent just before the written answer (D-220).
  const spoken =
    ['widget', 'whatsapp'].includes(channel) &&
    (w.voiceReplies === 'always' || (w.voiceReplies === 'voice' && voice))
      ? await speakReply(workspace, bot, conv, result.answer, channel).catch((err) => {
          logger.warn({ err: err.message }, 'voice reply failed');
          return null;
        })
      : null;
  const { message } = await addMessage(conv, {
    direction: 'out',
    sender: 'bot',
    fileIds: spoken ? [spoken.fileId] : [],
    body: products?.text
      ? `${result.answer}${products.text}`
      : `${result.answer}${(!products && suggestions?.text) || ''}`,
    citations: cited.length ? cited : null,
    confidence: result.confidence,
    payload: spoken ? { ...payload, voiceSeconds: spoken.seconds, voiceReply: true } : payload,
  });
  let handoffReason = result.handoff;
  if (handoffReason === 'sentiment' && !rules.handoffOnNegativeSentiment) handoffReason = null;
  if (handoffReason === 'low_confidence' && !rules.handoffOnLowConfidence) handoffReason = null;
  if (!open && handoffReason === 'low_confidence') handoffReason = 'offline';
  if (handoffReason) await handoff(conv, handoffReason);
  onEvent({ type: 'done', message, handoff: handoffReason });
  return { message, handoff: handoffReason };
}

/** Words to say aloud: no citation marks, links or markdown. */
export function speakableText(text) {
  return String(text ?? '')
    .replace(/\[\d+\]/g, '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/[*_#`>]+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 1200);
}

/** Turn a reply into a stored voice note. Null when no speech is available. */
async function speakReply(workspace, bot, conv, answer, channel = 'widget') {
  const text = speakableText(answer);
  if (!text) return null;
  const tts = await resolveSpeech(workspace);
  if (!tts?.driver.speak) return null;
  const t0 = Date.now();
  const { audio, mime } = await tts.driver.speak(text, {
    model: tts.model,
    voice: tts.voice,
    format: channel === 'whatsapp' ? 'opus' : 'mp3',
  });
  const file = await storeUpload({
    buffer: audio,
    filename: `reply.${{ 'audio/wav': 'wav', 'audio/ogg': 'ogg' }[mime] ?? 'mp3'}`,
    allowed: ['audio/mpeg', 'audio/wav', 'audio/x-wav', 'audio/ogg', 'audio/opus'],
    maxBytes: 8 * 1024 * 1024,
    workspaceId: workspace.id,
    purpose: `chat:${conv.public_id}`,
    forceMime: mime,
  });
  // About 15 characters a second of speech.
  const seconds = Math.max(1, Math.round(text.length / 15));
  const ai = await getSetting('ai');
  await recordUsage({
    workspaceId: workspace.id,
    botId: bot.id,
    kind: 'tts',
    provider: tts.keySource === 'mock' ? 'mock' : 'openai',
    model: tts.model,
    units: seconds,
    costMicros:
      tts.keySource === 'mock' ? 0 : Math.round(((ai.ttsUsdPerMinute ?? 0) * 1e6 * seconds) / 60),
    keySource: tts.keySource,
    latencyMs: Date.now() - t0,
  });
  const row = await db('files').where({ public_id: file.id }).first('id');
  return { fileId: row.id, seconds };
}

/** Email the visitor a copy of the conversation. */
export async function emailTranscript({ bot, workspace, conv, email }) {
  const repo = scoped(db, Number(workspace.id));
  const contact = await repo.table('contacts').where({ id: conv.contact_id }).first();
  if (!contact.email) await updateProfile(repo, contact, { email });
  const msgs = await listMessages(conv, { limit: 500 });
  const who = {
    visitor: 'You',
    bot: widgetConfig(bot).title || bot.name,
    agent: workspace.name,
    system: workspace.name,
  };
  const transcript = msgs
    .map(
      (m) =>
        `<p style="margin:0 0 10px"><strong>${escapeHtml(m.agentName || who[m.from] || m.from)}</strong> <span style="color:#6b7280;font-size:12px">${escapeHtml(new Date(m.at).toISOString().slice(0, 16).replace('T', ' '))} UTC</span><br>${escapeHtml(m.text.replace(/\s*\[\d{1,2}\]/g, '')).replace(/\n/g, '<br>') || escapeHtml(m.files.map((f) => f.name).join(', '))}</p>`,
    )
    .join('');
  await sendTemplate(
    'chat_transcript',
    email,
    { business: workspace.name, transcript },
    { workspaceId: workspace.id },
  );
}
