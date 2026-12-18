/**
 * The one entry point every channel uses to get an AI reply (playground now;
 * widget, WhatsApp, SMS, email and voice in later phases).
 *
 * respond() streams events through onEvent:
 *   { type: 'meta', sources, confidence, mode }
 *   { type: 'delta', text }
 *   { type: 'reset' }                 (failover after partial output)
 *   { type: 'done', ...result }
 */
import { db } from '../../db/knex.js';
import { sha256 } from '../../lib/crypto.js';
import { newPublicId } from '../../lib/ids.js';
import { redactPII } from '../../lib/text.js';
import { logger } from '../../lib/logger.js';
import { AppError } from '../../lib/errors.js';
import { isTransient } from '../../adapters/http.js';
import { NO_ANSWER } from '../../adapters/ai/mock.js';
import { getSetting } from '../platform/settings.service.js';
import { retrieve } from '../kb/retrieval.js';
import { resolveChat, workspaceKey, platformKey } from './resolve.js';
import { buildDriver } from './drivers.js';
import { recordUsage, chatCostMicros } from './metering.js';
import { markKeyInvalid } from './keys.service.js';
import { actionsFor, toolsOf, runAction, MAX_ROUNDS } from './actions.js';
import {
  abuseCheck,
  botConfig,
  buildSystemPrompt,
  handoffIntent,
  leaksSecrets,
  looksLikeInjection,
  newCanary,
} from './guardrails.js';

const GREETING =
  /^\s*(hi|hello|hey|good (morning|afternoon|evening)|howdy|hiya|bawo|sannu|ndewo|how far)\b[\s!.?]*$/i;
const MAX_HISTORY = 10;

/**
 * Live context providers (D-133): modules add up-to-the-second facts to the prompt without waiting
 * for the knowledge base to re-index (e.g. commerce adds the products a question is about).
 * Each returns retrieval-shaped items; a failing provider is skipped.
 */
const CONTEXT_PROVIDERS = [];
export function registerContextProvider(fn) {
  CONTEXT_PROVIDERS.push(fn);
}
async function liveContext(workspace, text, channel) {
  const out = [];
  for (const fn of CONTEXT_PROVIDERS) {
    try {
      out.push(...((await fn({ workspace, text, channel })) ?? []));
    } catch (err) {
      logger.warn({ err: err.message }, 'live context provider failed');
    }
  }
  return out;
}

async function moderate(workspace, text, ai) {
  const extra = ai.moderation?.extraBlockedWords ?? [];
  const local = abuseCheck(text, extra);
  if (local.flagged || !ai.moderation?.useProvider) return local;
  // Provider moderation when an OpenAI key is around (it is free); never block on its failure.
  try {
    const key = (await workspaceKey(workspace.id, 'openai')) || (await platformKey('openai'));
    if (!key) return local;
    return await buildDriver('openai', key, ai).moderate(text);
  } catch (err) {
    logger.debug({ err: err.message }, 'moderation unavailable');
    return local;
  }
}

async function logUnanswered({ workspace, bot, question, answer, confidence, channel, redact }) {
  const q = (redact ? redactPII(question) : question).slice(0, 1000);
  const hash = sha256(q.toLowerCase().replace(/\s+/g, ' ').trim());
  await db.raw(
    `INSERT INTO unanswered_questions (public_id, workspace_id, bot_id, question, question_hash, answer_given, confidence, channel, last_asked_at)
     VALUES (?,?,?,?,?,?,?,?,NOW(3))
     ON DUPLICATE KEY UPDATE times_asked = times_asked + 1, last_asked_at = NOW(3), answer_given = VALUES(answer_given),
       confidence = VALUES(confidence), status = IF(status = 'ignored', 'ignored', 'open')`,
    [
      newPublicId(),
      workspace.id,
      bot.id,
      q,
      hash,
      answer ? (redact ? redactPII(answer) : answer).slice(0, 4000) : null,
      confidence,
      channel,
    ],
  );
  const row = await db('unanswered_questions')
    .where({ bot_id: bot.id, question_hash: hash })
    .first('public_id');
  return row?.public_id ?? null;
}

/**
 * @param {{workspace: object, bot: object, message: string, history?: Array<{role: string, content: string}>,
 *   channel?: string, contactId?: number|null, onEvent?: (e: object) => void, signal?: AbortSignal}} input
 */
