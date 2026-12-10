/**
 * AI-first support tickets (D-117). A new ticket is answered by the platform's own support assistant
 * (the bot picked under Admin → Settings → Maintenance & site → Site chat, the same one behind
 * Help → Ask a question). A team member is brought in ("escalated") only when:
 *   - the assistant can't answer from what it knows (no answer, low confidence, AI error);
 *   - the customer asks for a person, is upset, or presses "Talk to a person";
 *   - the assistant has already replied `aiMaxReplies` times without the ticket being solved;
 *   - the ticket is a feature request (only people can decide on those).
 * Escalation assigns the least-busy support staff member, notifies them in the app and emails the
 * support address, and tells the customer a person is on it. Once a person replies, the AI stops.
 */
import { db } from '../../db/knex.js';
import { env } from '../../config/env.js';
import { logger } from '../../lib/logger.js';
import { enqueue } from '../../jobs/queue.js';
import { registerJob } from '../../jobs/registry.js';
import { sendTemplate } from '../mail/mailer.js';
import { notify } from '../notifications/service.js';
import { getSetting } from '../platform/settings.service.js';
import { builtinAssistant, guidesReady } from './assistant.js';
import { ARTICLES } from './articles.js';

const guideCount = () => ARTICLES.length;

/** Categories that always go to a person. */
const TEAM_CATEGORIES = ['feature'];
const STAFF_ROLES = ['owner', 'admin', 'support'];

export const ESCALATION_REASONS = {
  asked: 'The customer asked for a person',
  sentiment: 'The customer sounded upset',
  abuse: 'Abusive message',
  high_value: 'Possible large purchase or account question',
  no_answer: 'The assistant didn’t know the answer',
  low_confidence: 'The assistant wasn’t sure enough',
  ai_error: 'The assistant was unavailable',
  ai_limit: 'Still unsolved after the assistant’s replies',
  no_bot: 'No support assistant is set up',
  feature_request: 'Feature request',
  customer_button: 'The customer pressed “Talk to a person”',
};

/**
 * The platform's support assistant: the bot picked under Site chat, else the built-in assistant
 * trained on the help guides (D-118), created on first use.
 */
export async function supportBot() {
  const marketing = await getSetting('marketing');
  const botId = marketing?.siteChat?.mode === 'bot' ? marketing.siteChat.botId : null;
  if (botId) {
    const bot = await db('bots').where({ public_id: botId }).whereNull('deleted_at').first();
    const workspace = bot && (await db('workspaces').where({ id: bot.workspace_id }).first());
    if (workspace) return { bot, workspace, builtin: false };
  }
  try {
    return await builtinAssistant();
  } catch (err) {
    logger.warn({ err: err.message }, 'built-in support assistant unavailable');
    return null;
  }
}

/** For Admin → Support: is the assistant answering tickets, and which bot is it? */
export async function assistantStatus() {
  const help = await getSetting('help');
  const sb = await supportBot();
  return {
    enabled: help?.aiFirst !== false,
    ready: Boolean(sb),
    builtin: Boolean(sb?.builtin),
    training: sb?.builtin ? !(await guidesReady(sb.bot)) : false,
    guides: guideCount(),
    bot: sb ? { name: sb.bot.name, workspace: sb.workspace.name } : null,
  };
}

/** Whether new tickets go to the assistant first. */
export async function aiFirst() {
  const help = await getSetting('help');
  if (help?.aiFirst === false) return false;
  return Boolean(responder || (await supportBot()));
}

// Tests swap the model call with setTicketResponder(fn) — fn({ question, history, ticket }).
let responder = null;
export function setTicketResponder(fn) {
  responder = fn;
}

async function ask({ question, history, ticket }) {
  if (responder) return responder({ question, history, ticket });
  const sb = await supportBot();
  if (!sb) return null;
  const { respond } = await import('../ai/chat.service.js');
  return respond({
    workspace: sb.workspace,
    bot: sb.bot,
    message: question,
    history,
    channel: 'support',
  });
}

