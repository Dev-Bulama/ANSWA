/**
 * Role → permission maps. Workspace roles are hierarchical
 * (owner ⊃ admin ⊃ agent ⊃ viewer). Platform roles gate /api/admin.
 */

const VIEWER = [
  'workspace.read',
  'members.read',
  'inbox.read',
  'contacts.read',
  'analytics.read',
  'bots.read',
];
const AGENT = [...VIEWER, 'inbox.reply', 'contacts.write', 'notifications.read'];
const ADMIN = [
  ...AGENT,
  'workspace.update',
  'members.manage',
  'bots.manage',
  'channels.manage',
  'settings.manage',
  'commerce.manage',
  'campaigns.manage',
  'toolkit.manage',
  'email.manage',
];
const OWNER = [...ADMIN, 'billing.manage', 'workspace.delete', 'members.manage_admins'];

export const WORKSPACE_ROLES = ['owner', 'admin', 'agent', 'viewer'];

export const WORKSPACE_PERMISSIONS = {
  viewer: new Set(VIEWER),
  agent: new Set(AGENT),
  admin: new Set(ADMIN),
  owner: new Set(OWNER),
};

export const PLATFORM_ROLES = ['owner', 'admin', 'support', 'finance'];

const P_SUPPORT = [
  'admin.access',
  'admin.users.read',
  'admin.workspaces.read',
  'admin.impersonate',
  'admin.logs.read',
  'admin.jobs.read',
];
const P_FINANCE = [
  'admin.access',
  'admin.users.read',
  'admin.workspaces.read',
  'admin.billing.read',
  'admin.billing.write',
  'admin.plans.read',
];
const P_ADMIN = [
  ...new Set([
    ...P_SUPPORT,
    ...P_FINANCE,
    'admin.users.write',
    'admin.workspaces.write',
    'admin.settings.read',
    'admin.settings.write',
    'admin.flags.write',
    'admin.jobs.write',
    'admin.content.write',
    'admin.plans.write',
  ]),
];
const P_OWNER = [...P_ADMIN, 'admin.staff.manage', 'admin.secrets.write', 'admin.system.write'];

export const PLATFORM_PERMISSIONS = {
  support: new Set(P_SUPPORT),
  finance: new Set(P_FINANCE),
  admin: new Set(P_ADMIN),
  owner: new Set(P_OWNER),
};

export function workspaceCan(role, permission) {
  return WORKSPACE_PERMISSIONS[role]?.has(permission) ?? false;
}

export function platformCan(role, permission) {
  return PLATFORM_PERMISSIONS[role]?.has(permission) ?? false;
}

/** Role rank, used to stop admins promoting/removing owners. */
export const ROLE_RANK = { viewer: 1, agent: 2, admin: 3, owner: 4 };
