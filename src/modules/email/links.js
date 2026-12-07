import { db } from '../../db/knex.js';

/** Full dashboard path for a Business Email page (notification links). */
export async function emailLink(workspaceId, sub = '') {
  const ws = await db('workspaces').where({ id: workspaceId }).first('public_id');
  return `/app/w/${ws?.public_id}/email${sub ? `/${sub}` : ''}`;
}
