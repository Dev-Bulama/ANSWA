/**
 * Public review page /review/:token: every customer sees the same public review
 * links; an optional private feedback form never changes them (no gating).
 */
import express from 'express';
import { db } from '../../db/knex.js';
import { rateLimit } from '../../middleware/rateLimit.js';
import { brand } from '../commerce/public.js';
import { privateFeedback, publicSites, reviewSettings } from './service.js';

const form = express.urlencoded({ extended: false, limit: '8kb' });

async function load(token) {
  if (!/^[A-Za-z0-9_-]{16}$/.test(String(token))) return null;
  const r = await db('review_requests').where({ token }).first();
  if (!r) return null;
  const ws = await db('workspaces').where({ id: r.workspace_id }).first();
  return { r, ws, s: reviewSettings(ws) };
}

async function render(res, { r, ws, s }, extra = {}) {
  res.render('pages/review', {
    ...(await brand(ws)),
    title: `Review ${ws.name}`,
    token: r.token,
    sites: publicSites(s),
    privateFeedback: s.privateFeedback,
    sent: false,
    error: null,
    ...extra,
  });
}

export function registerReviewPages(router) {
  router.get('/review/:token', async (req, res, next) => {
    const d = await load(req.params.token);
    if (!d) return next();
    if (!d.r.opened_at)
      await db('review_requests')
        .where({ id: d.r.id })
        .update({ opened_at: new Date(), status: d.r.status === 'sent' ? 'opened' : d.r.status });
    await render(res, d);
  });
  router.get('/review/:token/go/:site', async (req, res, next) => {
    const d = await load(req.params.token);
    const site = publicSites(d?.s ?? { links: {} }).find((x) => x.site === req.params.site);
    if (!d || !site) return next();
    await db('review_requests')
      .where({ id: d.r.id })
      .update({
        clicked_at: d.r.clicked_at ?? new Date(),
        clicked_site: site.site,
        status: 'clicked',
      });
    res.redirect(302, site.url);
  });
  router.post(
    '/review/:token',
    rateLimit({
      name: 'review-feedback',
      limit: 5,
      windowSec: 600,
      key: (req) => `${req.ip}:${req.params.token}`,
    }),
    form,
    async (req, res, next) => {
      const d = await load(req.params.token);
      if (!d || !d.s.privateFeedback) return next();
      if (await db('reviews').where({ request_id: d.r.id, source: 'private' }).first('id'))
        return render(res, d, { sent: true });
      const rating = Number(req.body?.rating);
      if (!(rating >= 1 && rating <= 5))
        return render(res.status(422), d, { error: 'Please choose a star rating' });
      await privateFeedback(d.r, {
        rating,
        comment: String(req.body?.comment ?? '')
          .trim()
          .slice(0, 2000),
      });
      // Same page, same public links, whatever the rating.
      await render(res, d, { sent: true });
    },
  );
}
