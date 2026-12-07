/** Growth Agent public links: /g/:token/:step (tracked click) and /g/:token/unsubscribe. */
import express from 'express';
import { db } from '../../db/knex.js';
import { rateLimit } from '../../middleware/rateLimit.js';
import { brand } from '../commerce/public.js';
import { prospectByToken, recordClick, unsubscribeProspect } from './service.js';

const form = express.urlencoded({ extended: false, limit: '8kb' });

async function page(res, p, done) {
  const ws = await db('workspaces').where({ id: p.workspace_id }).first();
  res.render('pages/unsubscribe', {
    ...(await brand(ws)),
    title: `${done ? 'Unsubscribed' : 'Unsubscribe'} · ${ws.name}`,
    business: ws.name,
    token: p.token,
    action: `/g/${p.token}/unsubscribe`,
    done,
  });
}

export function registerGrowthPages(router) {
  router.get('/g/:token/unsubscribe', async (req, res, next) => {
    const p = await prospectByToken(req.params.token);
    if (!p) return next();
    await page(res, p, p.status === 'unsubscribed');
  });
  // Form button and RFC 8058 one-click unsubscribe both POST here.
  router.post('/g/:token/unsubscribe', form, async (req, res, next) => {
    const p = await prospectByToken(req.params.token);
    if (!p) return next();
    await unsubscribeProspect(p);
    await page(res, p, true);
  });
  router.get(
    '/g/:token/:step',
    rateLimit({ name: 'growth-click', limit: 60, windowSec: 60, key: (req) => req.ip }),
    async (req, res, next) => {
      if (!/^[1-9]$/.test(req.params.step)) return next();
      const p = await prospectByToken(req.params.token);
      if (!p) return next();
      // Link scanners in mail gateways fetch links too: HEAD requests never count.
      if (req.method === 'HEAD') return res.redirect(302, '/');
      const url = await recordClick(p, req.params.step);
      res.redirect(302, /^https?:\/\//.test(url) ? url : '/');
    },
  );
}
