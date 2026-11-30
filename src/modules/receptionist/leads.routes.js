/** Tenant API: lead sources, leads, do-not-contact list, receptionist analytics. */
import { z } from 'zod';
import { db } from '../../db/knex.js';
import { validate } from '../../middleware/validate.js';
import { requirePermission } from '../../middleware/tenant.js';
import { audit } from '../../lib/audit.js';
import { AppError, notFound } from '../../lib/errors.js';
import { encrypt } from '../../lib/crypto.js';
import { normalizePhone } from '../../lib/phone.js';
import * as leads from './leads.js';
import { addDnc } from './compliance.js';
import { receptionistSettings } from './settings.js';
import { formatMoney } from '../../lib/money.js';

const ULID = z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/);
const WS = z.object({ ws: ULID });
const SP = z.object({ ws: ULID, sourceId: ULID });
const DP = z.object({ ws: ULID, entryId: ULID });
const LP = z.object({ ws: ULID, leadId: ULID });
const json = (v) => (typeof v === 'string' ? JSON.parse(v) : (v ?? {}));

const configSchema = z
  .object({
    title: z.string().trim().max(120).nullish(),
    intro: z.string().trim().max(400).nullish(),
    fields: z
      .array(z.enum(['name', 'phone', 'email', 'message', 'service', 'postcode', 'company']))
      .min(1)
      .max(7),
    whatsappTemplateId: ULID.nullish(),
  })
  .partial();

const sourceSchema = z.object({
  type: z.enum(leads.SOURCE_TYPES),
  name: z.string().trim().min(1).max(120),
  config: configSchema.prefault({}),
  credential: z.string().trim().min(8).max(500).nullish(), // FB page token / Google webhook key
  externalId: z
    .string()
    .regex(/^\d{5,30}$/)
    .nullish(), // FB page id
});

async function sourceByPublic(repo, id) {
  const s = await repo.table('lead_sources').where({ public_id: id }).first();
  if (!s) throw notFound('Lead source');
  return s;
}

function serializeLead(l, src, contact) {
  const p = json(l.payload);
  return {
    id: l.public_id,
    source: src ? { id: src.public_id, name: src.name, type: src.type } : null,
    contact: contact
      ? {
          id: contact.public_id,
          name: contact.name,
          phone: contact.phone_e164,
          email: contact.email,
        }
      : null,
    fields: p.fields ?? {},
    isTest: Boolean(l.is_test),
    status: l.status,
    statusDetail: l.status_detail,
    channel: l.channel,
    responseMs: l.response_ms,
    contactAt: l.contact_at,
    createdAt: l.created_at,
  };
}