/** Turn "[1]" citations into a short "Read more" list with the sources' links. */
function withSources(answer, sources = [], citations = []) {
  const text = String(answer ?? '')
    .replace(/\s*\[\d{1,2}\]/g, '')
    .trim();
  const links = [...new Set(citations)]
    .map((n) => sources.find((s) => s.n === n))
    .filter((s) => s?.url)
    .slice(0, 3);
  if (!links.length) return text;
  return `${text}\n\nRead more:\n${links.map((s) => `• ${s.title || s.url}: ${s.url}`).join('\n')}`;
}

async function ticketUrl(t) {
  const ws = await db('workspaces').where({ id: t.workspace_id }).first('public_id');
  return `/app/w/${ws.public_id}/help/tickets/${t.public_id}`;
}

/** Support staff, least busy first (open team tickets assigned to them). */
async function pickStaff() {
  const staff = await db('users')
    .whereIn('platform_role', STAFF_ROLES)
    .whereNull('deleted_at')
    .select('id', 'platform_role');
  if (!staff.length) return null;
  const load = new Map(
    (
      await db('support_tickets')
        .whereIn(
          'assigned_to',
          staff.map((s) => s.id),
        )
        .whereNot({ status: 'solved' })
        .select('assigned_to')
        .count({ n: '*' })
        .groupBy('assigned_to')
    ).map((r) => [r.assigned_to, Number(r.n)]),
  );
  const rank = (s) => (s.platform_role === 'support' ? 0 : 1);
  staff.sort(
    (a, b) => (load.get(a.id) ?? 0) - (load.get(b.id) ?? 0) || rank(a) - rank(b) || a.id - b.id,
  );
  return staff[0].id;
}

async function staffEmails() {
  const help = await getSetting('help');
  if (help?.supportEmail) return [help.supportEmail];
  return db('users').whereIn('platform_role', STAFF_ROLES).whereNull('deleted_at').pluck('email');
}

/** Email the support address and notify the assigned staff member about a ticket that needs a person. */
export async function alertTeam(t, { headline, message }) {
  const ws = await db('workspaces').where({ id: t.workspace_id }).first('name');
  for (const to of await staffEmails())
    await sendTemplate('support_ticket', to, {
      name: 'team',
      number: t.number,
      subject: t.subject,
      headline: headline ?? `New ticket from ${ws?.name ?? 'a customer'}`,
      message,
      buttonUrl: `${env.APP_URL}/app/admin/support`,
      buttonLabel: 'Open in admin',
    });
  if (t.assigned_to)
    await notify({
      userId: t.assigned_to,
      type: 'support_ticket',
      title: `Ticket #${t.number} needs you: ${t.subject}`,
      body: String(message ?? '').slice(0, 140),
      link: '/app/admin/support',
      urgent: t.priority === 'high',
    });
}

/**
 * Hand a ticket to the team. `say` adds a message from the assistant telling the customer a person
 * will reply (left out when staff take over by replying themselves).
 */
export async function escalate(ticketId, reason, { say = true } = {}) {
  const t = await db('support_tickets').where({ id: ticketId }).first();
  if (!t || (t.handler === 'team' && t.escalated_at)) return t;
  const assignedTo = t.assigned_to ?? (await pickStaff());
  if (say)
    await db('support_ticket_messages').insert({
      ticket_id: t.id,
      author: 'bot',
      body:
        reason === 'feature_request'
          ? 'Thanks for the idea! I’ve passed it to our team; a person will reply here.'
          : 'I’ve passed this to our support team, and a person will reply here soon. You’ll also get an email when they do.',
    });
  await db('support_tickets').where({ id: t.id }).update({
    handler: 'team',
    ai_pending: false,
    status: 'open',
    escalated_at: new Date(),
    escalation_reason: reason,
    assigned_to: assignedTo,
    last_reply_at: new Date(),
  });
  const fresh = await db('support_tickets').where({ id: t.id }).first();
  const last = await db('support_ticket_messages')
    .where({ ticket_id: t.id, author: 'customer' })
    .orderBy('id', 'desc')
    .first('body');
  await alertTeam(fresh, {
    headline: `Ticket #${t.number} needs a person (${ESCALATION_REASONS[reason] ?? reason})`,
    message: last?.body ?? '',
  });
  return fresh;
}

