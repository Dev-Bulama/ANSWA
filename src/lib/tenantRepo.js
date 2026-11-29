/**
 * Tenant-scoped data access. Every query built through scoped() is
 * automatically restricted to one workspace, so a forgotten WHERE clause can't
 * leak another tenant's data. See ARCHITECTURE.md §4.
 */

/**
 * @param {import('knex').Knex} knex
 * @param {number} workspaceId
 */
export function scoped(knex, workspaceId) {
  if (!Number.isInteger(workspaceId) || workspaceId <= 0) {
    throw new Error('scoped() requires a numeric workspace id');
  }
  return {
    workspaceId,
    /** Query builder on a tenant table, pre-filtered by workspace_id. */
    table(name) {
      return knex(name).where(`${name}.workspace_id`, workspaceId);
    },
    /** Insert one or many rows with workspace_id injected (overrides any value given). */
    insert(name, rows) {
      const list = (Array.isArray(rows) ? rows : [rows]).map((r) => ({
        ...r,
        workspace_id: workspaceId,
      }));
      return knex(name).insert(list);
    },
    findByPublicId(name, publicId) {
      return knex(name).where({ workspace_id: workspaceId, public_id: publicId }).first();
    },
  };
}
