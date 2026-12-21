/**
 * Growth Agent public links: /g/:token/:step (tracked click: 1-9 first emails, n<k> follow-ups, r an
 * answer to their reply) and /g/:token/unsubscribe. Artist song pages (D-172): /m/:token (+ /audio,
 * /cover, /download, POST /play).
 */
import express from 'express';
import { db } from '../../db/knex.js';
import { rateLimit } from '../../middleware/rateLimit.js';
import { brand } from '../commerce/public.js';
import { env } from '../../config/env.js';
import { getSetting } from '../platform/settings.service.js';
import { prospectByToken, recordClick, unsubscribeProspect } from './service.js';
import { countDownload, countPlay, fileOf, trackByToken } from './music.js';

const json = (v) => (typeof v === 'string' ? JSON.parse(v) : (v ?? null));

/** Send audio with Range support, so players can seek and phones can stream. */
function sendAudio(req, res, file, { download = null } = {}) {
  const size = file.data.length;
  res.set('Content-Type', file.mime);
  res.set('Accept-Ranges', 'bytes');
  res.set('Cache-Control', 'public, max-age=3600');
  if (download) res.attachment(download);
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '');
  if (m && !download) {
    const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
    const end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
    if (start >= size || start > end) {
      res.status(416).set('Content-Range', `bytes */${size}`).end();
      return;
    }
    res.status(206).set('Content-Range', `bytes ${start}-${end}/${size}`);
    res.end(file.data.subarray(start, end + 1));
    return;
  }
  res.end(file.data);
}

const safeName = (t) =>
  String(t ?? 'song')
    .replace(/[^\w .-]+/g, '')
    .trim()
    .slice(0, 80) || 'song';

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
  router.get('/m/:token', async (req, res, next) => {
    const t = await trackByToken(req.params.token);
    if (!t || !t.preview_file_id) return next();
    const ws = await db('workspaces').where({ id: t.workspace_id }).first();
    const agent = await db('growth_agents').where({ workspace_id: ws.id }).first('settings');
    const b = await brand(ws);
    const base = `/m/${t.share_token}`;
    res.render('pages/music', {
      ...b,
      title: `${t.title}${t.artist ? ` · ${t.artist}` : ''}`,
      noindex: true,
      track: t,
      artist: t.artist || ws.name,
      audioUrl: `${base}/audio`,
      coverUrl: t.cover_file_id ? `${base}/cover` : null,
      downloadUrl: t.downloads === 'none' ? null : `${base}/download`,
      downloadLabel:
        t.downloads === 'full' && t.song_file_id ? 'Download the song' : 'Download the preview',
      bookUrl: json(agent?.settings)?.link || b.chatUrl,
      playUrl: `${base}/play`,
    });
  });
  router.get('/m/:token/audio', async (req, res, next) => {
    const t = await trackByToken(req.params.token);
    const f = t && (await fileOf(t.preview_file_id));
    if (!f) return next();
    sendAudio(req, res, f);
  });
  router.get('/m/:token/cover', async (req, res, next) => {
    const t = await trackByToken(req.params.token);
    const f = t && (await fileOf(t.cover_file_id));
    if (!f) return next();
    res.set('Content-Type', f.mime).set('Cache-Control', 'public, max-age=86400').end(f.data);
  });
  router.get(
    '/m/:token/download',
    rateLimit({ name: 'music-dl', limit: 20, windowSec: 600, key: (req) => req.ip }),
    async (req, res, next) => {
      const t = await trackByToken(req.params.token);
      if (!t || t.downloads === 'none') return next();
      const full = t.downloads === 'full' && t.song_file_id;
      const f = await fileOf(full ? t.song_file_id : t.preview_file_id);
      if (!f) return next();
      if (req.method !== 'HEAD') await countDownload(t);
      const ext = f.filename?.split('.').pop() || 'mp3';
      sendAudio(req, res, f, {
        download: `${safeName(`${t.artist ? `${t.artist} - ` : ''}${t.title}`)}${full ? '' : ' (preview)'}.${ext}`,
      });
    },
  );
  router.post(
    '/m/:token/play',
    rateLimit({ name: 'music-play', limit: 30, windowSec: 600, key: (req) => req.ip }),
    async (req, res) => {
      const t = await trackByToken(req.params.token);
      if (t) await countPlay(t);
      res.status(204).end();
    },
  );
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
      if (!/^([1-9]|n\d{1,2}|r)$/.test(req.params.step)) return next();
      const p = await prospectByToken(req.params.token);
      if (!p) return next();
      // Link scanners in mail gateways fetch links too: HEAD requests never count.
      if (req.method === 'HEAD') return res.redirect(302, '/');
      const url = await recordClick(p, req.params.step, {
        userAgent: req.get('user-agent') ?? null,
      });
      // The platform's own agent: remember who clicked, so a sign-up counts for them (D-108).
      const cfg = await getSetting('growth');
      const house = cfg.houseWorkspaceId
        ? await db('workspaces').where({ public_id: cfg.houseWorkspaceId }).first('id')
        : null;
      if (house && house.id === p.workspace_id)
        res.cookie('gref', p.token, {
          maxAge: 30 * 86_400_000,
          httpOnly: true,
          sameSite: 'lax',
          secure: env.APP_URL.startsWith('https'),
        });
      res.redirect(302, /^https?:\/\//.test(url) ? url : '/');
    },
  );
}
