/** Pipelines (customisable stages) and deals for the kanban board. */
import { db } from '../../db/knex.js';
import { AppError, notFound } from '../../lib/errors.js';
import { newPublicId } from '../../lib/ids.js';
import { emit } from '../../lib/events.js';
import { logActivity } from './activity.js';

export const DEFAULT_STAGES = [
  { name: 'New lead', color: 'blue', probability: 10, kind: 'open' },
  { name: 'Qualified', color: 'violet', probability: 30, kind: 'open' },
  { name: 'Proposal sent', color: 'amber', probability: 60, kind: 'open' },
  { name: 'Won', color: 'green', probability: 100, kind: 'won' },
  { name: 'Lost', color: 'gray', probability: 0, kind: 'lost' },
];

export async function ensureDefaultPipeline(repo) {
  const existing = await repo.table('pipelines').orderBy('sort').first();
  if (existing) return existing;
  const id = newPublicId();
  const [pid] = await repo.insert('pipelines', { public_id: id, name: 'Sales', is_default: true });
  await repo.insert(
    'pipeline_stages',
    DEFAULT_STAGES.map((s, i) => ({ public_id: newPublicId(), pipeline_id: pid, sort: i, ...s })),
  );
  return repo.table('pipelines').where({ id: pid }).first();
}

const pubStage = (s) => ({
  id: s.public_id,
  name: s.name,
  color: s.color,
  probability: s.probability,
  kind: s.kind,
  sort: s.sort,
});

export function publicDeal(d) {
  return {
    id: d.public_id,
    title: d.title,
    value: Number(d.value_minor),
    currency: d.currency,
    position: d.position,
    stageId: d.stage_public_id,
    pipelineId: d.pipeline_public_id,
    contact: d.contact_public_id
      ? {
          id: d.contact_public_id,
          name: d.contact_name,
          email: d.contact_email,
          phone: d.contact_phone,
        }
      : null,
    owner: d.owner_public_id ? { id: d.owner_public_id, name: d.owner_name } : null,
    expectedCloseAt: d.expected_close_at,
    closedAt: d.closed_at,
    lostReason: d.lost_reason,
    createdAt: d.created_at,
    updatedAt: d.updated_at,
  };
}

export function dealsQuery(repo) {
  return repo
    .table('deals')
    .whereNull('deals.deleted_at')
    .join('pipeline_stages as s', 's.id', 'deals.stage_id')
    .join('pipelines as p', 'p.id', 'deals.pipeline_id')
    .leftJoin('contacts as c', 'c.id', 'deals.contact_id')
    .leftJoin('users as u', 'u.id', 'deals.owner_user_id')
    .select(
      'deals.*',
      's.public_id as stage_public_id',
      's.kind as stage_kind',
      's.name as stage_name',
      'p.public_id as pipeline_public_id',
      'c.public_id as contact_public_id',
      'c.name as contact_name',
      'c.email as contact_email',
      'c.phone_e164 as contact_phone',
      'u.public_id as owner_public_id',
      'u.name as owner_name',
    );
}

export async function listPipelines(repo) {
  await ensureDefaultPipeline(repo);
  const pipelines = await repo.table('pipelines').orderBy('sort').orderBy('id');
  const stages = await repo.table('pipeline_stages').orderBy('sort');
  return pipelines.map((p) => ({
    id: p.public_id,
    name: p.name,
    isDefault: Boolean(p.is_default),
    stages: stages.filter((s) => s.pipeline_id === p.id).map(pubStage),
  }));
}

