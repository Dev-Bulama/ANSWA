/**
 * Contacts & Leads, tags, custom fields, segments, consents, pipelines/deals
 * and tasks (/api/w/:ws/...), registered on the tenant router.
 */
import express from 'express';
import { z } from 'zod';
import { db } from '../../db/knex.js';
import { validate } from '../../middleware/validate.js';
import { requirePermission } from '../../middleware/tenant.js';
import { rateLimit } from '../../middleware/rateLimit.js';
import { audit } from '../../lib/audit.js';
import { AppError, notFound } from '../../lib/errors.js';
import { newPublicId } from '../../lib/ids.js';
import * as contacts from './contacts.js';
import * as pipeline from './pipeline.js';
import * as tasks from './tasks.js';
import { previewImport, runImport, exportCsv } from './csv.js';
import { logActivity } from './activity.js';
import { scoreContact, scoringRules, DEFAULT_SCORING } from './scoring.js';
import { registerOverviewContributor } from '../workspaces/overview.js';

const ULID = z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/);
const P = (extra = {}) => z.object({ ws: ULID, ...extra });
const COLORS = ['gray', 'red', 'orange', 'amber', 'green', 'teal', 'blue', 'violet', 'pink'];
const csvList = z.preprocess(
  (v) => (typeof v === 'string' ? v.split(',').filter(Boolean) : v),
  z.array(ULID).max(20),
);

export const filterSchema = z.object({
  q: z.string().trim().max(100).optional(),
  lifecycle: z.enum(contacts.LIFECYCLES).optional(),
  tags: csvList.optional(),
  tagMode: z.enum(['any', 'all']).optional(),
  owner: ULID.optional(),
  scoreMin: z.coerce.number().int().min(0).max(100).optional(),
  channel: z
    .enum([
      'web',
      'whatsapp',
      'sms',
      'telegram',
      'line',
      'viber',
      'messenger',
      'instagram',
      'voice',
      'email',
    ])
    .optional(),
  hasEmail: z.preprocess((v) => v === true || v === 'true' || v === '1', z.boolean()).optional(),
  hasPhone: z.preprocess((v) => v === true || v === 'true' || v === '1', z.boolean()).optional(),
  lastSeenDays: z.coerce.number().int().min(1).max(3650).optional(),
  consent: z.enum(['email', 'sms', 'whatsapp', 'voice']).optional(),
});

const contactInput = z.object({
  name: z.string().trim().max(160).optional(),
  email: z.union([z.email().max(191), z.literal('')]).optional(),
  phone: z.string().trim().max(32).optional(),
  company: z.string().trim().max(160).optional(),
  city: z.string().trim().max(120).optional(),
  country: z.union([z.string().regex(/^[A-Z]{2}$/), z.literal('')]).optional(),
  lifecycle: z.enum(contacts.LIFECYCLES).optional(),
  ownerId: ULID.nullable().optional(),
  customFields: z
    .record(z.string().max(48), z.union([z.string().max(500), z.number(), z.boolean(), z.null()]))
    .optional(),
  doNotContact: z.boolean().optional(),
});

async function segmentFilters(repo, publicId) {
  const s = await repo.table('segments').where({ public_id: publicId }).first();
  if (!s) throw notFound('Segment');
  return typeof s.filters === 'string' ? JSON.parse(s.filters) : s.filters;
}

async function filtersFrom(req) {
  const { segment, ...rest } = req.valid.query;
  return segment ? { ...(await segmentFilters(req.ctx.repo, segment)), ...rest } : rest;
}

