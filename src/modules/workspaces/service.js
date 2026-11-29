import { db } from '../../db/knex.js';
import { AppError, notFound, forbidden } from '../../lib/errors.js';
import { newPublicId, slugify } from '../../lib/ids.js';
import { randomToken, sha256 } from '../../lib/crypto.js';
import { countryDefaults } from '../../config/countries.js';
import { ROLE_RANK } from '../../config/permissions.js';
import { sendTemplate } from '../mail/mailer.js';
import { env } from '../../config/env.js';
import { emit } from '../../lib/events.js';

const INVITE_TTL_MS = 7 * 86400_000;

export function publicWorkspace(w, role) {
  return {
    id: w.public_id,
    name: w.name,
    slug: w.slug,
    industry: w.industry,
    country: w.country,
    currency: w.currency,
    timezone: w.timezone,
    locale: w.locale,
    status: w.status,
    websiteUrl: w.website_url,
    trialEndsAt: w.trial_ends_at,
    plan: w.plan_code ? { code: w.plan_code, name: w.plan_name } : undefined,
    agency: w.agency_name ? { name: w.agency_name } : undefined,
    role,
    createdAt: w.created_at,
  };
}

async function uniqueSlug(trx, base) {
  const root = slugify(base, 50);
  let slug = root;
  for (let i = 2; await trx('workspaces').where({ slug }).first('id'); i++) slug = `${root}-${i}`;
  return slug;
}

export async function createWorkspace({
  userId,
  name,
  industry = null,
  country = 'NG',
  planCode = 'free',
  agencyId = null,
  trx = db,
  settings = null,
}) {
  const plan = await trx('plans').where({ code: planCode }).first();
  if (!plan) throw new AppError('NO_PLAN', `Plan ${planCode} is not configured`, 500);
  const defaults = countryDefaults(country);
  const [id] = await trx('workspaces').insert({
    public_id: newPublicId(),
    name,
    slug: await uniqueSlug(trx, name),
    industry,
    country,
    currency:
      defaults.currency === 'NGN' || defaults.currency === 'USD' ? defaults.currency : 'USD',
    timezone: defaults.timezone,
    locale: defaults.locale,
    plan_id: plan.id,
    agency_id: agencyId,
    trial_ends_at: plan.trial_days ? new Date(Date.now() + plan.trial_days * 86400_000) : null,
    settings: JSON.stringify(settings ?? { channels: defaults.channels }),
    onboarding: JSON.stringify({ step: 'business', completed: [] }),
    created_by: userId,
  });
  if (userId)
    await trx('workspace_members').insert({ workspace_id: id, user_id: userId, role: 'owner' });
  return trx('workspaces').where({ id }).first();
}

/** Workspaces the user belongs to, with role and plan. */
export function listForUser(userId) {
  return db('workspaces as w')
    .join('workspace_members as m', 'm.workspace_id', 'w.id')
    .join('plans as p', 'p.id', 'w.plan_id')
    .leftJoin('agencies as a', 'a.id', 'w.agency_id')
    .where('m.user_id', userId)
    .whereNull('w.deleted_at')
    .orderBy('w.name')
    .select('w.*', 'm.role', 'p.code as plan_code', 'p.name as plan_name', 'a.name as agency_name');
}

export async function getDetail(workspaceId) {
  return db('workspaces as w')
    .join('plans as p', 'p.id', 'w.plan_id')
    .leftJoin('agencies as a', 'a.id', 'w.agency_id')
    .where('w.id', workspaceId)
    .first(
      'w.*',
      'p.code as plan_code',
      'p.name as plan_name',
      'p.limits as plan_limits',
      'a.name as agency_name',
    );
}

