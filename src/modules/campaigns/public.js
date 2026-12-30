/**
 * Public campaign links: click tracking `/r/:token/:idx` (redirects to the
 * original URL) and email unsubscribe `/u/:token` (one-click POST too).
 */
import express from 'express';
import { db } from '../../db/knex.js';
import { emit } from '../../lib/events.js';
import { rateLimit } from '../../middleware/rateLimit.js';
import { brand } from '../commerce/public.js';

const form = express.urlencoded({ extended: false, limit: '4kb' });
const valid = (t) => /^[A-Za-z0-9_-]{16}$/.test(String(t));

async function recipientBy(token) {
  if (!valid(token)) return null;
  return db('campaign_recipients').where({ token }).first();
}

async function unsubscribe(r) {
  if (!r.unsubscribed_at) {
    await db('campaign_recipients').where({ id: r.id }).update({ unsubscribed_at: new Date() });
    const c = await db('campaigns')
      .where({ id: r.campaign_id })
      .first('channel_type', 'workspace_id');
    await db('consents').insert({
      workspace_id: r.workspace_id,
      contact_id: r.contact_id,
      channel: c.channel_type,
      purpose: 'marketing',
      status: 'revoked',
      source: 'unsubscribe link',
    });
    emit('consent.revoked', {
      workspaceId: r.workspace_id,
      contactId: r.contact_id,
      channel: c.channel_type,
      purpose: 'marketing',
    });
  }
}

// 43-byte transparent GIF for open tracking.
const PIXEL = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');

export function registerCampaignPages(router) {
  // Open tracking (D-215). Registered before /r/:token/:idx so "o.gif" isn't read as a link.
  router.get(
    '/r/:token/o.gif',
    rateLimit({ name: 'campaign-open', limit: 120, windowSec: 60, key: (req) => req.ip }),
    async (req, res) => {
      if (valid(req.params.token)) {
        const { markOpened } = await import('./email.js');
        await markOpened(req.params.token).catch(() => {});
      }
      res.set({
        'Content-Type': 'image/gif',
        'Cache-Control': 'no-store, max-age=0',
        'Content-Length': PIXEL.length,
      });
      res.end(PIXEL);
    },
  );
  router.get(
    '/r/:token/:idx',
    rateLimit({ name: 'campaign-click', limit: 60, windowSec: 60, key: (req) => req.ip }),
    async (req, res, next) => {
      const r = await recipientBy(req.params.token);
      if (!r) return next();
      const link = await db('campaign_links')
        .where({ campaign_id: r.campaign_id, idx: Number(req.params.idx) || 0 })
        .first('url');
      if (!link || !/^https?:\/\//.test(link.url)) return next();
      await db('campaign_recipients')
        .where({ id: r.id })
        .update({ clicks: db.raw('clicks + 1'), clicked_at: r.clicked_at ?? new Date() });
      res.redirect(302, link.url);
    },
  );
  router.get('/u/:token', async (req, res, next) => {
    const r = await recipientBy(req.params.token);
    if (!r) return next();
    const ws = await db('workspaces').where({ id: r.workspace_id }).first();
    res.render('pages/unsubscribe', {
      ...(await brand(ws)),
      title: `Unsubscribe · ${ws.name}`,
      business: ws.name,
      token: req.params.token,
      done: Boolean(r.unsubscribed_at),
    });
  });
  // Form button and RFC 8058 one-click unsubscribe both POST here.
  router.post('/u/:token', form, async (req, res, next) => {
    const r = await recipientBy(req.params.token);
    if (!r) return next();
    await unsubscribe(r);
    const ws = await db('workspaces').where({ id: r.workspace_id }).first();
    res.render('pages/unsubscribe', {
      ...(await brand(ws)),
      title: `Unsubscribed · ${ws.name}`,
      business: ws.name,
      token: req.params.token,
      done: true,
    });
  });
}
