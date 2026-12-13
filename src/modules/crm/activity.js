/**
 * Contact & deal timeline. Modules emit domain events; listeners here turn the
 * interesting ones into timeline entries.
 */
import { db } from '../../db/knex.js';
import { on } from '../../lib/events.js';
import { notifyWorkspace } from '../notifications/service.js';

const json = (v) => (typeof v === 'string' ? JSON.parse(v) : (v ?? null));

export async function logActivity({
  workspaceId,
  contactId = null,
  dealId = null,
  userId = null,
  type,
  summary,
  data = null,
}) {
  if (!contactId && !dealId) return;
  await db('activities').insert({
    workspace_id: workspaceId,
    contact_id: contactId,
    deal_id: dealId,
    user_id: userId,
    type,
    summary: String(summary).slice(0, 500),
    data: data ? JSON.stringify(data) : null,
  });
}

export async function timeline(repo, { contactId, dealId }, { limit = 100 } = {}) {
  let q = repo.table('activities').leftJoin('users as u', 'u.id', 'activities.user_id');
  q = contactId
    ? q.where('activities.contact_id', contactId)
    : q.where('activities.deal_id', dealId);
  const rows = await q
    .orderBy('activities.id', 'desc')
    .limit(limit)
    .select('activities.*', 'u.name as user_name');
  return rows.map((a) => ({
    id: a.id,
    type: a.type,
    summary: a.summary,
    data: json(a.data),
    user: a.user_name ? { name: a.user_name } : null,
    at: a.created_at,
  }));
}

const contactOf = async (conversationId) =>
  db('conversations').where({ id: conversationId }).first('contact_id', 'public_id');
const REASON = {
  asked: 'Asked to talk to a person',
  manual: 'Asked to talk to a person',
  abuse: 'Flagged for abusive language',
  sentiment: 'Sounded unhappy',
  high_value: 'High-value enquiry',
  low_confidence: 'Asked something the assistant couldn’t answer',
  ai_unavailable: 'Couldn’t get an automatic reply',
  offline: 'Left a message out of hours',
  keyword: 'Mentioned a keyword you handle yourself',
};

const SOURCES = {
  widget: 'website chat',
  manual: 'the dashboard',
  import: 'a CSV import',
  api: 'the API',
};
on('contact.created', ({ workspaceId, contactId, source, userId }) =>
  logActivity({
    workspaceId,
    contactId,
    userId,
    type: 'contact_created',
    summary: `Contact created from ${SOURCES[source] ?? source ?? 'the dashboard'}`,
  }),
);
on('lead.captured', ({ workspaceId, contactId }) =>
  logActivity({
    workspaceId,
    contactId,
    type: 'lead_captured',
    summary: 'Shared contact details: now a lead',
  }),
);
on('conversation.handoff', async ({ workspaceId, conversationId, reason }) => {
  const c = await contactOf(conversationId);
  if (c)
    await logActivity({
      workspaceId,
      contactId: c.contact_id,
      type: 'handoff',
      summary: REASON[reason] ?? 'Handed to the team',
      data: { conversationId: c.public_id },
    });
});
on('conversation.closed', async ({ workspaceId, conversationId, userId, auto }) => {
  const c = await contactOf(conversationId);
  if (c)
    await logActivity({
      workspaceId,
      contactId: c.contact_id,
      userId,
      type: 'conversation_closed',
      summary: auto ? 'Conversation closed automatically' : 'Conversation closed',
      data: { conversationId: c.public_id },
    });
});
on('conversation.rated', async ({ workspaceId, conversationId, rating }) => {
  const c = await contactOf(conversationId);
  if (c)
    await logActivity({
      workspaceId,
      contactId: c.contact_id,
      type: 'rated',
      summary: `Rated the chat ${rating}/5`,
      data: { rating },
    });
});

// Owners and admins hear about new leads and won deals (Settings → Notifications).
on('lead.captured', async ({ workspaceId, contactId, source }) => {
  if (source === 'import' || source === 'hubspot') return; // bulk imports: no alert per contact
  const [c, ws] = await Promise.all([
    db('contacts').where({ id: contactId }).first('public_id', 'name', 'email', 'phone_e164'),
    db('workspaces').where({ id: workspaceId }).first('public_id'),
  ]);
  if (!c || !ws) return;
  await notifyWorkspace(workspaceId, ['owner', 'admin'], {
    type: 'new_lead',
    title: `New lead: ${c.name || c.email || c.phone_e164}`,
    body: [c.email, c.phone_e164].filter(Boolean).join(' · ') || null,
    link: `/app/w/${ws.public_id}/contacts/${c.public_id}`,
  });
});
on('deal.won', async ({ workspaceId, dealId }) => {
  const [d, ws] = await Promise.all([
    db('deals').where({ id: dealId }).first('title', 'value_minor', 'currency'),
    db('workspaces').where({ id: workspaceId }).first('public_id'),
  ]);
  if (!d || !ws) return;
  await notifyWorkspace(workspaceId, ['owner', 'admin'], {
    type: 'deal_won',
    title: `Deal won: ${d.title}`,
    link: `/app/w/${ws.public_id}/pipeline`,
  });
});