export async function respond({
  workspace,
  bot,
  message,
  history = [],
  channel = 'playground',
  contactId = null,
  onEvent = () => {},
  signal,
  // What to search the knowledge base with when it differs from the message (a phone follow-up
  // like "how much is it?" is searched with the question before it, D-164).
  searchText = null,
}) {
  const started = Date.now();
  const ai = await getSetting('ai');
  const { persona, guardrails } = botConfig(bot);
  const redact = guardrails.piiRedaction || guardrails.healthcare;
  const text = String(message ?? '')
    .trim()
    .slice(0, 2000);
  if (!text) throw new AppError('EMPTY_MESSAGE', 'Type a message first', 422);

  const finish = (result) => {
    const out = { latencyMs: Date.now() - started, ...result };
    onEvent({ type: 'done', ...out });
    return out;
  };
  const say = (reply, extra = {}) => {
    onEvent({ type: 'meta', sources: [], confidence: null, mode: null });
    onEvent({ type: 'delta', text: reply });
    return finish({
      answer: reply,
      answerable: true,
      citations: [],
      sources: [],
      confidence: null,
      handoff: null,
      usage: null,
      provider: null,
      model: null,
      keySource: null,
      flags: [],
      ...extra,
    });
  };

  // 1. Greetings don't need the model or the KB.
  if (GREETING.test(text) && !history.length) return say(persona.greeting, { flags: ['greeting'] });

  // 2. Abuse / profanity → calm reply and escalate to a human.
  if (guardrails.profanityFilter) {
    const mod = await moderate(workspace, text, ai);
    if (mod.flagged) {
      return say(
        'I want to help, but let’s keep things respectful. I’m bringing in a member of our team.',
        { handoff: 'abuse', flags: ['abuse', ...mod.categories] },
      );
    }
  }

  // 3. Explicit request for a person.
  const intent = handoffIntent(text);
  if (intent === 'asked') return say(persona.handoffMessage, { handoff: 'asked' });

  const flags = [];
  if (looksLikeInjection(text)) flags.push('injection_attempt');

  // 4. Retrieve, plus live facts from other modules (products, prices, stock: D-133).
  const query =
    String(searchText ?? '')
      .trim()
      .slice(0, 2000) || text;
  const retrieval = await retrieve(workspace, bot, query);
  const live = await liveContext(workspace, query, channel);
  if (live.length) {
    retrieval.items = [...live, ...retrieval.items];
    retrieval.confidence = Math.max(retrieval.confidence ?? 0, 0.6);
  }
  const sources = retrieval.items.map((it, i) => ({
    n: i + 1,
    title: it.title,
    url: it.url,
    kind: it.kind,
    sourceType: it.sourceType,
    snippet: it.text.slice(0, 280),
    score: Math.round(it.score * 10000) / 10000,
    cos: it.cos == null ? null : Math.round(it.cos * 1000) / 1000,
  }));
  onEvent({ type: 'meta', sources, confidence: retrieval.confidence, mode: retrieval.mode });

  // 5. Ask the model (with failover).
  const canary = newCanary();
  const system = buildSystemPrompt({
    promptBase: ai.promptBase,
    workspace,
    bot,
    items: retrieval.items,
    canary,
    channel,
  });
  const messages = [
    ...history.slice(-MAX_HISTORY).map((m) => ({
      role: m.role === 'assistant' ? 'assistant' : 'user',
      content: String(m.content).slice(0, 4000),
    })),
    { role: 'user', content: text },
  ];
  const context = retrieval.items.map((it, i) => ({
    n: i + 1,
    title: it.title,
    text: it.text,
    url: it.url,
  }));
  // Phone turns (D-129): optionally a cheaper model, and always a short reply.
  const guards = channel === 'voice' ? ((await getSetting('voice')).costGuards ?? {}) : null;
  const attempts = [
    { provider: bot.provider, model: guards?.voiceModel?.[bot.provider] || bot.model },
  ];
  if (bot.fallback_provider && bot.fallback_model)
    attempts.push({ provider: bot.fallback_provider, model: bot.fallback_model });

  // Custom actions (D-144): the business's own APIs, offered to the model as tools.
  const actionRows = await actionsFor(workspace, bot).catch(() => []);
  const tools = toolsOf(actionRows);
  const usedActions = [];
  let contact;
  const callAction = async (c) => {
    const a = actionRows.find((x) => x.name === c.name);
    if (!a) return JSON.stringify({ error: `Unknown action ${c.name}` });
    if (contact === undefined)
      contact = contactId
        ? ((await db('contacts').where({ id: contactId }).first()) ?? null)
        : null;
    usedActions.push(a.name);
    return runAction(a, c.input, { contact, channel });
  };

  let result = null;
  let used = null;
  let streamed = false;
  let lastErr = null;
  for (const [i, attempt] of attempts.entries()) {
    let resolved;
    try {
      resolved = await resolveChat(workspace, attempt);
    } catch (err) {
      // Keep the primary provider's reason (quota, plan, cap): it is the one the owner can act on.
      lastErr = lastErr ?? err;
      if (i === attempts.length - 1) throw lastErr;
      continue;
    }
    // Hold back the first characters until we know it isn't the NO_ANSWER marker.
    let buffer = '';
    let decided = false;
    const onDelta = (d) => {
      if (decided) {
        streamed = true;
        return onEvent({ type: 'delta', text: d });
      }
      buffer += d;
      const trimmed = buffer.trimStart();
      if (
        trimmed.length >= NO_ANSWER.length ||
        !NO_ANSWER.startsWith(trimmed.slice(0, NO_ANSWER.length))
      ) {
        decided = true;
        if (!trimmed.startsWith(NO_ANSWER)) {
          streamed = true;
          onEvent({ type: 'delta', text: buffer });
        }
      }
    };
    try {
      const t0 = Date.now();
      const canTools = tools.length && typeof resolved.driver.toolFollowUp === 'function';
      let convo = messages;
      let text = '';
      const total = { input: 0, output: 0 };
      for (let round = 0; ; round++) {
        result = await resolved.driver.chat({
          model: resolved.model,
          system,
          messages: convo,
          context,
          greeting: persona.greeting,
          ...(canTools ? { tools } : {}),
          maxTokens: guards?.replyMaxTokens
            ? Math.min(
                guards.replyMaxTokens,
                ai.providers?.[resolved.provider]?.maxTokens ?? Infinity,
              )
            : ai.providers?.[resolved.provider]?.maxTokens,
          onDelta,
          signal,
        });
        text += result.text;
        total.input += result.usage?.input ?? 0;
        total.output += result.usage?.output ?? 0;
        if (!canTools || !result.toolCalls?.length || round >= MAX_ROUNDS) break;
        const outputs = [];
        for (const c of result.toolCalls) outputs.push(await callAction(c));
        convo = [...convo, ...resolved.driver.toolFollowUp(result, outputs)];
      }
      result = { ...result, text, usage: total };
      used = { ...resolved, failover: i > 0, latencyMs: Date.now() - t0 };
      break;
    } catch (err) {
      lastErr = err;
      if (resolved.keySource === 'own' && (err.status === 401 || err.status === 403))
        await markKeyInvalid(workspace.id, resolved.provider, err.message);
      else if (resolved.keySource === 'own') {
        const { isCreditError, aiKeyOutOfCredit } = await import('../billing/owner-alerts.js');
        if (isCreditError(err)) await aiKeyOutOfCredit(workspace.id, resolved.provider);
      }
      const canRetry =
        i < attempts.length - 1 && (isTransient(err) || err.status === 401 || err.status === 403);
      logger.warn(
        {
          provider: resolved.provider,
          model: resolved.model,
          err: err.message,
          willRetry: canRetry,
        },
        'AI provider call failed',
      );
      if (!canRetry)
        throw new AppError(
          'AI_UNAVAILABLE',
          'The AI assistant is having trouble right now. Please try again in a moment.',
          503,
        );
      if (streamed) onEvent({ type: 'reset' });
      streamed = false;
    }
  }
  if (!result)
    throw lastErr ?? new AppError('AI_UNAVAILABLE', 'The AI assistant is unavailable', 503);

  // 6. Post-process.
  let answer = result.text.trim();
  let answerable = true;
  const outFlags = [...flags];
  if (answer.startsWith(NO_ANSWER) || result.stopReason === 'refusal' || !answer) {
    answerable = false;
    answer = answer.replace(NO_ANSWER, '').trim() || persona.fallbackMessage;
    if (result.stopReason === 'refusal') outFlags.push('refusal');
  }
  if (leaksSecrets(answer, canary)) {
    outFlags.push('leak_blocked');
    answer =
      'Sorry, I can’t share that. Is there anything else I can help you with about our products or services?';
  }
  if (!streamed) onEvent({ type: 'delta', text: answer });

  const threshold = guardrails.confidenceThreshold ?? ai.retrieval?.confidenceThreshold ?? 0.3;
  const lowConfidence = retrieval.confidence < threshold;
  let handoff = intent === 'sentiment' || intent === 'high_value' ? intent : null;
  if (!answerable && guardrails.handoffOnLowConfidence) handoff = handoff ?? 'low_confidence';

  let unansweredId = null;
  if (!answerable || (lowConfidence && !GREETING.test(text) && !usedActions.length)) {
    unansweredId = await logUnanswered({
      workspace,
      bot,
      question: text,
      answer: answerable ? answer : null,
      confidence: retrieval.confidence,
      channel,
      redact,
    });
  }

  const citations = [
    ...new Set([...answer.matchAll(/\[(\d{1,2})\]/g)].map((m) => Number(m[1]))),
  ].filter((n) => n >= 1 && n <= sources.length);
  const usage = result.usage;
  await recordUsage({
    workspaceId: workspace.id,
    botId: bot.id,
    kind: 'chat',
    provider: used.keySource === 'mock' ? 'mock' : used.provider,
    model: used.model,
    input: usage.input,
    output: usage.output,
    costMicros: chatCostMicros(ai, used.model, usage.input, usage.output),
    keySource: used.keySource,
    failover: used.failover,
    latencyMs: used.latencyMs,
  });

  return finish({
    answer,
    answerable,
    citations,
    sources,
    confidence: retrieval.confidence,
    lowConfidence,
    retrievalMode: retrieval.mode,
    handoff,
    unansweredId,
    usage,
    provider: used.provider,
    model: result.servedModel && used.keySource !== 'mock' ? result.servedModel : used.model,
    keySource: used.keySource,
    failover: used.failover,
    flags: outFlags,
    actions: usedActions,
  });
}