export function registerLeadRoutes(r) {
  // ---------------- sources ----------------
  r.get('/receptionist/lead-sources', requirePermission('workspace.read'), async (req, res) => {
    const rows = await req.ctx.repo.table('lead_sources').orderBy('id');
    const counts = await req.ctx.repo
      .table('lead_submissions')
      .where({ is_test: false })
      .groupBy('source_id')
      .select('source_id')
      .count({ n: '*' });
    const m = new Map(counts.map((c) => [c.source_id, c.n]));
    res.json({ sources: rows.map((s) => leads.serializeSource(s, { leads: m.get(s.id) })) });
  });
  r.post(
    '/receptionist/lead-sources',
    requirePermission('settings.manage'),
    validate({ params: WS, body: sourceSchema }),
    async (req, res) => {
      const b = req.valid.body;
      if (b.type === 'facebook' && (!b.externalId || !b.credential))
        throw new AppError('VALIDATION_FAILED', 'Please check the highlighted fields', 422, {
          details: {
            fields: {
              externalId: 'Your Facebook Page ID',
              credential: 'A Page access token with leads_retrieval',
            },
          },
        });
      if (b.type === 'google' && !b.credential)
        throw new AppError('VALIDATION_FAILED', 'Please check the highlighted fields', 422, {
          details: {
            fields: { credential: 'Choose a webhook key (you paste the same key in Google Ads)' },
          },
        });
      if (
        b.type === 'facebook' &&
        (await db('lead_sources')
          .where({ type: 'facebook', external_id: b.externalId, active: true })
          .first('id'))
      )
        throw new AppError(
          'PAGE_TAKEN',
          'That Facebook Page is already connected to a workspace.',
          409,
        );
      const src = await leads.createSource(req.ctx.workspace, b);
      await audit(req, 'lead_source.create', {
        targetType: 'lead_source',
        targetId: src.public_id,
        meta: { type: b.type },
      });
      res.status(201).json({ source: leads.serializeSource(src) });
    },
  );
  r.patch(
    '/receptionist/lead-sources/:sourceId',
    requirePermission('settings.manage'),
    validate({
      params: SP,
      body: z
        .object({
          name: z.string().trim().min(1).max(120),
          active: z.boolean(),
          config: configSchema,
          credential: z.string().trim().min(8).max(500),
        })
        .partial(),
    }),
    async (req, res) => {
      const src = await sourceByPublic(req.ctx.repo, req.valid.params.sourceId);
      const b = req.valid.body;
      const patch = {};
      if (b.name !== undefined) patch.name = b.name;
      if (b.active !== undefined) patch.active = b.active;
      if (b.config) patch.config = JSON.stringify({ ...json(src.config), ...b.config });
      if (b.credential) patch.credentials_enc = encrypt(b.credential);
      if (Object.keys(patch).length)
        await req.ctx.repo.table('lead_sources').where({ id: src.id }).update(patch);
      res.json({
        source: leads.serializeSource(
          await req.ctx.repo.table('lead_sources').where({ id: src.id }).first(),
        ),
      });
    },
  );
  r.delete(
    '/receptionist/lead-sources/:sourceId',
    requirePermission('settings.manage'),
    validate({ params: SP }),
    async (req, res) => {
      const src = await sourceByPublic(req.ctx.repo, req.valid.params.sourceId);
      await req.ctx.repo
        .table('lead_sources')
        .where({ id: src.id })
        .update({ active: false, token: `x${src.token}`.slice(0, 48) });
      await audit(req, 'lead_source.delete', {
        targetType: 'lead_source',
        targetId: src.public_id,
      });
      res.json({ ok: true });
    },
  );
  r.post(
    '/receptionist/lead-sources/:sourceId/test',
    requirePermission('settings.manage'),
    validate({ params: SP }),
    async (req, res) => {
      const src = await sourceByPublic(req.ctx.repo, req.valid.params.sourceId);
      const { submission } = await leads.intake(src, {
        raw: {
          name: 'Test Lead',
          phone: '+15555550100',
          email: 'test.lead@example.com',
          message: 'This is a test lead.',
        },
        isTest: true,
      });
      res.status(201).json({ lead: serializeLead(submission, src, null) });
    },
  );

  // ---------------- leads ----------------
  r.get(
    '/receptionist/leads',
    requirePermission('contacts.read'),
    validate({
      params: WS,
      query: z.object({
        status: z.enum(['received', 'contacted', 'scheduled', 'blocked', 'failed']).optional(),
        page: z.coerce.number().int().min(1).max(1000).default(1),
      }),
    }),
    async (req, res) => {
      const { status, page } = req.valid.query;
      const q = () => {
        const qb = req.ctx.repo.table('lead_submissions');
        if (status) qb.where('status', status);
        return qb;
      };
      const [{ n }] = await q().count({ n: '*' });
      const rows = await q()
        .orderBy('id', 'desc')
        .limit(25)
        .offset((page - 1) * 25);
      const srcs = await req.ctx.repo
        .table('lead_sources')
        .whereIn('id', [...new Set(rows.map((x) => x.source_id))]);
      const cids = [...new Set(rows.map((x) => x.contact_id).filter(Boolean))];
      const contacts = cids.length ? await req.ctx.repo.table('contacts').whereIn('id', cids) : [];
      const sm = new Map(srcs.map((s) => [s.id, s]));
      const cm = new Map(contacts.map((c) => [c.id, c]));
      const done = await req.ctx.repo
        .table('lead_submissions')
        .where({ status: 'contacted', is_test: false })
        .whereNotNull('response_ms')
        .select('response_ms');
      const sorted = done.map((d) => d.response_ms).sort((a, b) => a - b);
      res.json({
        leads: rows.map((l) => serializeLead(l, sm.get(l.source_id), cm.get(l.contact_id))),
        total: Number(n),
        page,
        medianResponseMs: sorted.length ? sorted[Math.floor(sorted.length / 2)] : null,
      });
    },
  );
  r.post(
    '/receptionist/leads/:leadId/retry',
    requirePermission('inbox.reply'),
    validate({ params: LP }),
    async (req, res) => {
      const l = await req.ctx.repo
        .table('lead_submissions')
        .where({ public_id: req.valid.params.leadId })
        .first();
      if (!l) throw notFound('Lead');
      if (l.is_test) throw new AppError('TEST_LEAD', 'Test leads aren’t contacted.', 409);
      await req.ctx.repo
        .table('lead_submissions')
        .where({ id: l.id })
        .update({ status: 'received', status_detail: null });
      const fresh = await leads.processLead(l.id);
      const src = await req.ctx.repo.table('lead_sources').where({ id: l.source_id }).first();
      const contact = l.contact_id
        ? await req.ctx.repo.table('contacts').where({ id: l.contact_id }).first()
        : null;
      res.json({
        lead: serializeLead(
          fresh ?? (await req.ctx.repo.table('lead_submissions').where({ id: l.id }).first()),
          src,
          contact,
        ),
      });
    },
  );

  // ---------------- do-not-contact ----------------
  r.get('/receptionist/dnc', requirePermission('contacts.read'), async (req, res) => {
    const rows = await req.ctx.repo.table('dnc_entries').orderBy('id', 'desc').limit(500);
    res.json({
      entries: rows.map((d) => ({
        id: d.public_id,
        value: d.value,
        kind: d.kind,
        reason: d.reason,
        source: d.source,
        createdAt: d.created_at,
      })),
    });
  });
  r.post(
    '/receptionist/dnc',
    requirePermission('contacts.write'),
    validate({
      params: WS,
      body: z.object({
        values: z.array(z.string().trim().min(5).max(191)).min(1).max(500),
        reason: z.string().trim().max(160).nullish(),
      }),
    }),
    async (req, res) => {
      const ws = req.ctx.workspace;
      const added = [];
      const invalid = [];
      for (const v of req.valid.body.values) {
        const isEmail = v.includes('@');
        if (!isEmail && !normalizePhone(v, ws.country)) {
          invalid.push(v);
          continue;
        }
        const out = await addDnc(
          ws.id,
          { value: v, reason: req.valid.body.reason ?? null, source: 'manual' },
          ws.country,
        );
        if (out) added.push(out);
      }
      await audit(req, 'dnc.add', {
        targetType: 'workspace',
        targetId: ws.public_id,
        meta: { count: added.length },
      });
      res.status(201).json({ added: added.length, invalid });
    },
  );
  r.delete(
    '/receptionist/dnc/:entryId',
    requirePermission('contacts.write'),
    validate({ params: DP }),
    async (req, res) => {
      const e = await req.ctx.repo
        .table('dnc_entries')
        .where({ public_id: req.valid.params.entryId })
        .first();
      if (!e) throw notFound('Entry');
      await req.ctx.repo.table('dnc_entries').where({ id: e.id }).delete();
      await audit(req, 'dnc.remove', { targetType: 'dnc_entry', targetId: e.public_id });
      res.json({ ok: true });
    },
  );

  // ---------------- analytics ----------------
  r.get(
    '/receptionist/analytics',
    requirePermission('analytics.read'),
    validate({
      params: WS,
      query: z.object({ days: z.coerce.number().int().min(1).max(365).default(30) }),
    }),
    async (req, res) => {
      const ws = req.ctx.workspace;
      const since = new Date(Date.now() - req.valid.query.days * 86400_000);
      const calls = await req.ctx.repo
        .table('calls')
        .where('started_at', '>=', since)
        .whereNot('engine', 'simulator')
        .select(
          'outcome',
          'direction',
          'duration_s',
          'started_at',
          'text_back_at',
          'conversation_id',
          'after_hours',
          'booking_id',
          'lead_score',
        );
      const inbound = calls.filter((c) => c.direction === 'inbound');
      const by = (o) => inbound.filter((c) => c.outcome === o).length;
      const missed = inbound.filter((c) => ['missed', 'abandoned'].includes(c.outcome));
      // "Recovered": a missed call whose text-back conversation got a reply from the caller.
      const convIds = missed
        .filter((c) => c.text_back_at && c.conversation_id)
        .map((c) => c.conversation_id);
      const replied = convIds.length
        ? await db('messages')
            .whereIn('conversation_id', convIds)
            .where({ direction: 'in' })
            .distinct('conversation_id')
            .pluck('conversation_id')
        : [];
      const talked = inbound.filter((c) => c.duration_s > 0 && !['missed'].includes(c.outcome));
      const avg = talked.length
        ? Math.round(talked.reduce((a, c) => a + c.duration_s, 0) / talked.length)
        : 0;
      // Heatmap: calls by weekday × hour in the business time zone.
      const tz = ws.timezone || 'UTC';
      const fmt = new Intl.DateTimeFormat('en-US', {
        timeZone: tz,
        weekday: 'short',
        hour: 'numeric',
        hourCycle: 'h23',
      });
      const days = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
      const heat = days.map(() => Array(24).fill(0));
      for (const c of inbound) {
        const parts = Object.fromEntries(
          fmt.formatToParts(new Date(c.started_at)).map((p) => [p.type, p.value]),
        );
        const d = days.indexOf(parts.weekday);
        if (d >= 0) heat[d][Number(parts.hour) % 24]++;
      }
      const s = receptionistSettings(ws);
      const booked = by('booked');
      const answeredByAi = inbound.filter((c) =>
        ['answered', 'booked', 'transferred'].includes(c.outcome),
      ).length;
      const afterHoursHandled = inbound.filter(
        (c) =>
          c.after_hours && ['answered', 'booked', 'transferred', 'voicemail'].includes(c.outcome),
      ).length;
      const revenueSaved = (booked + replied.length) * Number(s.avgJobValue || 0);
      const leadRows = await req.ctx.repo
        .table('lead_submissions')
        .where('created_at', '>=', since)
        .where({ is_test: false })
        .select('status', 'response_ms');
      const resp = leadRows
        .filter((l) => l.response_ms != null)
        .map((l) => l.response_ms)
        .sort((a, b) => a - b);
      res.json({
        days: req.valid.query.days,
        calls: {
          total: inbound.length,
          answered: answeredByAi,
          booked,
          transferred: by('transferred'),
          voicemail: by('voicemail'),
          missed: missed.length,
          recovered: replied.length,
          textBacks: missed.filter((c) => c.text_back_at).length,
          afterHoursHandled,
          avgDurationS: avg,
          outbound: calls.length - inbound.length,
          answerRate: inbound.length ? Math.round((answeredByAi / inbound.length) * 100) : 0,
        },
        heatmap: { days, hours: heat },
        revenueSaved,
        revenueSavedLabel: formatMoney(revenueSaved, ws.currency ?? 'USD'),
        avgJobValue: Number(s.avgJobValue || 0),
        leads: {
          total: leadRows.length,
          contacted: leadRows.filter((l) => l.status === 'contacted').length,
          blocked: leadRows.filter((l) => l.status === 'blocked').length,
          medianResponseMs: resp.length ? resp[Math.floor(resp.length / 2)] : null,
          under60s: resp.filter((x) => x <= 60_000).length,
        },
      });
    },
  );
}
