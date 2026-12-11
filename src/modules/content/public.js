/** Public link-in-bio page /l/:slug (+ tracked links, QR code). */
import QRCode from 'qrcode';
import { db } from '../../db/knex.js';
import { brand } from '../commerce/public.js';
import { availableActions, bioUrl, serializeBio } from './bio.js';
import { env } from '../../config/env.js';
import { readStored } from '../../adapters/storage/index.js';

const LABELS = {
  chat: 'Chat with us',
  whatsapp: 'WhatsApp us',
  booking: 'Book an appointment',
  shop: 'Shop now',
  call: 'Call us',
};

async function load(slug) {
  if (!/^[a-z0-9-]{3,42}$/.test(String(slug))) return null;
  const p = await db('bio_pages').where({ slug, published: true }).first();
  if (!p) return null;
  const ws = await db('workspaces').where({ id: p.workspace_id }).whereNull('deleted_at').first();
  if (!ws || ws.status === 'suspended') return null;
  return { p, ws };
}

export function registerBioPages(router) {
  router.get('/l/:slug', async (req, res, next) => {
    const d = await load(req.params.slug);
    if (!d) return next();
    await db('bio_pages').where({ id: d.p.id }).increment('views', 1);
    const page = serializeBio(d.p);
    const avail = await availableActions(d.ws);
    const actions = Object.entries(page.actions)
      .filter(([k, on]) => on && avail[k])
      .map(([k]) => ({ key: k, label: LABELS[k], href: `/l/${page.slug}/go/${k}` }));
    res.render('pages/bio', {
      ...(await brand(d.ws)),
      color: page.theme.color,
      title: page.title,
      page,
      actions,
      links: page.links.map((l) => ({ ...l, href: `/l/${page.slug}/go/${l.id}` })),
    });
  });
  router.get('/l/:slug/go/:id', async (req, res, next) => {
    const d = await load(req.params.slug);
    if (!d) return next();
    const page = serializeBio(d.p);
    const avail = await availableActions(d.ws);
    const target =
      avail[req.params.id] && page.actions[req.params.id]
        ? avail[req.params.id]
        : page.links.find((l) => l.id === req.params.id)?.url;
    if (!target) return next();
    await db('bio_pages')
      .where({ id: d.p.id })
      .update({
        clicks: JSON.stringify({
          ...page.clicks,
          [req.params.id]: (page.clicks[req.params.id] ?? 0) + 1,
        }),
      });
    res.redirect(302, target);
  });
  router.get('/l/:slug/qr.:ext', async (req, res, next) => {
    if (!['svg', 'png'].includes(req.params.ext)) return next();
    const d = await load(req.params.slug);
    if (!d) return next();
    const url = bioUrl(d.p.slug);
    if (req.params.ext === 'svg')
      return res
        .type('image/svg+xml')
        .send(await QRCode.toString(url, { type: 'svg', margin: 2, errorCorrectionLevel: 'M' }));
    res
      .type('image/png')
      .set('content-disposition', `inline; filename="${d.p.slug}-qr.png"`)
      .send(await QRCode.toBuffer(url, { width: 1024, margin: 2, errorCorrectionLevel: 'M' }));
  });
}

/** Shared generated image (D-120): /i/:token page with social previews, /i/:token/image.png. */
async function loadShared(token) {
  if (!/^[A-Za-z0-9_-]{8,40}$/.test(String(token))) return null;
  const it = await db('content_items').where({ share_token: token, kind: 'image' }).first();
  if (!it?.file_id) return null;
  const ws = await db('workspaces').where({ id: it.workspace_id }).whereNull('deleted_at').first();
  if (!ws || ws.status === 'suspended') return null;
  return { it, ws };
}

export function registerImageSharePages(router) {
  router.get('/i/:token/image.png', async (req, res, next) => {
    const d = await loadShared(req.params.token);
    if (!d) return next();
    const f = await db('files').where({ id: d.it.file_id }).first();
    const data = f && (await readStored(f.storage_key, f.driver));
    if (!data) return next();
    res.set('Content-Type', f.mime || 'image/png');
    res.set('Cache-Control', 'public, max-age=86400');
    res.set('X-Content-Type-Options', 'nosniff');
    res.send(data);
  });
  router.get('/i/:token', async (req, res, next) => {
    const d = await loadShared(req.params.token);
    if (!d) return next();
    await db('content_items').where({ id: d.it.id }).increment('share_views', 1);
    const base = env.APP_URL.replace(/\/$/, '');
    const pageUrl = `${base}/i/${req.params.token}`;
    const imageUrl = `${pageUrl}/image.png`;
    const b = await brand(d.ws);
    const headline = (typeof d.it.overlay === 'string' ? JSON.parse(d.it.overlay) : d.it.overlay)
      ?.headline;
    const title = headline || `${d.ws.name}`;
    const text = `${title}${b.chatUrl ? ` · Chat with us: ${base}${b.chatUrl}` : ''}`;
    const enc = encodeURIComponent;
    res.render('pages/share-image', {
      ...b,
      title,
      noindex: true,
      pageUrl,
      imageUrl,
      shareText: text,
      links: [
        {
          key: 'whatsapp',
          label: 'WhatsApp',
          href: `https://wa.me/?text=${enc(`${text} ${pageUrl}`)}`,
        },
        {
          key: 'facebook',
          label: 'Facebook',
          href: `https://www.facebook.com/sharer/sharer.php?u=${enc(pageUrl)}`,
        },
        {
          key: 'x',
          label: 'X (Twitter)',
          href: `https://twitter.com/intent/tweet?url=${enc(pageUrl)}&text=${enc(title)}`,
        },
        {
          key: 'linkedin',
          label: 'LinkedIn',
          href: `https://www.linkedin.com/sharing/share-offsite/?url=${enc(pageUrl)}`,
        },
        {
          key: 'telegram',
          label: 'Telegram',
          href: `https://t.me/share/url?url=${enc(pageUrl)}&text=${enc(title)}`,
        },
        {
          key: 'pinterest',
          label: 'Pinterest',
          href: `https://pinterest.com/pin/create/button/?url=${enc(pageUrl)}&media=${enc(imageUrl)}&description=${enc(title)}`,
        },
      ],
    });
  });
}
