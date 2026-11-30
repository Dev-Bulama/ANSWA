/**
 * Contacts: filtering (shared by lists, segments, exports and later campaigns),
 * detail, create/update with de-duplication, merge, tags, consents, GDPR
 * export/delete.
 */
import { db } from '../../db/knex.js';
import { AppError, notFound } from '../../lib/errors.js';
import { newPublicId } from '../../lib/ids.js';
import { emit } from '../../lib/events.js';
import { normalizePhone } from '../../lib/phone.js';
import { logActivity, timeline } from './activity.js';

const json = (v) => (typeof v === 'string' ? JSON.parse(v) : (v ?? null));
export const LIFECYCLES = ['visitor', 'lead', 'customer'];

export async function getContact(repo, publicId) {
  const c = await repo
    .table('contacts')
    .where({ public_id: publicId })
    .whereNull('deleted_at')
    .first();
  if (!c) throw notFound('Contact');
  return c;
}

/**
 * @param {{q?: string, lifecycle?: string, tags?: string[], tagMode?: 'any'|'all', owner?: string,
 *   scoreMin?: number, channel?: string, hasEmail?: boolean, hasPhone?: boolean,
 *   createdAfter?: string, lastSeenDays?: number, field?: {key: string, value: string},
 *   consent?: string}} f
 */
