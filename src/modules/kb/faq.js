/**
 * kb.suggest_faqs: propose FAQ pairs grounded in the bot's knowledge. They are
 * saved as "suggested" for the owner to approve, edit or dismiss.
 */
import { db } from '../../db/knex.js';
import { registerJob } from '../../jobs/registry.js';
import { newPublicId } from '../../lib/ids.js';
import { sentences, terms } from '../../lib/text.js';
import { logger } from '../../lib/logger.js';
import { getSetting } from '../platform/settings.service.js';
import { resolveChat } from '../ai/resolve.js';
import { recordUsage, chatCostMicros } from '../ai/metering.js';
import { emitToWorkspace } from '../../realtime/io.js';
import { notify } from '../notifications/service.js';

const RULES = [
  [
    /\b(deliver|delivery|dispatch|shipping)\b/i,
    'Do you offer delivery, and how much does it cost?',
  ],
  [/\b(open|opening|hours|close|closing)\b/i, 'What are your opening hours?'],
  [/\b(located|address|find us|visit us|street|road)\b/i, 'Where are you located?'],
  [/\b(refund|return|exchange)\b/i, 'What is your returns and refunds policy?'],
  [/\b(book|appointment|reservation|schedule)\b/i, 'How do I book an appointment?'],
  [/\b(pay|payment|transfer|card|pos|cash)\b/i, 'How can I pay?'],
  [/\b(insurance|insurer)\b/i, 'Which insurance do you accept?'],
  [/\b(warranty|guarantee)\b/i, 'Do you offer a warranty?'],
  [
    /\b(emergency|same[- ]day|24\/7|after hours)\b/i,
    'Do you handle emergencies or same-day requests?',
  ],
  [/\b(price|cost|₦|\$|naira)\b/i, 'How much do your services cost?'],
];

/** Heuristic suggestions used in Demo Mode (no model call). */
export function heuristicFaqs(chunks, max = 8) {
  const out = [];
  const seen = new Set();
  for (const [re, question] of RULES) {
    if (out.length >= max) break;
    for (const c of chunks) {
      const s = sentences(c.content).filter((x) => re.test(x) && x.length > 30 && x.length < 400);
      if (s.length && !seen.has(question)) {
        seen.add(question);
        out.push({ question, answer: s.slice(0, 2).join(' ') });
        break;
      }
    }
  }
  return out;
}

function parseJsonArray(text) {
  const m = String(text).match(/\[[\s\S]*\]/);
  if (!m) return [];
  try {
    const arr = JSON.parse(m[0]);
    return Array.isArray(arr)
      ? arr
          .filter((x) => x?.question && x?.answer)
          .map((x) => ({
            question: String(x.question).slice(0, 300),
            answer: String(x.answer).slice(0, 2000),
          }))
      : [];
  } catch {
    return [];
  }
}

registerJob('kb.suggest_faqs', async ({ botId, userId }) => {
  const bot = await db('bots').where({ id: botId }).whereNull('deleted_at').first();
  if (!bot) return;
  const workspace = await db('workspaces').where({ id: bot.workspace_id }).first();
  const chunks = await db('kb_chunks as c')
    .join('kb_sources as s', 's.id', 'c.source_id')
    .where('c.bot_id', bot.id)
    .whereNull('s.deleted_at')
    .orderByRaw('c.source_id, c.ordinal')
    .limit(400)
    .select('c.content', 'c.heading');
  if (!chunks.length) return;
  // Spread the sample across sources.
  const step = Math.max(1, Math.floor(chunks.length / 14));
  const sample = chunks.filter((_, i) => i % step === 0).slice(0, 14);
  const existing = new Set(
    (await db('kb_qa_pairs').where({ bot_id: bot.id }).pluck('question')).map((q) =>
      terms(q).join(' '),
    ),
  );

  let pairs;
  const ai = await getSetting('ai');
  const resolved = await resolveChat(workspace, { provider: bot.provider, model: bot.model });
  if (resolved.keySource === 'mock') {
    pairs = heuristicFaqs(sample);
  } else {
    const kb = sample.map((c, i) => `[${i + 1}] ${c.heading ?? ''}\n${c.content}`).join('\n\n');
    const res = await resolved.driver.chat({
      model: resolved.model,
      system:
        'You write FAQ entries for a business’s customer-service assistant. Use only facts stated in <kb>; never invent prices, hours or policies. Return only a JSON array of {"question": string, "answer": string} with up to 8 items, written the way customers ask and answered in 1-3 short sentences.',
      messages: [{ role: 'user', content: `<kb>\n${kb}\n</kb>\n\nWrite the FAQ JSON now.` }],
      maxTokens: 3000,
    });
    pairs = parseJsonArray(res.text);
    await recordUsage({
      workspaceId: workspace.id,
      botId: bot.id,
      kind: 'chat',
      provider: resolved.provider,
      model: resolved.model,
      input: res.usage.input,
      output: res.usage.output,
      costMicros: chatCostMicros(ai, resolved.model, res.usage.input, res.usage.output),
      keySource: resolved.keySource,
    });
  }
  const fresh = pairs.filter((p) => !existing.has(terms(p.question).join(' ')));
  for (const p of fresh) {
    await db('kb_qa_pairs').insert({
      public_id: newPublicId(),
      workspace_id: workspace.id,
      bot_id: bot.id,
      question: p.question,
      answer: p.answer,
      origin: 'suggested',
      status: 'suggested',
    });
  }
  logger.info({ botId, suggested: fresh.length }, 'FAQ suggestions created');
  emitToWorkspace(workspace.id, 'kb:faqs', { botId: bot.public_id, count: fresh.length });
  if (userId) {
    await notify({
      userId,
      workspaceId: workspace.id,
      type: 'kb.faqs',
      title: fresh.length
        ? `${fresh.length} FAQ suggestions are ready for ${bot.name}`
        : `No new FAQ suggestions for ${bot.name}`,
      body: fresh.length
        ? 'Review them and add the good ones to your knowledge base.'
        : 'Your Q&A already covers what we found.',
      link: `bots/${bot.public_id}/qa`,
    });
  }
});
