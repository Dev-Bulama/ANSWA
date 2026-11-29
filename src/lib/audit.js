import { db } from '../db/knex.js';
import { logger } from './logger.js';

/**
 * Record a sensitive action. Never throws (audit failure must not break the request),
 * but logs loudly.
 * @param {import('express').Request|null} req
 * @param {string} action e.g. "auth.login", "admin.workspace.suspend"
 */
export async function audit(
  req,
  action,
  { targetType, targetId, workspaceId, meta, actorId } = {},
) {
  try {
    await db('audit_logs').insert({
      actor_id: actorId ?? req?.ctx?.user?.id ?? null,
      impersonator_id: req?.ctx?.impersonatorId ?? null,
      workspace_id: workspaceId ?? req?.ctx?.workspace?.id ?? null,
      action,
      target_type: targetType ?? null,
      target_id: targetId != null ? String(targetId) : null,
      meta: meta ? JSON.stringify(meta) : null,
      ip: req?.ip ?? null,
    });
  } catch (err) {
    logger.error({ err, action }, 'audit log write failed');
  }
}
