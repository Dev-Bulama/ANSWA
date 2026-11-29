/**
 * Resolves :ws (workspace public id) for /api/w/:ws/* routes. Non-members get
 * 404 (not 403) so workspace ids can't be probed. Sets req.ctx.workspace,
 * req.ctx.role and req.ctx.repo (tenant-scoped query helper).
 */
import { db } from '../db/knex.js';
import { AppError, notFound, forbidden } from '../lib/errors.js';
import { scoped } from '../lib/tenantRepo.js';
import { workspaceCan } from '../config/permissions.js';

const PUBLIC_ID = /^[0-9A-HJKMNP-TV-Z]{26}$/;

export function resolveWorkspace() {
  return async (req, res, next) => {
    try {
      const wsId = req.params.ws;
      if (!PUBLIC_ID.test(wsId ?? '')) return next(notFound('Workspace'));
      const row = await db('workspaces as w')
        .join('workspace_members as m', 'm.workspace_id', 'w.id')
        .where({ 'w.public_id': wsId, 'm.user_id': req.ctx.user.id })
        .whereNull('w.deleted_at')
        .first('w.*', 'm.role as member_role');
      if (!row) return next(notFound('Workspace'));
      if (row.status === 'suspended' && req.method !== 'GET') {
        return next(
          new AppError('WORKSPACE_SUSPENDED', 'This workspace is suspended. Contact support.', 403),
        );
      }
      const { member_role: role, ...workspace } = row;
      req.ctx.workspace = workspace;
      req.ctx.role = role;
      req.ctx.repo = scoped(db, Number(workspace.id));
      next();
    } catch (err) {
      next(err);
    }
  };
}

export function requirePermission(permission) {
  return (req, res, next) => (workspaceCan(req.ctx?.role, permission) ? next() : next(forbidden()));
}
