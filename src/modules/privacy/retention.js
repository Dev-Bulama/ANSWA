/**
 * Data retention (Section 7, D-076): a workspace can have conversations (with their messages and
 * attachments) and call records (with transcripts and recordings) deleted automatically N days after
 * their last activity. Contacts, orders and bookings are kept. Runs daily (job privacy.retention).
 */
import { z } from 'zod';
import { db } from '../../db/knex.js';
import { logger } from '../../lib/logger.js';
import { registerJob } from '../../jobs/registry.js';

const DAY = 86400_000;
const json = (v) => (typeof v === 'string' ? JSON.parse(v) : (v ?? {}));
export const RETENTION_OPTIONS = [null, 30, 90, 180, 365, 730];
export const retentionSchema = z.object({
  retentionDays: z
    .union([z.literal(30), z.literal(90), z.literal(180), z.literal(365), z.literal(730)])
    .nullable(),
});

export const retentionOf = (ws) => json(ws.settings).privacy?.retentionDays ?? null;

export async function saveRetention(ws, retentionDays) {
  const fresh = await db('workspaces').where({ id: ws.id }).first('settings');
  const s = json(fresh.settings);
  s.privacy = { ...(s.privacy ?? {}), retentionDays };
  await db('workspaces')
    .where({ id: ws.id })
    .update({ settings: JSON.stringify(s) });
  return retentionDays;
}

async function deleteFiles(rows) {
  if (!rows.length) return;
  await db('files')
    .whereIn(
      'id',
      rows.map((f) => f.id),
    )
    .delete();
  const { resolveStorage } = await import('../../adapters/storage/index.js');
  const storage = await resolveStorage();
  for (const f of rows) await storage.delete(f.storage_key).catch(() => {});
}

/** Delete one workspace's conversations and calls older than its retention period. */
export async function purgeWorkspace(ws, now = new Date()) {
  const days = retentionOf(ws);
  if (!days) return { conversations: 0, calls: 0 };
  const cutoff = new Date(now.getTime() - days * DAY);
  let conversations = 0;
  let calls = 0;
  for (;;) {
    const ids = await db('conversations')
      .where({ workspace_id: ws.id })
      .where((q) =>
        q
          .where('last_message_at', '<', cutoff)
          .orWhere((q2) => q2.whereNull('last_message_at').where('created_at', '<', cutoff)),
      )
      .limit(200)
      .pluck('id');
    if (!ids.length) break;
    const files = await db('message_attachments as a')
      .join('messages as m', 'm.id', 'a.message_id')
      .join('files as f', 'f.id', 'a.file_id')
      .whereIn('m.conversation_id', ids)
      .select('f.id', 'f.storage_key');
    await db('message_attachments')
      .whereIn('message_id', db('messages').whereIn('conversation_id', ids).select('id'))
      .delete();
    await db('conversations').whereIn('id', ids).delete();
    await deleteFiles(files);
    conversations += ids.length;
  }
  for (;;) {
    const rows = await db('calls')
      .where({ workspace_id: ws.id })
      .where('started_at', '<', cutoff)
      .limit(200)
      .select('id', 'recording_file_id');
    if (!rows.length) break;
    const files = await db('files')
      .whereIn('id', rows.map((r) => r.recording_file_id).filter(Boolean))
      .select('id', 'storage_key');
    await db('calls')
      .whereIn(
        'id',
        rows.map((r) => r.id),
      )
      .delete();
    await deleteFiles(files);
    calls += rows.length;
  }
  return { conversations, calls };
}

registerJob('privacy.retention', async () => {
  const rows = await db('workspaces')
    .whereNull('deleted_at')
    .whereRaw("JSON_EXTRACT(settings, '$.privacy.retentionDays') IS NOT NULL")
    .select('id', 'settings');
  for (const ws of rows) {
    const r = await purgeWorkspace(ws);
    if (r.conversations || r.calls) logger.info({ workspaceId: ws.id, ...r }, 'retention purge');
  }
});