export async function updateWorkspace(workspaceId, patch) {
  const row = {};
  if (patch.name) row.name = patch.name;
  if (patch.industry !== undefined) row.industry = patch.industry;
  if (patch.country) row.country = patch.country;
  if (patch.currency) row.currency = patch.currency;
  if (patch.timezone) row.timezone = patch.timezone;
  if (patch.locale) row.locale = patch.locale;
  if (patch.websiteUrl !== undefined) row.website_url = patch.websiteUrl || null;
  if (Object.keys(row).length) await db('workspaces').where({ id: workspaceId }).update(row);
  return getDetail(workspaceId);
}

export async function softDeleteWorkspace(workspaceId) {
  await db('workspaces')
    .where({ id: workspaceId })
    .update({ status: 'deleted', deleted_at: new Date() });
}

// ---- members ----------------------------------------------------------------

export function listMembers(repo) {
  return repo
    .table('workspace_members')
    .join('users as u', 'u.id', 'workspace_members.user_id')
    .whereNull('u.deleted_at')
    .orderByRaw("FIELD(workspace_members.role, 'owner','admin','agent','viewer')")
    .orderBy('u.name')
    .select(
      'u.public_id as id',
      'u.name',
      'u.email',
      'u.last_login_at as lastLoginAt',
      'workspace_members.role',
      'workspace_members.via_agency as viaAgency',
      'workspace_members.created_at as joinedAt',
    );
}

async function memberByUserPublicId(repo, userPublicId) {
  const row = await repo
    .table('workspace_members')
    .join('users as u', 'u.id', 'workspace_members.user_id')
    .where('u.public_id', userPublicId)
    .first('workspace_members.*');
  if (!row) throw notFound('Member');
  return row;
}

async function ownerCount(repo) {
  const r = await repo
    .table('workspace_members')
    .where({ role: 'owner' })
    .count({ n: '*' })
    .first();
  return Number(r.n);
}

/** Change a member's role. Only owners can create/demote owners or admins. */
export async function changeRole(ctx, userPublicId, role) {
  const target = await memberByUserPublicId(ctx.repo, userPublicId);
  const actorRank = ROLE_RANK[ctx.role];
  if (
    ctx.role !== 'owner' &&
    (ROLE_RANK[target.role] >= actorRank || ROLE_RANK[role] >= actorRank)
  ) {
    throw forbidden('Only owners can change admin or owner roles');
  }
  if (target.role === 'owner' && role !== 'owner' && (await ownerCount(ctx.repo)) <= 1) {
    throw new AppError('LAST_OWNER', 'A workspace needs at least one owner', 409);
  }
  await ctx.repo.table('workspace_members').where({ id: target.id }).update({ role });
}

export async function removeMember(ctx, userPublicId) {
  const target = await memberByUserPublicId(ctx.repo, userPublicId);
  const self = Number(target.user_id) === Number(ctx.user.id);
  if (!self && ctx.role !== 'owner' && ROLE_RANK[target.role] >= ROLE_RANK[ctx.role]) {
    throw forbidden('You can’t remove someone with the same or a higher role');
  }
  if (target.role === 'owner' && (await ownerCount(ctx.repo)) <= 1) {
    throw new AppError('LAST_OWNER', 'A workspace needs at least one owner', 409);
  }
  await ctx.repo.table('workspace_members').where({ id: target.id }).delete();
}

// ---- invitations --------------------------------------------------------------

export function listInvitations(repo) {
  return repo
    .table('invitations')
    .whereNull('accepted_at')
    .where('expires_at', '>', new Date())
    .leftJoin('users as u', 'u.id', 'invitations.invited_by')
    .orderBy('invitations.created_at', 'desc')
    .select(
      'invitations.public_id as id',
      'invitations.email',
      'invitations.role',
      'invitations.expires_at as expiresAt',
      'invitations.created_at as createdAt',
      'u.name as invitedBy',
    );
}