export function registerCrmRoutes(r) {
  // ---------------- contacts ----------------
  const listQuery = filterSchema.extend({
    segment: ULID.optional(),
    sort: z.enum(['recent', 'created', 'score', 'name']).default('recent'),
    page: z.coerce.number().int().min(1).max(10_000).default(1),
    per: z.coerce.number().int().min(1).max(100).default(25),
  });
  r.get(
    '/contacts',
    requirePermission('contacts.read'),
    validate({ query: listQuery }),
    async (req, res) => {
      const { sort, page, per, ...f } = await filtersFrom(req);
      res.json(await contacts.listContacts(req.ctx.repo, f, { sort, page, per }));
    },
  );

  r.post(
    '/contacts',
    requirePermission('contacts.write'),
    validate({ body: contactInput }),
    async (req, res) => {
      const c = await contacts.createContact(req.ctx, req.valid.body);
      res.status(201).json(await contacts.contactDetail(req.ctx.repo, c));
    },
  );

  r.get('/contacts/duplicates', requirePermission('contacts.read'), async (req, res) => {
    res.json({ groups: await contacts.duplicateGroups(req.ctx.repo) });
  });

  r.get(
    '/contacts/export.csv',
    requirePermission('contacts.read'),
    validate({ query: filterSchema.extend({ segment: ULID.optional() }) }),
    async (req, res) => {
      const csv = await exportCsv(req.ctx.repo, await filtersFrom(req));
      await audit(req, 'contacts.exported');
      res.set('Content-Type', 'text/csv; charset=utf-8');
      res.set(
        'Content-Disposition',
        `attachment; filename="contacts-${new Date().toISOString().slice(0, 10)}.csv"`,
      );
      res.send(csv);
    },
  );

  const csvBody = express.text({ type: () => true, limit: '5mb' });
  r.post(
    '/contacts/import/preview',
    requirePermission('contacts.write'),
    csvBody,
    async (req, res) => {
      res.json(await previewImport(req.ctx.repo, req.body));
    },
  );
  r.post(
    '/contacts/import',
    requirePermission('contacts.write'),
    rateLimit({ name: 'contacts-import', limit: 10, windowSec: 3600, key: (req) => req.params.ws }),
    express.json({ limit: '6mb' }),
    validate({
      body: z.object({
        csv: z.string().min(1).max(5_000_000),
        mapping: z.record(z.string().max(200), z.string().max(60)),
        tagIds: z.array(ULID).max(10).default([]),
        updateExisting: z.boolean().default(true),
        consent: z.boolean().default(false),
      }),
    }),
    async (req, res) => {
      const b = req.valid.body;
      const result = await runImport(req.ctx, b.csv, b.mapping, b);
      await audit(req, 'contacts.imported', {
        meta: { created: result.created, updated: result.updated, consented: result.consented },
      });
      res.json(result);
    },
  );

  const C = P({ contactId: ULID });
  r.get(
    '/contacts/:contactId',
    requirePermission('contacts.read'),
    validate({ params: C }),
    async (req, res) => {
      const c = await contacts.getContact(req.ctx.repo, req.valid.params.contactId);
      res.json(await contacts.contactDetail(req.ctx.repo, c));
    },
  );
  r.patch(
    '/contacts/:contactId',
    requirePermission('contacts.write'),
    validate({ params: C, body: contactInput }),
    async (req, res) => {
      const c = await contacts.getContact(req.ctx.repo, req.valid.params.contactId);
      const updated = await contacts.updateContact(req.ctx, c, req.valid.body);
      res.json(await contacts.contactDetail(req.ctx.repo, updated));
    },
  );
  r.delete(
    '/contacts/:contactId',
    requirePermission('settings.manage'),
    validate({ params: C }),
    async (req, res) => {
      const c = await contacts.getContact(req.ctx.repo, req.valid.params.contactId);
      await contacts.eraseContact(req.ctx.workspace.id, c);
      await audit(req, 'contact.erased', { targetType: 'contact', targetId: c.public_id });
      res.json({ ok: true });
    },
  );
  r.get(
    '/contacts/:contactId/export',
    requirePermission('settings.manage'),
    validate({ params: C }),
    async (req, res) => {
      const c = await contacts.getContact(req.ctx.repo, req.valid.params.contactId);
      await audit(req, 'contact.exported', { targetType: 'contact', targetId: c.public_id });
      res.set('Content-Disposition', `attachment; filename="contact-${c.public_id}.json"`);
      res.json(await contacts.exportContact(req.ctx.repo, c));
    },
  );
  r.post(
    '/contacts/:contactId/merge',
    requirePermission('contacts.write'),
    validate({ params: C, body: z.object({ otherId: ULID }) }),
    async (req, res) => {
      const keep = await contacts.getContact(req.ctx.repo, req.valid.params.contactId);
      const other = await contacts.getContact(req.ctx.repo, req.valid.body.otherId);
      const merged = await contacts.mergeContacts(
        req.ctx.workspace.id,
        keep,
        other,
        req.ctx.user.id,
      );
      await audit(req, 'contact.merged', {
        targetType: 'contact',
        targetId: keep.public_id,
        meta: { merged: other.public_id },
      });
      res.json(await contacts.contactDetail(req.ctx.repo, merged));
    },
  );
  r.put(
    '/contacts/:contactId/tags',
    requirePermission('contacts.write'),
    validate({ params: C, body: z.object({ tagIds: z.array(ULID).max(30) }) }),
    async (req, res) => {
      const c = await contacts.getContact(req.ctx.repo, req.valid.params.contactId);
      await contacts.setContactTags(req.ctx.repo, c, req.valid.body.tagIds);
      res.json(await contacts.contactDetail(req.ctx.repo, c));
    },
  );
  r.post(
    '/contacts/:contactId/notes',
    requirePermission('contacts.write'),
    validate({ params: C, body: z.object({ body: z.string().trim().min(1).max(4000) }) }),
    async (req, res) => {
      const c = await contacts.getContact(req.ctx.repo, req.valid.params.contactId);
      await logActivity({
        workspaceId: req.ctx.workspace.id,
        contactId: c.id,
        userId: req.ctx.user.id,
        type: 'note',
        summary: req.valid.body.body.slice(0, 500),
        data: { body: req.valid.body.body },
      });
      res.status(201).json(await contacts.contactDetail(req.ctx.repo, c));
    },
  );
  r.post(
    '/contacts/:contactId/consents',
    requirePermission('contacts.write'),
    validate({
      params: C,
      body: z.object({
        channel: z.enum(['email', 'sms', 'whatsapp', 'voice', 'all']),
        purpose: z.enum(['marketing', 'transactional']).default('marketing'),
        status: z.enum(['granted', 'revoked']),
        source: z.string().trim().min(2).max(64).default('dashboard'),
        wording: z.string().trim().max(1000).optional(),
      }),
    }),
    async (req, res) => {
      const c = await contacts.getContact(req.ctx.repo, req.valid.params.contactId);
      await contacts.recordConsent(req.ctx, c, req.valid.body);
      res.status(201).json(await contacts.contactDetail(req.ctx.repo, c));
    },
  );
  r.post(
    '/contacts/:contactId/score',
    requirePermission('contacts.write'),
    validate({ params: C }),
    async (req, res) => {
      const c = await contacts.getContact(req.ctx.repo, req.valid.params.contactId);
      await scoreContact(c.id);
      res.json(await contacts.contactDetail(req.ctx.repo, c));
    },
  );

  // ---------------- tags ----------------
  const pubTag = (t, n) => ({
    id: t.public_id,
    name: t.name,
    color: t.color,
    contacts: n ?? undefined,
  });
  const tagBody = z.object({
    name: z.string().trim().min(1).max(48),
    color: z.enum(COLORS).default('gray'),
  });
  const dupe = (what) => (err) => {
    if (err?.code === 'ER_DUP_ENTRY')
      throw new AppError('VALIDATION_FAILED', `That ${what} already exists`, 422, {
        details: { fields: { name: 'Already exists', key: 'Already exists' } },
      });
    throw err;
  };
  r.get('/tags', requirePermission('contacts.read'), async (req, res) => {
    const rows = await req.ctx.repo.table('tags').orderBy('name');
    const counts = await req.ctx.repo
      .table('contact_tags')
      .groupBy('tag_id')
      .select('tag_id')
      .count({ n: '*' });
    res.json({
      tags: rows.map((t) => pubTag(t, Number(counts.find((c) => c.tag_id === t.id)?.n ?? 0))),
      colors: COLORS,
    });
  });
  r.post(
    '/tags',
    requirePermission('contacts.write'),
    validate({ body: tagBody }),
    async (req, res) => {
      const id = newPublicId();
      await req.ctx.repo.insert('tags', { public_id: id, ...req.valid.body }).catch(dupe('tag'));
      res.status(201).json({ tag: pubTag(await req.ctx.repo.findByPublicId('tags', id)) });
    },
  );
  const T = P({ tagId: ULID });
  r.patch(
    '/tags/:tagId',
    requirePermission('contacts.write'),
    validate({ params: T, body: tagBody.partial() }),
    async (req, res) => {
      const n = await req.ctx.repo
        .table('tags')
        .where({ public_id: req.valid.params.tagId })
        .update(req.valid.body)
        .catch(dupe('tag'));
      if (!n) throw notFound('Tag');
      res.json({ tag: pubTag(await req.ctx.repo.findByPublicId('tags', req.valid.params.tagId)) });
    },
  );
  r.delete(
    '/tags/:tagId',
    requirePermission('settings.manage'),
    validate({ params: T }),
    async (req, res) => {
      const n = await req.ctx.repo
        .table('tags')
        .where({ public_id: req.valid.params.tagId })
        .delete();
      if (!n) throw notFound('Tag');
      res.json({ ok: true });
    },
  );

  // ---------------- custom fields ----------------
  const pubField = (f) => ({
    id: f.public_id,
    key: f.key,
    label: f.label,
    type: f.type,
    options: (typeof f.options === 'string' ? JSON.parse(f.options) : f.options) ?? [],
    sort: f.sort,
  });
  const fieldBody = z.object({
    label: z.string().trim().min(1).max(80),
    key: z
      .string()
      .trim()
      .toLowerCase()
      .regex(/^[a-z][a-z0-9_]{0,47}$/, 'Lowercase letters, numbers and _ (e.g. birthday)')
      .optional(),
    type: z.enum(['text', 'number', 'date', 'select', 'boolean', 'url']),
    options: z.array(z.string().trim().min(1).max(60)).max(30).default([]),
  });
  r.get('/contact-fields', requirePermission('contacts.read'), async (req, res) => {
    res.json({
      fields: (await req.ctx.repo.table('contact_fields').orderBy('sort').orderBy('id')).map(
        pubField,
      ),
    });
  });
  r.post(
    '/contact-fields',
    requirePermission('settings.manage'),
    validate({ body: fieldBody }),
    async (req, res) => {
      const b = req.valid.body;
      if (b.type === 'select' && !b.options.length)
        throw new AppError('VALIDATION_FAILED', 'Add at least one option', 422, {
          details: { fields: { options: 'Add at least one option' } },
        });
      const key =
        b.key ??
        (
          b.label
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '_')
            .replace(/^_+|_+$/g, '')
            .replace(/^(\d)/, 'f_$1') || 'field'
        ).slice(0, 48);
      const id = newPublicId();
      const sort =
        Number((await req.ctx.repo.table('contact_fields').max({ m: 'sort' }).first()).m ?? 0) + 1;
      await req.ctx.repo
        .insert('contact_fields', {
          public_id: id,
          key,
          label: b.label,
          type: b.type,
          options: JSON.stringify(b.options),
          sort,
        })
        .catch(dupe('field'));
      res
        .status(201)
        .json({ field: pubField(await req.ctx.repo.findByPublicId('contact_fields', id)) });
    },
  );
  const F = P({ fieldId: ULID });
  r.patch(
    '/contact-fields/:fieldId',
    requirePermission('settings.manage'),
    validate({ params: F, body: fieldBody.omit({ key: true, type: true }).partial() }),
    async (req, res) => {
      const b = req.valid.body;
      const n = await req.ctx.repo
        .table('contact_fields')
        .where({ public_id: req.valid.params.fieldId })
        .update({
          ...(b.label ? { label: b.label } : {}),
          ...(b.options ? { options: JSON.stringify(b.options) } : {}),
        });
      if (!n) throw notFound('Field');
      res.json({
        field: pubField(
          await req.ctx.repo.findByPublicId('contact_fields', req.valid.params.fieldId),
        ),
      });
    },
  );
  r.delete(
    '/contact-fields/:fieldId',
    requirePermission('settings.manage'),
    validate({ params: F }),
    async (req, res) => {
      const n = await req.ctx.repo
        .table('contact_fields')
        .where({ public_id: req.valid.params.fieldId })
        .delete();
      if (!n) throw notFound('Field');
      res.json({ ok: true });
    },
  );

  // ---------------- segments ----------------
  const pubSeg = (s, count) => ({
    id: s.public_id,
    name: s.name,
    filters: typeof s.filters === 'string' ? JSON.parse(s.filters) : s.filters,
    count,
    createdAt: s.created_at,
  });
  const segBody = z.object({ name: z.string().trim().min(1).max(80), filters: filterSchema });
  r.get('/segments', requirePermission('contacts.read'), async (req, res) => {
    const rows = await req.ctx.repo.table('segments').orderBy('name');
    const out = [];
    for (const s of rows) {
      const f = typeof s.filters === 'string' ? JSON.parse(s.filters) : s.filters;
      out.push(
        pubSeg(
          s,
          Number((await contacts.contactsQuery(req.ctx.repo, f).count({ n: '*' }).first()).n),
        ),
      );
    }
    res.json({ segments: out });
  });
  r.post(
    '/segments',
    requirePermission('contacts.write'),
    validate({ body: segBody }),
    async (req, res) => {
      const id = newPublicId();
      await req.ctx.repo.insert('segments', {
        public_id: id,
        name: req.valid.body.name,
        filters: JSON.stringify(req.valid.body.filters),
        created_by: req.ctx.user.id,
      });
      res.status(201).json({ segment: pubSeg(await req.ctx.repo.findByPublicId('segments', id)) });
    },
  );
  const S = P({ segmentId: ULID });
  r.patch(
    '/segments/:segmentId',
    requirePermission('contacts.write'),
    validate({ params: S, body: segBody.partial() }),
    async (req, res) => {
      const b = req.valid.body;
      const n = await req.ctx.repo
        .table('segments')
        .where({ public_id: req.valid.params.segmentId })
        .update({
          ...(b.name ? { name: b.name } : {}),
          ...(b.filters ? { filters: JSON.stringify(b.filters) } : {}),
        });
      if (!n) throw notFound('Segment');
      res.json({
        segment: pubSeg(await req.ctx.repo.findByPublicId('segments', req.valid.params.segmentId)),
      });
    },
  );
  r.delete(
    '/segments/:segmentId',
    requirePermission('contacts.write'),
    validate({ params: S }),
    async (req, res) => {
      const n = await req.ctx.repo
        .table('segments')
        .where({ public_id: req.valid.params.segmentId })
        .delete();
      if (!n) throw notFound('Segment');
      res.json({ ok: true });
    },
  );

  // ---------------- CRM settings (lead scoring) ----------------
  const scoringBody = z
    .object({
      email: z.number().int().min(0).max(50),
      phone: z.number().int().min(0).max(50),
      perMessage: z.number().int().min(0).max(20),
      maxMessages: z.number().int().min(0).max(50),
      recent: z.number().int().min(0).max(50),
      recentDays: z.number().int().min(1).max(90),
      customer: z.number().int().min(0).max(50),
      highValue: z.number().int().min(0).max(50),
      openDeal: z.number().int().min(0).max(50),
      keywords: z
        .array(
          z.object({
            word: z.string().trim().min(2).max(40),
            points: z.number().int().min(1).max(50),
          }),
        )
        .max(30),
      ai: z.boolean(),
    })
    .partial();
  r.get('/crm/settings', requirePermission('contacts.read'), async (req, res) => {
    res.json({ scoring: await scoringRules(req.ctx.workspace.id), defaults: DEFAULT_SCORING });
  });
  r.patch(
    '/crm/settings',
    requirePermission('settings.manage'),
    validate({ body: z.object({ scoring: scoringBody }) }),
    async (req, res) => {
      const ws = await db('workspaces').where({ id: req.ctx.workspace.id }).first('settings');
      const settings =
        typeof ws.settings === 'string' ? JSON.parse(ws.settings) : (ws.settings ?? {});
      settings.crm = {
        ...settings.crm,
        scoring: { ...(settings.crm?.scoring ?? {}), ...req.valid.body.scoring },
      };
      await db('workspaces')
        .where({ id: req.ctx.workspace.id })
        .update({ settings: JSON.stringify(settings) });
      await audit(req, 'crm.scoring_updated');
      res.json({ scoring: await scoringRules(req.ctx.workspace.id) });
    },
  );

  // ---------------- pipelines & deals ----------------
  const stageInput = z.object({
    id: ULID.optional(),
    name: z.string().trim().min(1).max(60),
    color: z.enum(COLORS).default('gray'),
    probability: z.number().int().min(0).max(100).default(0),
    kind: z.enum(['open', 'won', 'lost']).default('open'),
  });
  r.get('/pipelines', requirePermission('contacts.read'), async (req, res) => {
    res.json({ pipelines: await pipeline.listPipelines(req.ctx.repo) });
  });
  r.post(
    '/pipelines',
    requirePermission('settings.manage'),
    validate({
      body: z.object({
        name: z.string().trim().min(1).max(80),
        stages: z.array(stageInput).min(2).max(12).optional(),
      }),
    }),
    async (req, res) => {
      await pipeline.createPipeline(req.ctx.repo, req.valid.body);
      res.status(201).json({ pipelines: await pipeline.listPipelines(req.ctx.repo) });
    },
  );
  const PL = P({ pipelineId: ULID });
  r.get(
    '/pipelines/:pipelineId/board',
    requirePermission('contacts.read'),
    validate({
      params: PL,
      query: z.object({ q: z.string().trim().max(100).optional(), owner: ULID.optional() }),
    }),
    async (req, res) => {
      res.json(await pipeline.board(req.ctx.repo, req.valid.params.pipelineId, req.valid.query));
    },
  );
  r.patch(
    '/pipelines/:pipelineId',
    requirePermission('settings.manage'),
    validate({
      params: PL,
      body: z.object({
        name: z.string().trim().min(1).max(80).optional(),
        stages: z.array(stageInput).min(2).max(12).optional(),
      }),
    }),
    async (req, res) => {
      await pipeline.updatePipeline(req.ctx.repo, req.valid.params.pipelineId, req.valid.body);
      res.json({ pipelines: await pipeline.listPipelines(req.ctx.repo) });
    },
  );
  r.delete(
    '/pipelines/:pipelineId',
    requirePermission('settings.manage'),
    validate({ params: PL }),
    async (req, res) => {
      await pipeline.deletePipeline(req.ctx.repo, req.valid.params.pipelineId);
      res.json({ pipelines: await pipeline.listPipelines(req.ctx.repo) });
    },
  );

  const dealInput = z.object({
    title: z.string().trim().min(1).max(160),
    value: z.number().int().min(0).max(1e13).optional(),
    currency: z.enum(['NGN', 'USD', 'GHS', 'KES', 'ZAR', 'GBP', 'CAD']).optional(),
    stageId: ULID,
    contactId: ULID.nullable().optional(),
    conversationId: ULID.optional(),
    ownerId: ULID.nullable().optional(),
    expectedCloseAt: z.iso.date().nullable().optional(),
    position: z.number().optional(),
    lostReason: z.string().trim().max(255).nullable().optional(),
  });
  r.post(
    '/deals',
    requirePermission('contacts.write'),
    validate({ body: dealInput }),
    async (req, res) => {
      res
        .status(201)
        .json({ deal: pipeline.publicDeal(await pipeline.createDeal(req.ctx, req.valid.body)) });
    },
  );
  const D = P({ dealId: ULID });
  r.get(
    '/deals/:dealId',
    requirePermission('contacts.read'),
    validate({ params: D }),
    async (req, res) => {
      const d = await pipeline.getDeal(req.ctx.repo, req.valid.params.dealId);
      const { timeline } = await import('./activity.js');
      res.json({
        deal: pipeline.publicDeal(d),
        timeline: await timeline(req.ctx.repo, { dealId: d.id }),
        tasks: await tasks.listTasks(req.ctx.repo, req.ctx.user.id, {
          status: 'all',
          dealId: d.id,
        }),
      });
    },
  );
  r.patch(
    '/deals/:dealId',
    requirePermission('contacts.write'),
    validate({ params: D, body: dealInput.partial() }),
    async (req, res) => {
      const d = await pipeline.getDeal(req.ctx.repo, req.valid.params.dealId);
      res.json({
        deal: pipeline.publicDeal(await pipeline.updateDeal(req.ctx, d, req.valid.body)),
      });
    },
  );
  r.delete(
    '/deals/:dealId',
    requirePermission('contacts.write'),
    validate({ params: D }),
    async (req, res) => {
      const n = await req.ctx.repo
        .table('deals')
        .where({ public_id: req.valid.params.dealId })
        .whereNull('deleted_at')
        .update({ deleted_at: new Date() });
      if (!n) throw notFound('Deal');
      res.json({ ok: true });
    },
  );

  // ---------------- tasks ----------------
  const taskInput = z.object({
    title: z.string().trim().min(1).max(200),
    notes: z.string().trim().max(4000).nullable().optional(),
    dueAt: z.iso.datetime({ offset: true }).nullable().optional(),
    remindAt: z.iso.datetime({ offset: true }).nullable().optional(),
    assigneeId: ULID.nullable().optional(),
    contactId: ULID.nullable().optional(),
    dealId: ULID.nullable().optional(),
    conversationId: ULID.nullable().optional(),
  });
  r.get(
    '/tasks',
    requirePermission('contacts.read'),
    validate({
      query: z.object({
        status: z.enum(['open', 'done', 'all']).default('open'),
        mine: z.enum(['1', 'true']).optional(),
        contact: ULID.optional(),
      }),
    }),
    async (req, res) => {
      const q = req.valid.query;
      let contactId;
      if (q.contact) contactId = (await contacts.getContact(req.ctx.repo, q.contact)).id;
      res.json({
        tasks: await tasks.listTasks(req.ctx.repo, req.ctx.user.id, {
          status: q.status,
          mine: Boolean(q.mine),
          contactId,
        }),
      });
    },
  );
  r.post(
    '/tasks',
    requirePermission('contacts.write'),
    validate({ body: taskInput }),
    async (req, res) => {
      res
        .status(201)
        .json({ task: tasks.publicTask(await tasks.createTask(req.ctx, req.valid.body)) });
    },
  );
  const TK = P({ taskId: ULID });
  r.patch(
    '/tasks/:taskId',
    requirePermission('contacts.write'),
    validate({
      params: TK,
      body: taskInput.partial().extend({ completed: z.boolean().optional() }),
    }),
    async (req, res) => {
      const t = await tasks.getTask(req.ctx.repo, req.valid.params.taskId);
      res.json({ task: tasks.publicTask(await tasks.updateTask(req.ctx, t, req.valid.body)) });
    },
  );
  r.delete(
    '/tasks/:taskId',
    requirePermission('contacts.write'),
    validate({ params: TK }),
    async (req, res) => {
      const n = await req.ctx.repo
        .table('tasks')
        .where({ public_id: req.valid.params.taskId })
        .delete();
      if (!n) throw notFound('Task');
      res.json({ ok: true });
    },
  );
}

// Home: open tasks due today and the pipeline value.
registerOverviewContributor(async (ctx, result) => {
  const endOfDay = new Date();
  endOfDay.setUTCHours(23, 59, 59, 999);
  const [due, pipe] = await Promise.all([
    ctx.repo
      .table('tasks')
      .whereNull('completed_at')
      .where('due_at', '<=', endOfDay)
      .count({ n: '*' })
      .first(),
    ctx.repo
      .table('deals')
      .whereNull('deals.deleted_at')
      .join('pipeline_stages as s', 's.id', 'deals.stage_id')
      .where('s.kind', 'open')
      .sum({ v: 'deals.value_minor' })
      .count({ n: '*' })
      .first(),
  ]);
  result.metrics.tasksDue = Number(due.n);
  result.metrics.pipeline = {
    value: Number(pipe.v ?? 0),
    deals: Number(pipe.n),
    currency: ctx.workspace.currency,
  };
});
