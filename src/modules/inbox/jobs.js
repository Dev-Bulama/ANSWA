/** Inbox background jobs: wake snoozed conversations, auto-close quiet ones. */
import { db } from '../../db/knex.js';
import { registerJob } from '../../jobs/registry.js';
import { emit } from '../../lib/events.js';
import { addMessage } from '../widget/service.js';
import { wakeSnoozed } from './service.js';

const json = (v) => (typeof v === 'string' ? JSON.parse(v) : (v ?? null));

registerJob('inbox.wake', async () => {
  await wakeSnoozed();
});

/** Close conversations with no new message for N hours (Settings → Inbox, 0 = never). */
export async function autoClose(now = new Date()) {
  const workspaces = await db('workspaces')
    .whereNull('deleted_at')
    .whereRaw("JSON_EXTRACT(settings, '$.inbox.autoCloseHours') > 0")
    .select('id', 'settings');
  let closed = 0;
  for (const ws of workspaces) {
    const hours = Number(json(ws.settings)?.inbox?.autoCloseHours ?? 0);
    const stale = await db('conversations')
      .where({ workspace_id: ws.id })
      .whereIn('status', ['open', 'pending'])
      .where('last_message_at', '<', new Date(now.getTime() - hours * 3600_000))
      .limit(500);
    for (const c of stale) {
      await db('conversations')
        .where({ id: c.id })
        .update({ status: 'closed', closed_at: now, unread: 0, handoff_reason: null });
      await db('handoffs')
        .where({ conversation_id: c.id })
        .whereNull('resolved_at')
        .update({ resolved_at: now });
      await addMessage(c, {
        direction: 'out',
        sender: 'system',
        type: 'event',
        body: `Closed automatically after ${hours} hours without a reply`,
      });
      emit('conversation.closed', {
        workspaceId: ws.id,
        conversationId: c.id,
        userId: null,
        auto: true,
      });
      closed += 1;
    }
  }
  return closed;
}
registerJob('inbox.autoclose', async () => {
  await autoClose();
});