/** Queue an AI answer for a ticket the assistant is handling. */
export async function queueAnswer(ticketId) {
  await db('support_tickets').where({ id: ticketId }).update({ ai_pending: true });
  await enqueue('help.ai_reply', { ticketId }, { queue: 'ai' });
}

/** Answer the customer's latest message, or bring in a person when the assistant can't. */
export async function answerTicket(ticketId, { tries = 0 } = {}) {
  const t = await db('support_tickets').where({ id: ticketId }).first();
  if (!t || t.handler !== 'ai' || t.status === 'solved') {
    if (t?.ai_pending)
      await db('support_tickets').where({ id: t.id }).update({ ai_pending: false });
    return t;
  }
  if (TEAM_CATEGORIES.includes(t.category)) return escalate(t.id, 'feature_request');
  const help = await getSetting('help');
  const max = Number(help?.aiMaxReplies ?? 3);
  if (t.ai_replies >= max) return escalate(t.id, 'ai_limit');

  const msgs = await db('support_ticket_messages').where({ ticket_id: t.id }).orderBy('id');
  const lastCustomer = [...msgs].reverse().find((m) => m.author === 'customer');
  if (!lastCustomer) return t;
  const earlier = msgs.filter((m) => m.id < lastCustomer.id && m.author !== 'staff');
  const history = earlier.map((m, i) => ({
    role: m.author === 'bot' ? 'assistant' : 'user',
    content: i === 0 && m.author === 'customer' ? `${t.subject}\n\n${m.body}` : m.body,
  }));
  const question = earlier.length ? lastCustomer.body : `${t.subject}\n\n${lastCustomer.body}`;

  // A freshly made built-in assistant is still reading the guides: wait for it (up to ~5 minutes).
  if (!responder && tries < 15) {
    const sb = await supportBot();
    if (sb?.builtin && !(await guidesReady(sb.bot))) {
      await enqueue(
        'help.ai_reply',
        { ticketId, tries: tries + 1 },
        { queue: 'ai', delayMs: 20_000 },
      );
      return t;
    }
  }

  let r;
  try {
    r = await ask({ question, history, ticket: t });
  } catch (err) {
    logger.warn({ err: err.message, ticket: t.number }, 'support assistant failed');
    return escalate(t.id, 'ai_error');
  }
  if (!r) return escalate(t.id, 'no_bot');
  const reason = r.handoff
    ? ['asked', 'sentiment', 'abuse', 'high_value'].includes(r.handoff)
      ? r.handoff
      : 'no_answer'
    : !r.answerable
      ? 'no_answer'
      : r.lowConfidence
        ? 'low_confidence'
        : null;
  if (reason) return escalate(t.id, reason);

  const body = withSources(r.answer, r.sources, r.citations);
  await db('support_ticket_messages').insert({ ticket_id: t.id, author: 'bot', body });
  await db('support_tickets')
    .where({ id: t.id })
    .update({
      ai_pending: false,
      ai_replies: t.ai_replies + 1,
      status: 'waiting',
      last_reply_at: new Date(),
    });

  // Tell the customer (they may have left the page).
  const link = await ticketUrl(t);
  if (t.user_id) {
    await notify({
      userId: t.user_id,
      workspaceId: t.workspace_id,
      type: 'support_reply',
      title: `Answer to your ticket: ${t.subject}`,
      body: body.slice(0, 140),
      link,
    });
    const user = await db('users').where({ id: t.user_id }).first('email', 'name');
    if (user?.email)
      await sendTemplate(
        'support_ticket',
        user.email,
        {
          name: user.name?.split(' ')[0] || 'there',
          number: t.number,
          subject: t.subject,
          headline: 'Our assistant answered your ticket',
          message: `${body}\n\nNot solved? Open the ticket and press “Talk to a person”.`,
          buttonUrl: `${env.APP_URL}${link}`,
          buttonLabel: 'View the answer',
        },
        { workspaceId: t.workspace_id },
      );
  }
  return db('support_tickets').where({ id: t.id }).first();
}

registerJob('help.ai_reply', async ({ ticketId, tries }) => {
  await answerTicket(ticketId, { tries });
});
