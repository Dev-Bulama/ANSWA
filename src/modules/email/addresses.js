/**
 * Email addresses on a domain (step 4 of the wizard): shared team inboxes (info@, support@), personal
 * addresses for one team member, and aliases that deliver into another address. The first address
 * becomes the domain's default (where the catch-all and the setup test go).
 */
import { db } from '../../db/knex.js';
import { AppError, notFound } from '../../lib/errors.js';
import { newPublicId } from '../../lib/ids.js';
import { assertWithinLimit } from '../../lib/planLimits.js';
import { sanitizeEmailHtml } from './sanitize.js';
import { json } from './threads.js';
import { syncCloudflareForwards } from './domains.js';

export const LOCAL_RE = /^[a-z0-9](?:[a-z0-9._+-]{0,62}[a-z0-9])?$/;

export async function addressBy(repo, publicId) {
  const a = await repo
    .table('email_addresses')
    .where({ public_id: publicId })
    .whereNull('deleted_at')
    .first();
  if (!a) throw notFound('Email address');
  return a;
}

export function serializeAddress(a, d, { users = {}, targets = {} } = {}) {
  return {
    id: a.public_id,
    address: `${a.local_part}@${d.domain}`,
    localPart: a.local_part,
    domainId: d.public_id,
    displayName: a.display_name,
    kind: a.kind,
    user: a.user_id ? (users[a.user_id] ?? null) : null,
    aliasOf: a.alias_of_id ? (targets[a.alias_of_id] ?? null) : null,
    signatureHtml: a.signature_html ?? '',
    autoReply: json(a.auto_reply) ?? { enabled: false, subject: '', body: '', until: null },
    forwardCopyTo: a.forward_copy_to,
    forwardTo: a.forward_to,
    aiMode: a.ai_mode,
    isDefault: Boolean(a.is_default),
  };
}

async function userIdOf(ctx, publicId) {
  if (!publicId) return null;
  const u = await db('users as u')
    .join('workspace_members as m', 'm.user_id', 'u.id')
    .where({ 'u.public_id': publicId, 'm.workspace_id': ctx.workspace.id })
    .first('u.id');
  if (!u)
    throw new AppError('VALIDATION_FAILED', 'Choose a team member', 422, {
      details: { fields: { userId: 'Choose a team member' } },
    });
  return u.id;
}

async function patchFrom(ctx, d, body) {
  const patch = {};
  if (body.displayName !== undefined) patch.display_name = body.displayName || null;
  if (body.signatureHtml !== undefined)
    patch.signature_html = body.signatureHtml
      ? sanitizeEmailHtml(body.signatureHtml, { keepImages: true }).html
      : null;
  if (body.autoReply !== undefined) patch.auto_reply = JSON.stringify(body.autoReply);
  if (body.forwardCopyTo !== undefined) patch.forward_copy_to = body.forwardCopyTo || null;
  if (body.forwardTo !== undefined) patch.forward_to = body.forwardTo || null;
  if (body.aiMode !== undefined) patch.ai_mode = body.aiMode;
  if (body.userId !== undefined) patch.user_id = await userIdOf(ctx, body.userId);
  if (body.aliasOf !== undefined) {
    const target = body.aliasOf
      ? await ctx.repo
          .table('email_addresses')
          .where({ public_id: body.aliasOf, domain_id: d.id })
          .whereNull('deleted_at')
          .first()
      : null;
    if (body.aliasOf && (!target || target.kind === 'alias'))
      throw new AppError('VALIDATION_FAILED', 'Choose the address this alias delivers to', 422, {
        details: { fields: { aliasOf: 'Choose an address' } },
      });
    patch.alias_of_id = target?.id ?? null;
  }
  for (const e of [patch.forward_copy_to, patch.forward_to])
    if (e && e.toLowerCase().endsWith(`@${d.domain}`))
      throw new AppError(
        'VALIDATION_FAILED',
        'Forward to an address outside this domain (that would loop)',
        422,
        {
          details: { fields: { forwardTo: 'Use an outside address, like you@gmail.com' } },
        },
      );
  return patch;
}

