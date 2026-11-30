/** Public link-in-bio page /l/:slug (+ tracked links, QR code). */
import QRCode from 'qrcode';
import { db } from '../../db/knex.js';
import { brand } from '../commerce/public.js';
import { availableActions, bioUrl, serializeBio } from './bio.js';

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