export async function board(repo, pipelinePublicId, { q, owner } = {}) {
  const p = await repo.table('pipelines').where({ public_id: pipelinePublicId }).first();
  if (!p) throw notFound('Pipeline');
  const stages = await repo.table('pipeline_stages').where({ pipeline_id: p.id }).orderBy('sort');
  let dq = dealsQuery(repo).where('deals.pipeline_id', p.id);
  if (q) {
    const like = `%${q.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
    dq = dq.where((w) => w.where('deals.title', 'like', like).orWhere('c.name', 'like', like));
  }
  if (owner) dq = dq.where('u.public_id', owner);
  const deals = await dq.orderBy('deals.position').orderBy('deals.id');
  return {
    pipeline: { id: p.public_id, name: p.name },
    stages: stages.map((s) => {
      const ds = deals.filter((d) => d.stage_id === s.id);
      return {
        ...pubStage(s),
        deals: ds.map(publicDeal),
        count: ds.length,
        total: ds.reduce((n, d) => n + Number(d.value_minor), 0),
      };
    }),
  };
}

export async function createPipeline(repo, { name, stages }) {
  const id = newPublicId();
  const sort = Number((await repo.table('pipelines').max({ m: 'sort' }).first()).m ?? 0) + 1;
  const [pid] = await repo.insert('pipelines', { public_id: id, name, sort });
  await repo.insert(
    'pipeline_stages',
    (stages?.length ? stages : DEFAULT_STAGES).map((s, i) => ({
      public_id: newPublicId(),
      pipeline_id: pid,
      sort: i,
      name: s.name,
      color: s.color ?? 'gray',
      probability: s.probability ?? 0,
      kind: s.kind ?? 'open',
    })),
  );
  return id;
}

/** Replace a pipeline's stages: keep ids that are sent, add new ones, remove missing (only if empty). */
export async function updatePipeline(repo, publicId, { name, stages }) {
  const p = await repo.table('pipelines').where({ public_id: publicId }).first();
  if (!p) throw notFound('Pipeline');
  if (name) await repo.table('pipelines').where({ id: p.id }).update({ name });
  if (stages) {
    const current = await repo.table('pipeline_stages').where({ pipeline_id: p.id });
    const keep = new Set(stages.filter((s) => s.id).map((s) => s.id));
    for (const s of current.filter((c) => !keep.has(c.public_id))) {
      const used = await repo
        .table('deals')
        .where({ stage_id: s.id })
        .whereNull('deleted_at')
        .first('id');
      if (used)
        throw new AppError(
          'STAGE_IN_USE',
          `Move the deals out of “${s.name}” before removing it.`,
          409,
        );
      await repo.table('pipeline_stages').where({ id: s.id }).delete();
    }
    for (const [i, s] of stages.entries()) {
      const row = {
        name: s.name,
        color: s.color ?? 'gray',
        probability: s.probability ?? 0,
        kind: s.kind ?? 'open',
        sort: i,
      };
      if (s.id) {
        const n = await repo
          .table('pipeline_stages')
          .where({ pipeline_id: p.id, public_id: s.id })
          .update(row);
        if (!n) throw new AppError('VALIDATION_FAILED', 'Unknown stage', 422);
      } else
        await repo.insert('pipeline_stages', {
          public_id: newPublicId(),
          pipeline_id: p.id,
          ...row,
        });
    }
  }
}

export async function deletePipeline(repo, publicId) {
  const p = await repo.table('pipelines').where({ public_id: publicId }).first();
  if (!p) throw notFound('Pipeline');
  if ((await repo.table('pipelines').count({ n: '*' }).first()).n <= 1)
    throw new AppError('LAST_PIPELINE', 'You need at least one pipeline.', 409);
  if (await repo.table('deals').where({ pipeline_id: p.id }).whereNull('deleted_at').first('id'))
    throw new AppError('PIPELINE_IN_USE', 'Move or delete its deals first.', 409);
  await repo.table('deals').where({ pipeline_id: p.id }).delete();
  await repo.table('pipelines').where({ id: p.id }).delete();
}

async function stageById(repo, publicId) {
  const s = await repo.table('pipeline_stages').where({ public_id: publicId }).first();
  if (!s)
    throw new AppError('VALIDATION_FAILED', 'Unknown stage', 422, {
      details: { fields: { stageId: 'Unknown stage' } },
    });
  return s;
}

export async function getDeal(repo, publicId) {
  const d = await dealsQuery(repo).where('deals.public_id', publicId).first();
  if (!d) throw notFound('Deal');
  return d;
}

async function refs(ctx, input) {
  const out = {};
  if (input.contactId !== undefined) {
    if (input.contactId === null) out.contact_id = null;
    else {
      const c = await ctx.repo
        .table('contacts')
        .where({ public_id: input.contactId })
        .whereNull('deleted_at')
        .first('id');
      if (!c)
        throw new AppError('VALIDATION_FAILED', 'Unknown contact', 422, {
          details: { fields: { contactId: 'Unknown contact' } },
        });
      out.contact_id = c.id;
    }
  }
  if (input.ownerId !== undefined) {
    if (input.ownerId === null) out.owner_user_id = null;
    else {
      const m = await db('users as u')
        .join('workspace_members as wm', 'wm.user_id', 'u.id')
        .where({ 'wm.workspace_id': ctx.workspace.id, 'u.public_id': input.ownerId })
        .first('u.id');
      if (!m)
        throw new AppError('VALIDATION_FAILED', 'Choose a teammate', 422, {
          details: { fields: { ownerId: 'Not a teammate' } },
        });
      out.owner_user_id = m.id;
    }
  }
  if (input.conversationId) {
    const cv = await ctx.repo
      .table('conversations')
      .where({ public_id: input.conversationId })
      .first('id', 'contact_id');
    if (!cv) throw new AppError('VALIDATION_FAILED', 'Unknown conversation', 422);
    out.conversation_id = cv.id;
    if (out.contact_id === undefined) out.contact_id = cv.contact_id;
  }
  return out;
}

export async function createDeal(ctx, input) {
  const stage = await stageById(ctx.repo, input.stageId);
  const r = await refs(ctx, input);
  const top = await ctx.repo
    .table('deals')
    .where({ stage_id: stage.id })
    .min({ m: 'position' })
    .first();
  const id = newPublicId();
  const [dealId] = await ctx.repo.insert('deals', {
    public_id: id,
    pipeline_id: stage.pipeline_id,
    stage_id: stage.id,
    title: input.title,
    value_minor: input.value ?? 0,
    currency: input.currency ?? ctx.workspace.currency,
    position: (top?.m ?? 1000) - 1,
    expected_close_at: input.expectedCloseAt ? new Date(input.expectedCloseAt) : null,
    owner_user_id: ctx.user.id,
    ...r,
  });
  const d = await getDeal(ctx.repo, id);
  await logActivity({
    workspaceId: ctx.workspace.id,
    contactId: d.contact_id,
    dealId,
    userId: ctx.user.id,
    type: 'deal_created',
    summary: `Deal “${d.title}” created in ${d.stage_name}`,
  });
  emit('deal.created', { workspaceId: ctx.workspace.id, dealId });
  return d;
}

export async function updateDeal(ctx, d, patch) {
  const row = {};
  if (patch.title) row.title = patch.title;
  if (patch.value !== undefined) row.value_minor = patch.value;
  if (patch.expectedCloseAt !== undefined)
    row.expected_close_at = patch.expectedCloseAt ? new Date(patch.expectedCloseAt) : null;
  if (patch.lostReason !== undefined) row.lost_reason = patch.lostReason || null;
  if (patch.position !== undefined) row.position = patch.position;
  Object.assign(row, await refs(ctx, patch));
  let moved = null;
  if (patch.stageId && patch.stageId !== d.stage_public_id) {
    const s = await stageById(ctx.repo, patch.stageId);
    if (s.pipeline_id !== d.pipeline_id)
      throw new AppError('VALIDATION_FAILED', 'That stage belongs to another pipeline', 422);
    row.stage_id = s.id;
    row.closed_at = s.kind === 'open' ? null : new Date();
    moved = s;
  }
  if (Object.keys(row).length) await ctx.repo.table('deals').where({ id: d.id }).update(row);
  if (moved) {
    await logActivity({
      workspaceId: ctx.workspace.id,
      contactId: row.contact_id ?? d.contact_id,
      dealId: d.id,
      userId: ctx.user.id,
      type: 'deal_stage',
      summary: `“${d.title}” moved from ${d.stage_name} to ${moved.name}`,
      data: { from: d.stage_name, to: moved.name },
    });
    emit('deal.stage_changed', {
      workspaceId: ctx.workspace.id,
      dealId: d.id,
      from: d.stage_name,
      to: moved.name,
      kind: moved.kind,
    });
    if (moved.kind === 'won') {
      emit('deal.won', { workspaceId: ctx.workspace.id, dealId: d.id });
      const cid = row.contact_id ?? d.contact_id;
      if (cid) await db('contacts').where({ id: cid }).update({ lifecycle: 'customer' });
    }
  }
  return getDeal(ctx.repo, d.public_id);
}