export async function createAddress(ctx, d, body) {
  if (d.option === 'mailbox')
    throw new AppError(
      'WRONG_OPTION',
      'Mailboxes for this domain live at your mailbox provider: connect one instead (its email and password).',
      409,
    );
  const local = String(body.localPart).trim().toLowerCase();
  if (!LOCAL_RE.test(local))
    throw new AppError(
      'VALIDATION_FAILED',
      'Use letters, numbers, dots, dashes or underscores',
      422,
      {
        details: {
          fields: { localPart: 'Use letters, numbers, dots or dashes, like info or sales' },
        },
      },
    );
  const n = Number(
    (await ctx.repo.table('email_addresses').whereNull('deleted_at').count({ n: '*' }).first()).n,
  );
  await assertWithinLimit(ctx.workspace, 'email_addresses', n);
  const existing = await ctx.repo
    .table('email_addresses')
    .where({ domain_id: d.id, local_part: local })
    .first();
  if (existing && !existing.deleted_at)
    throw new AppError('DUPLICATE', `${local}@${d.domain} already exists`, 409, {
      details: { fields: { localPart: 'Already exists' } },
    });
  if (body.kind === 'personal' && !body.userId)
    throw new AppError('VALIDATION_FAILED', 'Choose who this personal address belongs to', 422, {
      details: { fields: { userId: 'Choose a team member' } },
    });
  if (body.kind === 'alias' && !body.aliasOf)
    throw new AppError('VALIDATION_FAILED', 'Choose the address this alias delivers to', 422, {
      details: { fields: { aliasOf: 'Choose an address' } },
    });
  const hasDefault = await ctx.repo
    .table('email_addresses')
    .where({ domain_id: d.id, is_default: true })
    .whereNull('deleted_at')
    .first('id');
  const row = {
    domain_id: d.id,
    local_part: local,
    kind: body.kind,
    ai_mode: 'off',
    is_default: !hasDefault && body.kind === 'shared',
    ...(await patchFrom(ctx, d, body)),
  };
  if (body.kind !== 'personal') row.user_id = null;
  if (body.kind !== 'alias') row.alias_of_id = null;
  let id;
  if (existing) {
    await ctx.repo
      .table('email_addresses')
      .where({ id: existing.id })
      .update({ ...row, deleted_at: null });
    id = existing.id;
  } else {
    [id] = await ctx.repo.insert('email_addresses', { public_id: newPublicId(), ...row });
  }
  await ctx.repo
    .table('email_domains')
    .where({ id: d.id })
    .update({ setup_step: Math.max(d.setup_step, 5) });
  if (row.forward_to) await syncCloudflareForwards(d).catch(() => null);
  return ctx.repo.table('email_addresses').where({ id }).first();
}

export async function updateAddress(ctx, d, a, body) {
  const patch = await patchFrom(ctx, d, body);
  if (body.isDefault === true) {
    if (a.kind !== 'shared')
      throw new AppError(
        'VALIDATION_FAILED',
        'Only a shared address can receive the catch-all',
        422,
      );
    await ctx.repo
      .table('email_addresses')
      .where({ domain_id: d.id })
      .update({ is_default: false });
    patch.is_default = true;
  }
  if (Object.keys(patch).length)
    await ctx.repo.table('email_addresses').where({ id: a.id }).update(patch);
  if (patch.forward_to) await syncCloudflareForwards(d).catch(() => null);
  return ctx.repo.table('email_addresses').where({ id: a.id }).first();
}

export async function deleteAddress(ctx, d, a) {
  // A connected mailbox stops being read and used for sending (the mailbox itself stays at the provider).
  await ctx.repo.table('email_mailbox_connections').where({ address_id: a.id }).delete();
  await ctx.repo
    .table('email_addresses')
    .where({ id: a.id })
    .update({ deleted_at: new Date(), is_default: false });
  // Aliases of a deleted address go too.
  await ctx.repo
    .table('email_addresses')
    .where({ alias_of_id: a.id })
    .update({ deleted_at: new Date() });
  if (a.is_default) {
    const next = await ctx.repo
      .table('email_addresses')
      .where({ domain_id: d.id, kind: 'shared' })
      .whereNull('deleted_at')
      .orderBy('id')
      .first('id');
    if (next)
      await ctx.repo.table('email_addresses').where({ id: next.id }).update({ is_default: true });
  }
}
