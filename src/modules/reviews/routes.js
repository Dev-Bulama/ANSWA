/** Dashboard API: reviews, review requests, settings, AI reply drafts. */
import { z } from 'zod';
import { db } from '../../db/knex.js';
import { validate } from '../../middleware/validate.js';
import { requirePermission } from '../../middleware/tenant.js';
import { audit } from '../../lib/audit.js';
import { AppError, notFound } from '../../lib/errors.js';
import { newPublicId } from '../../lib/ids.js';
import * as svc from './service.js';
import * as google from './google.js';
import * as places from './places.js';
import * as contacts from '../crm/contacts.js';
import { normalizePhone } from '../../lib/phone.js';

const ULID = z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/);
const WS = z.object({ ws: ULID });
const RP = z.object({ ws: ULID, reviewId: ULID });

async function reviewBy(repo, id) {
  const r = await repo.table('reviews').where({ public_id: id }).first();
  if (!r) throw notFound('Review');
  return r;
}

const PERIOD = z.object({
  day: z.enum(google.DAYS),
  open: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  close: z.string().regex(/^([01]\d|2[0-4]):[0-5]\d$/),
});

export function registerReviewRoutes(r) {
  // ---- Google Business Profile (D-134); registered before /reviews/:reviewId ----
  r.get(
    '/reviews/google',
    requirePermission('workspace.read'),
    validate({ params: WS }),
    async (req, res) => res.json(await google.googleOverview(req.ctx.workspace, req.ctx.user)),
  );
  r.post(
    '/reviews/google/connect',
    requirePermission('settings.manage'),
    validate({ params: WS }),
    async (req, res) => res.json({ url: await google.connectUrl(req.ctx.workspace, req.ctx.user) }),
  );
  r.post(
    '/reviews/google/demo',
    requirePermission('settings.manage'),
    validate({ params: WS }),
    async (req, res) => res.json({ integration: await google.connectDemo(req.ctx.workspace) }),
  );
  r.patch(
    '/reviews/google',
    requirePermission('settings.manage'),
    validate({
      params: WS,
      body: z
        .object({
          location: z.string().max(200),
          autoReply: z.boolean(),
          autoReplyMin: z.number().int().min(1).max(5),
        })
        .partial(),
    }),
    async (req, res) =>
      res.json({ integration: await google.updateGoogle(req.ctx.workspace, req.valid.body) }),
  );
  r.post(
    '/reviews/google/sync',
    requirePermission('settings.manage'),
    validate({ params: WS }),
    async (req, res) => res.json({ integration: await google.syncNow(req.ctx.workspace) }),
  );
  r.post(
    '/reviews/google/answer-existing',
    requirePermission('settings.manage'),
    validate({
      params: WS,
      body: z.object({ minRating: z.number().int().min(1).max(5).default(4) }),
    }),
    async (req, res) => res.json(await google.answerExisting(req.ctx.workspace, req.valid.body)),
  );
  r.delete(
    '/reviews/google',
    requirePermission('settings.manage'),
    validate({ params: WS }),
    async (req, res) => {
      await google.disconnectGoogle(req.ctx.workspace);
      res.status(204).end();
    },
  );
  r.post(
    '/reviews/google/posts',
    requirePermission('settings.manage'),
    validate({
      params: WS,
      body: z.object({
        summary: z.string().trim().min(3).max(1500),
        url: z.url().max(1000).nullish(),
        imageUrl: z.url().max(1000).nullish(),
      }),
    }),
    async (req, res) =>
      res.status(201).json({ post: await google.postToGoogle(req.ctx.workspace, req.valid.body) }),
  );
  r.put(
    '/reviews/google/hours',
    requirePermission('settings.manage'),
    validate({ params: WS, body: z.object({ periods: z.array(PERIOD).max(28) }) }),
    async (req, res) =>
      res.json({
        integration: await google.setGoogleHours(req.ctx.workspace, req.valid.body.periods),
      }),
  );
  // ---- Google reviews through the Places API (D-145): no Business Profile access needed ----
  r.get(
    '/reviews/places',
    requirePermission('workspace.read'),
    validate({ params: WS }),
    async (req, res) => res.json(await places.placesOverview(req.ctx.workspace)),
  );
  r.post(
    '/reviews/places/search',
    requirePermission('settings.manage'),
    validate({ params: WS, body: z.object({ query: z.string().trim().min(2).max(200) }) }),
    async (req, res) =>
      res.json(await places.searchPlaces(req.ctx.workspace, req.valid.body.query)),
  );
  r.post(
    '/reviews/places',
    requirePermission('settings.manage'),
    validate({
      params: WS,
      body: z.object({
        placeId: z.string().trim().min(3).max(300),
        demo: z.boolean().default(false),
      }),
    }),
    async (req, res) => {
      const integration = await places.connectPlace(req.ctx.workspace, req.valid.body);
      await audit(req, 'reviews.places.connect', { meta: { placeId: req.valid.body.placeId } });
      res.status(201).json({ integration });
    },
  );
  r.post(
    '/reviews/places/sync',
    requirePermission('settings.manage'),
    validate({ params: WS }),
    async (req, res) => res.json({ integration: await places.syncPlacesNow(req.ctx.workspace) }),
  );
  r.delete(
    '/reviews/places',
    requirePermission('settings.manage'),
    validate({ params: WS }),
    async (req, res) => {
      await places.disconnectPlaces(req.ctx.workspace);
      res.status(204).end();
    },
  );
  r.post(
    '/reviews/:reviewId/google-reply',
    requirePermission('inbox.reply'),
    validate({ params: RP, body: z.object({ text: z.string().trim().min(2).max(3000) }) }),
    async (req, res) => {
      const x = await reviewBy(req.ctx.repo, req.valid.params.reviewId);
      await google.replyOnGoogle(req.ctx.workspace, x, req.valid.body.text);
      res.json({ review: svc.serializeReview(await reviewBy(req.ctx.repo, x.public_id)) });
    },
  );

  r.get(
    '/reviews',
    requirePermission('workspace.read'),
    validate({
      params: WS,
      query: z.object({
        source: z.enum(['google', 'facebook', 'trustpilot', 'private', 'other']).optional(),
        rating: z.coerce.number().int().min(1).max(5).optional(),
      }),
    }),
    async (req, res) => {
      const { source, rating } = req.valid.query;
      const q = req.ctx.repo.table('reviews').orderBy('posted_at', 'desc').limit(200);
      if (source) q.where({ source });
      if (rating) q.where({ rating });
      const rows = await q;
      const all = await req.ctx.repo.table('reviews').select('source', 'rating', 'posted_at');
      const pub = all.filter((x) => x.source !== 'private');
      const avg = (xs) =>
        xs.length ? Math.round((xs.reduce((s, x) => s + x.rating, 0) / xs.length) * 10) / 10 : null;
      const since30 = new Date(Date.now() - 30 * 86400_000);
      const reqs = await req.ctx.repo
        .table('review_requests')
        .where('created_at', '>=', new Date(Date.now() - 90 * 86400_000))
        .select('status', 'opened_at', 'clicked_at');
      const sent = reqs.filter((x) => ['sent', 'opened', 'clicked'].includes(x.status));
      res.json({
        reviews: rows.map(svc.serializeReview),
        stats: {
          average: avg(pub),
          count: pub.length,
          last30: pub.filter((x) => new Date(x.posted_at) >= since30).length,
          bySource: Object.fromEntries(
            ['google', 'facebook', 'trustpilot', 'other', 'private'].map((s) => [
              s,
              all.filter((x) => x.source === s).length,
            ]),
          ),
          byRating: [5, 4, 3, 2, 1].map((n) => ({
            rating: n,
            count: pub.filter((x) => x.rating === n).length,
          })),
          privateFeedback: all.length - pub.length,
          requests: {
            sent: sent.length,
            opened: reqs.filter((x) => x.opened_at).length,
            clicked: reqs.filter((x) => x.clicked_at).length,
            scheduled: reqs.filter((x) => x.status === 'scheduled').length,
          },
        },
      });
    },
  );
  r.post(
    '/reviews',
    requirePermission('inbox.reply'),
    validate({
      params: WS,
      body: z.object({
        source: z.enum(['google', 'facebook', 'trustpilot', 'other']),
        author: z.string().trim().max(120).nullish(),
        rating: z.number().int().min(1).max(5),
        body: z.string().trim().max(5000).nullish(),
        url: z.url().max(1000).nullish(),
        postedAt: z.iso.datetime({ offset: true }).nullish(),
      }),
    }),
    async (req, res) => {
      const b = req.valid.body;
      const pid = newPublicId();
      await req.ctx.repo.insert('reviews', {
        public_id: pid,
        source: b.source,
        author: b.author ?? null,
        rating: b.rating,
        body: b.body ?? null,
        url: b.url ?? null,
        posted_at: b.postedAt ? new Date(b.postedAt) : new Date(),
      });
      res.status(201).json({ review: svc.serializeReview(await reviewBy(req.ctx.repo, pid)) });
    },
  );
  r.patch(
    '/reviews/:reviewId',
    requirePermission('inbox.reply'),
    validate({
      params: RP,
      body: z
        .object({ replyDraft: z.string().max(3000).nullable(), replied: z.boolean() })
        .partial(),
    }),
    async (req, res) => {
      const x = await reviewBy(req.ctx.repo, req.valid.params.reviewId);
      const b = req.valid.body;
      await req.ctx.repo
        .table('reviews')
        .where({ id: x.id })
        .update({
          ...(b.replyDraft !== undefined ? { reply_draft: b.replyDraft } : {}),
          ...(b.replied !== undefined ? { replied_at: b.replied ? new Date() : null } : {}),
        });
      res.json({ review: svc.serializeReview(await reviewBy(req.ctx.repo, x.public_id)) });
    },
  );
  r.post(
    '/reviews/:reviewId/draft',
    requirePermission('inbox.reply'),
    validate({ params: RP }),
    async (req, res) => {
      const x = await reviewBy(req.ctx.repo, req.valid.params.reviewId);
      const draft = await svc.draftReply(req.ctx.workspace, x);
      await req.ctx.repo.table('reviews').where({ id: x.id }).update({ reply_draft: draft });
      res.json({ review: svc.serializeReview(await reviewBy(req.ctx.repo, x.public_id)) });
    },
  );
  r.delete(
    '/reviews/:reviewId',
    requirePermission('settings.manage'),
    validate({ params: RP }),
    async (req, res) => {
      const x = await reviewBy(req.ctx.repo, req.valid.params.reviewId);
      await req.ctx.repo.table('reviews').where({ id: x.id }).delete();
      res.json({ ok: true });
    },
  );

  r.get('/review-settings', requirePermission('workspace.read'), async (req, res) => {
    res.json({ settings: svc.reviewSettings(req.ctx.workspace) });
  });
  r.put(
    '/review-settings',
    requirePermission('settings.manage'),
    validate({ params: WS, body: svc.reviewSettingsSchema }),
    async (req, res) => {
      const s = await svc.saveReviewSettings(req.ctx.workspace, req.valid.body);
      if (s.enabled && !svc.publicSites(s).length)
        throw new AppError('VALIDATION_FAILED', 'Please check the highlighted fields', 422, {
          details: {
            fields: { links: 'Add at least one public review link (e.g. your Google review link)' },
          },
        });
      await audit(req, 'reviews.settings.update', {
        targetType: 'workspace',
        targetId: req.ctx.workspace.public_id,
      });
      res.json({ settings: s });
    },
  );

  r.get('/review-requests', requirePermission('workspace.read'), async (req, res) => {
    const rows = await db('review_requests as r')
      .leftJoin('contacts as c', 'c.id', 'r.contact_id')
      .where('r.workspace_id', req.ctx.workspace.id)
      .orderBy('r.id', 'desc')
      .limit(100)
      .select('r.*', 'c.name as contact_name', 'c.public_id as contact_public_id');
    res.json({
      requests: rows.map((x) => ({
        id: x.public_id,
        contact: x.contact_public_id ? { id: x.contact_public_id, name: x.contact_name } : null,
        status: x.status,
        detail: x.status_detail,
        channel: x.channel,
        sendAt: x.send_at,
        sentAt: x.sent_at,
        openedAt: x.opened_at,
        clickedAt: x.clicked_at,
        clickedSite: x.clicked_site,
        source: x.order_id ? 'order' : x.booking_id ? 'booking' : 'manual',
      })),
    });
  });
  // Ask specific customers now (e.g. past clients).
  r.post(
    '/review-requests',
    requirePermission('inbox.reply'),
    validate({
      params: WS,
      body: z
        .object({
          contactIds: z.array(ULID).max(200).default([]),
          // Customers who aren't in Contacts yet (D-193): typed in the dialog, saved as contacts first.
          people: z
            .array(
              z
                .object({
                  name: z.string().trim().max(200).optional(),
                  phone: z.string().trim().max(40).optional(),
                  email: z.email().max(254).optional(),
                })
                .refine((p) => p.phone || p.email, { message: 'Add a phone number or an email' }),
            )
            .max(50)
            .default([]),
        })
        .refine((b) => b.contactIds.length + b.people.length > 0, {
          message: 'Choose at least one customer',
        }),
    }),
    async (req, res) => {
      const ws = req.ctx.workspace;
      if (!svc.publicSites(svc.reviewSettings(ws)).length)
        throw new AppError(
          'NO_REVIEW_LINKS',
          'Add your public review link (e.g. Google) in review settings first.',
          422,
        );
      const ids = await req.ctx.repo
        .table('contacts')
        .whereIn('public_id', req.valid.body.contactIds)
        .whereNull('deleted_at')
        .pluck('id');
      for (const p of req.valid.body.people) {
        const phone = p.phone ? normalizePhone(p.phone, ws.country) : null;
        if (p.phone && !phone)
          throw new AppError('VALIDATION_FAILED', `Check the phone number ${p.phone}`, 422);
        const email = p.email?.toLowerCase() ?? null;
        const existing = await contacts.findDuplicate(req.ctx.repo, { email, phone });
        const c =
          existing ??
          (await contacts.createContact(
            req.ctx,
            { name: p.name || null, phone: p.phone, email },
            { source: 'manual' },
          ));
        if (!ids.includes(c.id)) ids.push(c.id);
      }
      let n = 0;
      for (const id of ids) {
        const r = await svc.scheduleRequest(ws, { contactId: id, force: true });
        if (r) {
          await svc.sendRequest(r);
          n++;
        }
      }
      res.status(201).json({ requested: n });
    },
  );
}