export function applyFilters(repo, q, f = {}) {
  if (f.q) {
    const like = `%${f.q.trim().replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
    q = q.where((w) =>
      w
        .where('contacts.name', 'like', like)
        .orWhere('contacts.email', 'like', like)
        .orWhere('contacts.phone_e164', 'like', like)
        .orWhere('contacts.company', 'like', like),
    );
  }
  if (f.lifecycle) q = q.where('contacts.lifecycle', f.lifecycle);
  if (f.scoreMin != null) q = q.where('contacts.lead_score', '>=', f.scoreMin);
  if (f.hasEmail) q = q.whereNotNull('contacts.email');
  if (f.hasPhone) q = q.whereNotNull('contacts.phone_e164');
  if (f.owner)
    q = q.whereExists(
      db('users').whereRaw('users.id = contacts.owner_user_id').where('users.public_id', f.owner),
    );
  if (f.createdAfter) q = q.where('contacts.created_at', '>=', new Date(f.createdAfter));
  if (f.lastSeenDays)
    q = q.where('contacts.last_seen_at', '>=', new Date(Date.now() - f.lastSeenDays * 86400_000));
  if (f.channel)
    q = q.whereExists(
      db('contact_channels as cc')
        .whereRaw('cc.contact_id = contacts.id')
        .where('cc.type', f.channel),
    );
  if (f.field?.key)
    q = q.whereRaw('JSON_UNQUOTE(JSON_EXTRACT(contacts.custom_fields, ?)) = ?', [
      `$.${f.field.key.replace(/[^\w]/g, '')}`,
      String(f.field.value),
    ]);
  if (f.consent) {
    q = q.whereExists(
      db('consents as cs')
        .whereRaw('cs.contact_id = contacts.id')
        .whereIn('cs.channel', [f.consent, 'all'])
        .where('cs.purpose', 'marketing')
        .where('cs.status', 'granted')
        .whereNotExists(
          db('consents as cs2').whereRaw(
            'cs2.contact_id = cs.contact_id AND cs2.channel = cs.channel AND cs2.purpose = cs.purpose AND cs2.id > cs.id',
          ),
        ),
    );
  }
  if (f.tags?.length) {
    if (f.tagMode === 'all') {
      for (const t of f.tags)
        q = q.whereExists(
          db('contact_tags as x')
            .join('tags as tg', 'tg.id', 'x.tag_id')
            .whereRaw('x.contact_id = contacts.id')
            .where('tg.public_id', t),
        );
    } else {
      q = q.whereExists(
        db('contact_tags as x')
          .join('tags as tg', 'tg.id', 'x.tag_id')
          .whereRaw('x.contact_id = contacts.id')
          .whereIn('tg.public_id', f.tags),
      );
    }
  }
  return q;
}

export function contactsQuery(repo, f) {
  return applyFilters(repo, repo.table('contacts').whereNull('contacts.deleted_at'), f);
}

async function tagsFor(contactIds) {
  if (!contactIds.length) return new Map();
  const rows = await db('contact_tags as x')
    .join('tags as t', 't.id', 'x.tag_id')
    .whereIn('x.contact_id', contactIds)
    .select('x.contact_id', 't.public_id as id', 't.name', 't.color');
  const m = new Map();
  for (const r of rows)
    m.set(r.contact_id, [
      ...(m.get(r.contact_id) ?? []),
      { id: r.id, name: r.name, color: r.color },
    ]);
  return m;
}

export function publicContact(c, extra = {}) {
  return {
    id: c.public_id,
    name: c.name,
    email: c.email,
    phone: c.phone_e164,
    company: c.company,
    city: c.city,
    country: c.country,
    lifecycle: c.lifecycle,
    leadScore: c.lead_score,
    scoreReasons: json(c.score_reasons) ?? [],
    customFields: json(c.custom_fields) ?? {},
    doNotContact: Boolean(c.do_not_contact),
    source: c.source,
    lastSeenAt: c.last_seen_at,
    lastContactedAt: c.last_contacted_at,
    createdAt: c.created_at,
    ...extra,
  };
}

const SORTS = {
  recent: [
    ['contacts.last_seen_at', 'desc'],
    ['contacts.id', 'desc'],
  ],
  created: [
    ['contacts.created_at', 'desc'],
    ['contacts.id', 'desc'],
  ],
  score: [
    ['contacts.lead_score', 'desc'],
    ['contacts.id', 'desc'],
  ],
  name: [
    ['contacts.name', 'asc'],
    ['contacts.id', 'asc'],
  ],
};

export async function listContacts(repo, f, { page = 1, per = 25, sort = 'recent' } = {}) {
  const total = Number((await contactsQuery(repo, f).count({ n: '*' }).first()).n);
  let q = contactsQuery(repo, f)
    .leftJoin('users as ow', 'ow.id', 'contacts.owner_user_id')
    .select('contacts.*', 'ow.public_id as owner_public_id', 'ow.name as owner_name');
  for (const [col, dir] of SORTS[sort] ?? SORTS.recent)
    q = q.orderByRaw(`${col} IS NULL, ${col} ${dir}`);
  const rows = await q.limit(per).offset((page - 1) * per);
  const ids = rows.map((r) => r.id);
  const [tags, channels, convs] = await Promise.all([
    tagsFor(ids),
    ids.length
      ? db('contact_channels').whereIn('contact_id', ids).select('contact_id', 'type')
      : [],
    ids.length
      ? db('conversations')
          .whereIn('contact_id', ids)
          .whereNull('deleted_at')
          .groupBy('contact_id')
          .select('contact_id')
          .count({ n: '*' })
      : [],
  ]);
  return {
    contacts: rows.map((r) =>
      publicContact(r, {
        tags: tags.get(r.id) ?? [],
        channels: [...new Set(channels.filter((c) => c.contact_id === r.id).map((c) => c.type))],
        conversations: Number(convs.find((c) => c.contact_id === r.id)?.n ?? 0),
        owner: r.owner_public_id ? { id: r.owner_public_id, name: r.owner_name } : null,
      }),
    ),
    total,
    page,
    per,
  };
}

/** Latest consent per channel+purpose. */
export async function consentState(contactId) {
  const rows = await db('consents').where({ contact_id: contactId }).orderBy('id', 'desc');
  const seen = new Set();
  const out = [];
  for (const r of rows) {
    const k = `${r.channel}:${r.purpose}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push({
      channel: r.channel,
      purpose: r.purpose,
      status: r.status,
      source: r.source,
      wording: r.wording,
      at: r.created_at,
    });
  }
  return out;
}

