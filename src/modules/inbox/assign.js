/** Inbox routing rules (Settings → Inbox): auto-assignment and keyword handoff. */
import { db } from '../../db/knex.js';

const json = (v) => (typeof v === 'string' ? JSON.parse(v) : (v ?? null));

export const DEFAULT_INBOX_RULES = {
  assignment: 'manual',
  handoffKeywords: [],
  handoffOnNegativeSentiment: true,
  handoffOnLowConfidence: true,
  autoCloseHours: 0,
  // D-140: ask "How did we do? Reply 1–5" when a WhatsApp/Messenger/Instagram/Telegram chat closes.
  csatChannels: true,
  // SMS costs money per message, so it's off unless the business turns it on.
  csatSms: false,
};

export async function inboxRules(workspaceId) {
  const ws = await db('workspaces').where({ id: workspaceId }).first('settings');
  return { ...DEFAULT_INBOX_RULES, ...(json(ws?.settings)?.inbox ?? {}) };
}

/** Does the message contain one of the owner's "always hand off" keywords? */
export function matchesKeyword(text, keywords = []) {
  const lower = String(text).toLowerCase();
  return keywords.find((k) => k.trim() && lower.includes(k.trim().toLowerCase())) ?? null;
}

/**
 * Auto-assignment when a conversation needs a person: round-robin by fewest
 * open assigned conversations among owners/admins/agents (Settings → Inbox).
 */
export async function autoAssign(conv) {
  const rules = await inboxRules(conv.workspace_id);
  if (rules.assignment !== 'round_robin' || conv.assigned_user_id) return null;
  const pick = await db('workspace_members as wm')
    .where('wm.workspace_id', conv.workspace_id)
    .whereIn('wm.role', ['owner', 'admin', 'agent'])
    .leftJoin('conversations as c', function join() {
      this.on('c.assigned_user_id', 'wm.user_id')
        .andOn('c.workspace_id', 'wm.workspace_id')
        .andOnIn('c.status', ['open', 'pending']);
    })
    .groupBy('wm.user_id')
    .select('wm.user_id')
    .count({ n: 'c.id' })
    .orderBy('n', 'asc')
    .orderBy('wm.user_id', 'asc')
    .first();
  if (!pick) return null;
  await db('conversations').where({ id: conv.id }).update({ assigned_user_id: pick.user_id });
  return pick.user_id;
}