export async function invite(ctx, { email, role }) {
  if (role === 'admin' && ctx.role !== 'owner' && ctx.role !== 'admin') throw forbidden();
  const already = await ctx.repo
    .table('workspace_members')
    .join('users as u', 'u.id', 'workspace_members.user_id')
    .where('u.email', email)
    .first('workspace_members.id');
  if (already) {
    throw new AppError('ALREADY_MEMBER', 'This person is already a member', 409, {
      details: { fields: { email: 'Already a member' } },
    });
  }
  const plan = await db('plans').where({ id: ctx.workspace.plan_id }).first('limits');
  const limits = typeof plan?.limits === 'string' ? JSON.parse(plan.limits) : plan?.limits;
  if (limits?.seats) {
    const members = await ctx.repo.table('workspace_members').count({ n: '*' }).first();
    const pending = await ctx.repo
      .table('invitations')
      .whereNull('accepted_at')
      .where('expires_at', '>', new Date())
      .count({ n: '*' })
      .first();
    if (Number(members.n) + Number(pending.n) >= limits.seats) {
      throw new AppError(
        'PLAN_LIMIT',
        `Your plan includes ${limits.seats} team seat${limits.seats === 1 ? '' : 's'}. Upgrade to add more people.`,
        402,
        {
          cta: ['upgrade'],
          details: { limit: 'seats', max: limits.seats },
        },
      );
    }
  }
  await ctx.repo.table('invitations').where({ email }).whereNull('accepted_at').delete();
  const token = randomToken(32);
  const publicId = newPublicId();
  await ctx.repo.insert('invitations', {
    public_id: publicId,
    email,
    role,
    token_hash: sha256(token),
    invited_by: ctx.user.id,
    expires_at: new Date(Date.now() + INVITE_TTL_MS),
  });
  await sendTemplate(
    'invitation',
    email,
    {
      inviter: ctx.user.name,
      workspace: ctx.workspace.name,
      role,
      buttonUrl: `${env.APP_URL}/app/invite?token=${token}`,
      buttonLabel: 'Accept invitation',
    },
    { workspaceId: ctx.workspace.id },
  );
  await emit('member.invited', { workspaceId: ctx.workspace.id, email, role });
  return { id: publicId, token };
}

export async function revokeInvitation(repo, publicId) {
  const n = await repo
    .table('invitations')
    .where({ public_id: publicId })
    .whereNull('accepted_at')
    .delete();
  if (!n) throw notFound('Invitation');
}

export async function previewInvitation(token) {
  const inv = await db('invitations as i')
    .join('workspaces as w', 'w.id', 'i.workspace_id')
    .leftJoin('users as u', 'u.id', 'i.invited_by')
    .where('i.token_hash', sha256(token))
    .whereNull('w.deleted_at')
    .first(
      'i.*',
      'w.name as workspace_name',
      'w.public_id as workspace_public_id',
      'u.name as inviter',
    );
  if (!inv || inv.accepted_at || new Date(inv.expires_at) < new Date()) {
    throw new AppError(
      'INVALID_TOKEN',
      'This invitation is invalid or has expired. Ask for a new one.',
      400,
    );
  }
  return inv;
}

export async function acceptInvitation(user, token) {
  const inv = await previewInvitation(token);
  if (inv.email.toLowerCase() !== user.email.toLowerCase()) {
    throw new AppError(
      'WRONG_ACCOUNT',
      `This invitation was sent to ${inv.email}. Sign in with that email to accept it.`,
      403,
    );
  }
  await db.transaction(async (trx) => {
    await trx('invitations').where({ id: inv.id }).update({ accepted_at: new Date() });
    await trx('workspace_members')
      .insert({ workspace_id: inv.workspace_id, user_id: user.id, role: inv.role })
      .onConflict(['workspace_id', 'user_id'])
      .ignore();
    // Accepting an emailed invitation proves the address.
    await trx('users')
      .where({ id: user.id })
      .whereNull('email_verified_at')
      .update({ email_verified_at: new Date() });
  });
  await emit('member.joined', { workspaceId: inv.workspace_id, userId: user.id, role: inv.role });
  return inv.workspace_public_id;
}