export async function contactDetail(repo, c) {
  const [tags, channels, convs, deals, tasks, consents, events, owner] = await Promise.all([
    tagsFor([c.id]),
    db('contact_channels').where({ contact_id: c.id }).select('type', 'address', 'created_at'),
    repo
      .table('conversations')
      .where({ contact_id: c.id })
      .whereNull('deleted_at')
      .join('channels as ch', 'ch.id', 'conversations.channel_id')
      .orderBy('conversations.last_message_at', 'desc')
      .limit(20)
      .select(
        'conversations.public_id',
        'conversations.status',
        'conversations.last_message_at',
        'conversations.handoff_reason',
        'conversations.rating',
        'ch.type as channel',
      ),
    repo
      .table('deals')
      .where({ contact_id: c.id })
      .whereNull('deals.deleted_at')
      .join('pipeline_stages as s', 's.id', 'deals.stage_id')
      .select(
        'deals.public_id',
        'deals.title',
        'deals.value_minor',
        'deals.currency',
        's.name as stage',
        's.kind as stage_kind',
        's.color as stage_color',
      ),
    repo
      .table('tasks')
      .where({ contact_id: c.id })
      .orderByRaw('completed_at IS NOT NULL, due_at IS NULL, due_at asc')
      .limit(20),
    consentState(c.id),
    timeline(repo, { contactId: c.id }),
    c.owner_user_id ? db('users').where({ id: c.owner_user_id }).first('public_id', 'name') : null,
  ]);
  return {
    contact: publicContact(c, {
      tags: tags.get(c.id) ?? [],
      owner: owner ? { id: owner.public_id, name: owner.name } : null,
      channels: channels.map((x) => ({
        type: x.type,
        address: x.type === 'web' ? 'Website visitor' : x.address,
        since: x.created_at,
      })),
    }),
    conversations: convs.map((x) => ({
      id: x.public_id,
      status: x.status,
      channel: x.channel,
      lastMessageAt: x.last_message_at,
      handoffReason: x.handoff_reason,
      rating: x.rating,
    })),
    deals: deals.map((d) => ({
      id: d.public_id,
      title: d.title,
      value: Number(d.value_minor),
      currency: d.currency,
      stage: { name: d.stage, kind: d.stage_kind, color: d.stage_color },
    })),
    tasks: tasks.map(publicTask),
    consents,
    timeline: events,
  };
}

export function publicTask(t) {
  return {
    id: t.public_id,
    title: t.title,
    notes: t.notes,
    dueAt: t.due_at,
    remindAt: t.remind_at,
    completedAt: t.completed_at,
    createdAt: t.created_at,
  };
}

/** Existing contact with the same email or phone (the de-duplication key). */
export async function findDuplicate(repo, { email, phone }, exceptId = null) {
  if (!email && !phone) return null;
  let q = repo
    .table('contacts')
    .whereNull('deleted_at')
    .where((w) => {
      if (email) w.orWhere('email', email);
      if (phone) w.orWhere('phone_e164', phone);
    });
  if (exceptId) q = q.whereNot('id', exceptId);
  return q.orderBy('id').first();
}

async function validateCustomFields(repo, values) {
  if (!values) return undefined;
  const defs = await repo.table('contact_fields');
  const out = {};
  const errors = {};
  for (const [k, v] of Object.entries(values)) {
    const d = defs.find((x) => x.key === k);
    if (!d) {
      errors[`customFields.${k}`] = 'Unknown field';
      continue;
    }
    if (v === null || v === '') continue;
    const opts = json(d.options) ?? [];
    if (d.type === 'number' && Number.isNaN(Number(v)))
      errors[`customFields.${k}`] = 'Must be a number';
    else if (d.type === 'date' && Number.isNaN(Date.parse(v)))
      errors[`customFields.${k}`] = 'Must be a date';
    else if (d.type === 'select' && !opts.includes(v))
      errors[`customFields.${k}`] = 'Pick one of the options';
    else if (d.type === 'url' && !/^https?:\/\/\S+$/.test(v))
      errors[`customFields.${k}`] = 'Must be a link';
    else
      out[k] =
        d.type === 'number'
          ? Number(v)
          : d.type === 'boolean'
            ? Boolean(v)
            : String(v).slice(0, 500);
  }
  if (Object.keys(errors).length)
    throw new AppError('VALIDATION_FAILED', 'Please check the highlighted fields', 422, {
      details: { fields: errors },
    });
  return out;
}

async function resolveOwner(ctx, ownerId) {
  if (ownerId === undefined) return undefined;
  if (ownerId === null) return null;
  const m = await db('users as u')
    .join('workspace_members as wm', 'wm.user_id', 'u.id')
    .where({ 'wm.workspace_id': ctx.workspace.id, 'u.public_id': ownerId })
    .first('u.id');
  if (!m)
    throw new AppError('VALIDATION_FAILED', 'Choose a teammate', 422, {
      details: { fields: { ownerId: 'Not a teammate' } },
    });
  return m.id;
}

export async function createContact(
  ctx,
  input,
  { source = 'manual', allowDuplicate = false } = {},
) {
  const phone = input.phone ? normalizePhone(input.phone, ctx.workspace.country) : null;
  if (input.phone && !phone)
    throw new AppError('VALIDATION_FAILED', 'Check the phone number', 422, {
      details: { fields: { phone: 'Use a number like +234 803 000 0000' } },
    });
  const email = input.email ? input.email.toLowerCase() : null;
  const dupe = await findDuplicate(ctx.repo, { email, phone });
  if (dupe && !allowDuplicate) {
    throw new AppError(
      'DUPLICATE_CONTACT',
      `${dupe.name || dupe.email || dupe.phone_e164} already has this ${dupe.email === email ? 'email' : 'phone number'}.`,
      409,
      { details: { existingId: dupe.public_id } },
    );
  }
  const publicId = newPublicId();
  const [id] = await ctx.repo.insert('contacts', {
    public_id: publicId,
    name: input.name || null,
    email,
    phone_e164: phone,
    company: input.company || null,
    city: input.city || null,
    country: input.country || null,
    lifecycle: input.lifecycle ?? (email || phone ? 'lead' : 'visitor'),
    custom_fields: JSON.stringify((await validateCustomFields(ctx.repo, input.customFields)) ?? {}),
    owner_user_id: (await resolveOwner(ctx, input.ownerId)) ?? null,
    source,
    last_seen_at: new Date(),
  });
  if (phone)
    await db.raw(
      'INSERT IGNORE INTO contact_channels (workspace_id, contact_id, type, address) VALUES (?,?,?,?)',
      [ctx.workspace.id, id, 'sms', phone],
    );
  if (email)
    await db.raw(
      'INSERT IGNORE INTO contact_channels (workspace_id, contact_id, type, address) VALUES (?,?,?,?)',
      [ctx.workspace.id, id, 'email', email],
    );
  await emit('contact.created', {
    workspaceId: ctx.workspace.id,
    contactId: id,
    source,
    userId: ctx.user?.id,
  });
  if (email || phone)
    emit('lead.captured', { workspaceId: ctx.workspace.id, contactId: id, source });
  return ctx.repo.table('contacts').where({ id }).first();
}

export async function updateContact(ctx, c, patch) {
  const row = {};
  if (patch.name !== undefined) row.name = patch.name || null;
  if (patch.email !== undefined) row.email = patch.email ? patch.email.toLowerCase() : null;
  if (patch.phone !== undefined) {
    row.phone_e164 = patch.phone ? normalizePhone(patch.phone, ctx.workspace.country) : null;
    if (patch.phone && !row.phone_e164)
      throw new AppError('VALIDATION_FAILED', 'Check the phone number', 422, {
        details: { fields: { phone: 'Use a number like +234 803 000 0000' } },
      });
  }
  for (const k of ['company', 'city', 'country'])
    if (patch[k] !== undefined) row[k] = patch[k] || null;
  if (patch.lifecycle) row.lifecycle = patch.lifecycle;
  if (patch.doNotContact !== undefined) row.do_not_contact = patch.doNotContact;
  if (patch.customFields)
    row.custom_fields = JSON.stringify({
      ...(json(c.custom_fields) ?? {}),
      ...(await validateCustomFields(ctx.repo, patch.customFields)),
    });
  const owner = await resolveOwner(ctx, patch.ownerId);
  if (owner !== undefined) row.owner_user_id = owner;
  if (row.email || row.phone_e164) {
    const dupe = await findDuplicate(ctx.repo, { email: row.email, phone: row.phone_e164 }, c.id);
    if (dupe)
      throw new AppError(
        'DUPLICATE_CONTACT',
        `${dupe.name || 'Another contact'} already has this ${dupe.email === row.email ? 'email' : 'phone number'}. Merge them instead.`,
        409,
        { details: { existingId: dupe.public_id } },
      );
  }
  if ((row.email || row.phone_e164) && c.lifecycle === 'visitor' && !row.lifecycle)
    row.lifecycle = 'lead';
  if (Object.keys(row).length) await ctx.repo.table('contacts').where({ id: c.id }).update(row);
  const changed = Object.keys(patch).filter((k) => k !== 'customFields');
  if (patch.lifecycle && patch.lifecycle !== c.lifecycle) {
    await logActivity({
      workspaceId: ctx.workspace.id,
      contactId: c.id,
      userId: ctx.user.id,
      type: 'lifecycle',
      summary: `Marked as ${patch.lifecycle}`,
    });
    if (patch.lifecycle === 'customer')
      emit('contact.became_customer', { workspaceId: ctx.workspace.id, contactId: c.id });
  }
  if (patch.doNotContact !== undefined && Boolean(patch.doNotContact) !== Boolean(c.do_not_contact))
    await logActivity({
      workspaceId: ctx.workspace.id,
      contactId: c.id,
      userId: ctx.user.id,
      type: 'dnc',
      summary: patch.doNotContact ? 'Added to do-not-contact' : 'Removed from do-not-contact',
    });
  if (changed.length)
    emit('contact.updated', { workspaceId: ctx.workspace.id, contactId: c.id, fields: changed });
  return ctx.repo.table('contacts').where({ id: c.id }).first();
}

/** Merge `other` into `keep`: conversations, channels, tags, deals, tasks, notes and consents move over. */
export async function mergeContacts(workspaceId, keep, other, userId = null) {
  if (keep.id === other.id)
    throw new AppError('VALIDATION_FAILED', 'Pick a different contact to merge', 422);
  await db.transaction(async (trx) => {
    for (const t of ['conversations', 'deals', 'tasks', 'activities', 'consents'])
      await trx(t)
        .where({ workspace_id: workspaceId, contact_id: other.id })
        .update({ contact_id: keep.id });
    // (type, address) is unique per workspace, so the other's channels simply move over.
    await trx('contact_channels').where({ contact_id: other.id }).update({ contact_id: keep.id });
    await trx.raw(
      'INSERT IGNORE INTO contact_tags (workspace_id, contact_id, tag_id, created_at, updated_at) SELECT workspace_id, ?, tag_id, created_at, updated_at FROM contact_tags WHERE contact_id = ?',
      [keep.id, other.id],
    );
    await trx('contact_tags').where({ contact_id: other.id }).delete();
    const fill = {};
    for (const k of ['name', 'email', 'phone_e164', 'company', 'city', 'country'])
      if (!keep[k] && other[k]) fill[k] = other[k];
    const rank = { visitor: 0, lead: 1, customer: 2 };
    if (rank[other.lifecycle] > rank[keep.lifecycle]) fill.lifecycle = other.lifecycle;
    fill.custom_fields = JSON.stringify({
      ...(json(other.custom_fields) ?? {}),
      ...(json(keep.custom_fields) ?? {}),
    });
    fill.lead_score = Math.max(keep.lead_score, other.lead_score);
    // Clear the other's unique keys first so the keeper can take them.
    await trx('contacts')
      .where({ id: other.id })
      .update({ deleted_at: new Date(), merged_into_id: keep.id, email: null, phone_e164: null });
    await trx('contacts').where({ id: keep.id }).update(fill);
  });
  await logActivity({
    workspaceId,
    contactId: keep.id,
    userId,
    type: 'merged',
    summary: `Merged with ${other.name || other.email || other.phone_e164 || 'a website visitor'}`,
  });
  emit('contact.merged', { workspaceId, contactId: keep.id, mergedId: other.id });
  return db('contacts').where({ id: keep.id }).first();
}

/** Groups of contacts sharing an email or phone number (possible duplicates). */
export async function duplicateGroups(repo) {
  const byEmail = await repo
    .table('contacts')
    .whereNull('deleted_at')
    .whereNotNull('email')
    .groupBy('email')
    .havingRaw('COUNT(*) > 1')
    .select('email')
    .limit(50);
  const byPhone = await repo
    .table('contacts')
    .whereNull('deleted_at')
    .whereNotNull('phone_e164')
    .groupBy('phone_e164')
    .havingRaw('COUNT(*) > 1')
    .select('phone_e164')
    .limit(50);
  const groups = [];
  for (const { email } of byEmail)
    groups.push({
      key: email,
      contacts: (await repo.table('contacts').whereNull('deleted_at').where({ email })).map((c) =>
        publicContact(c),
      ),
    });
  for (const { phone_e164: p } of byPhone)
    groups.push({
      key: p,
      contacts: (await repo.table('contacts').whereNull('deleted_at').where({ phone_e164: p })).map(
        (c) => publicContact(c),
      ),
    });
  return groups;
}

export async function setContactTags(repo, contact, tagIds) {
  const tags = tagIds.length
    ? await repo.table('tags').whereIn('public_id', tagIds).select('id', 'public_id')
    : [];
  const before = new Set(
    (await repo.table('contact_tags').where({ contact_id: contact.id }).pluck('tag_id')).map(
      Number,
    ),
  );
  if (tags.length !== tagIds.length)
    throw new AppError('VALIDATION_FAILED', 'Unknown tag', 422, {
      details: { fields: { tagIds: 'Unknown tag' } },
    });
  await repo.table('contact_tags').where({ contact_id: contact.id }).delete();
  if (tags.length)
    await repo.insert(
      'contact_tags',
      tags.map((t) => ({ contact_id: contact.id, tag_id: t.id })),
    );
  for (const t of tags)
    if (!before.has(Number(t.id)))
      emit('contact.tagged', {
        workspaceId: repo.workspaceId,
        contactId: contact.id,
        tagId: t.public_id,
      });
}

export async function recordConsent(
  ctx,
  contact,
  { channel, purpose, status, source, wording, ip },
) {
  await ctx.repo.insert('consents', {
    contact_id: contact.id,
    channel,
    purpose,
    status,
    source,
    wording: wording ?? null,
    ip: ip ?? null,
    recorded_by: ctx.user?.id ?? null,
  });
  await logActivity({
    workspaceId: ctx.workspace.id,
    contactId: contact.id,
    userId: ctx.user?.id,
    type: 'consent',
    summary: `${status === 'granted' ? 'Agreed to' : 'Opted out of'} ${purpose} ${channel === 'all' ? 'messages' : channel}`,
    data: { channel, purpose, status, source },
  });
  if (status === 'revoked')
    emit('consent.revoked', {
      workspaceId: ctx.workspace.id,
      contactId: contact.id,
      channel,
      purpose,
    });
}

/** NDPR/GDPR: everything we hold about one contact. */
export async function exportContact(repo, c) {
  const convs = await repo.table('conversations').where({ contact_id: c.id });
  const messages = convs.length
    ? await repo
        .table('messages')
        .whereIn(
          'conversation_id',
          convs.map((x) => x.id),
        )
        .whereNot('type', 'note')
        .orderBy('id')
    : [];
  return {
    exportedAt: new Date().toISOString(),
    contact: publicContact(c),
    channels: await db('contact_channels')
      .where({ contact_id: c.id })
      .select('type', 'address', 'created_at'),
    consents: await db('consents')
      .where({ contact_id: c.id })
      .select('channel', 'purpose', 'status', 'source', 'wording', 'created_at'),
    conversations: convs.map((cv) => ({
      id: cv.public_id,
      startedAt: cv.created_at,
      messages: messages
        .filter((m) => m.conversation_id === cv.id)
        .map((m) => ({
          from: m.sender === 'contact' ? 'you' : m.sender,
          text: m.body,
          at: m.created_at,
        })),
    })),
  };
}

/**
 * NDPR/GDPR erase: removes the contact and their conversations, messages, timeline,
 * calls (transcripts, recordings) and lead submissions.
 */
export async function eraseContact(workspaceId, c) {
  const recordings = await db('calls')
    .join('files', 'files.id', 'calls.recording_file_id')
    .where({ 'calls.workspace_id': workspaceId, 'calls.contact_id': c.id })
    .select('files.id', 'files.storage_key');
  await db.transaction(async (trx) => {
    await trx('lead_submissions').where({ workspace_id: workspaceId, contact_id: c.id }).delete();
    await trx('calls').where({ workspace_id: workspaceId, contact_id: c.id }).delete();
    if (recordings.length)
      await trx('files')
        .whereIn(
          'id',
          recordings.map((f) => f.id),
        )
        .delete();
    await trx('conversations').where({ workspace_id: workspaceId, contact_id: c.id }).delete();
    await trx('contacts').where({ id: c.id }).delete();
  });
  if (recordings.length) {
    const { resolveStorage } = await import('../../adapters/storage/index.js');
    const storage = await resolveStorage();
    for (const f of recordings) await storage.delete(f.storage_key).catch(() => {});
  }
}
