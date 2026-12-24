/**
 * Public pages around the widget: hosted chat page (/c/:slug) + QR code, the
 * demo/preview site (/demo-site) and the "Try it on your website" flow (/try).
 */
import express from 'express';
import QRCode from 'qrcode';
import { db } from '../../db/knex.js';
import { env } from '../../config/env.js';
import { AppError } from '../../lib/errors.js';
import { rateLimit } from '../../middleware/rateLimit.js';
import { getSetting } from '../platform/settings.service.js';
import { widgetConfig } from '../widget/config.js';
import { createTrial, trialStatus } from '../onboarding/trial.js';

const parse = (v) => (typeof v === 'string' ? JSON.parse(v) : (v ?? {}));
const ULID = /^[0-9A-HJKMNP-TV-Z]{26}$/;

async function botBySlug(slug) {
  if (!/^[a-z0-9-]{3,80}$/.test(slug)) return null;
  const bot = await db('bots').where({ slug }).whereNull('deleted_at').first();
  if (!bot) return null;
  const ws = await db('workspaces').where({ id: bot.workspace_id }).whereNull('deleted_at').first();
  if (!ws || ws.status === 'suspended' || parse(ws.settings).system) return null;
  return { bot, ws };
}

const CARDS = {
  restaurant: [
    ['Fresh every day', 'Home-style meals cooked to order.'],
    ['Fast delivery', 'Hot food at your door across the city.'],
    ['Party trays', 'Small chops and jollof for events of any size.'],
  ],
  retail: [
    ['Everyday low prices', 'Groceries and household essentials.'],
    ['Same-day delivery', 'Order before 2pm, get it today.'],
    ['Loyalty rewards', 'Earn points on every purchase.'],
  ],
  clinic: [
    ['Gentle care', 'Check-ups and cleanings for the whole family.'],
    ['Easy booking', 'Appointments that fit your schedule.'],
    ['Insurance friendly', 'We work with most major plans.'],
  ],
  home_services: [
    ['24/7 emergency', 'Same-day repairs when you need them most.'],
    ['Upfront pricing', 'Know the price before we start.'],
    ['Licensed techs', 'Certified, background-checked pros.'],
  ],
  default: [
    ['Friendly service', 'Real people who care about getting it right.'],
    ['Quick answers', 'Ask our assistant anything, any time.'],
    ['Easy to reach', 'Chat, WhatsApp or call, whichever suits you.'],
  ],
};

function siteFromWorkspace(ws, bot) {
  const settings = parse(ws.settings);
  const w = widgetConfig(bot);
  return {
    name: ws.name,
    color: w.color,
    logoUrl: settings.profile?.logoUrl || null,
    kicker: settings.city ?? '',
    headline: `Welcome to ${ws.name}`,
    description:
      settings.profile?.description ||
      'Questions about prices, opening hours or orders? Our assistant answers instantly, day and night.',
    cta: settings.profile?.phone || 'Open today',
    topics: ['Home', 'About', 'Services', 'Contact'],
    cards: (Object.hasOwn(CARDS, ws.industry ?? '') ? CARDS[ws.industry] : CARDS.default).map(
      ([title, body]) => ({ title, body }),
    ),
    city: settings.city ?? '',
  };
}

/** Let the dashboard (same origin) frame this page for the live preview. */
function allowSameOriginFrame(res) {
  const csp = res.get('Content-Security-Policy');
  if (csp)
    res.set(
      'Content-Security-Policy',
      csp.replace("frame-ancestors 'none'", "frame-ancestors 'self'"),
    );
}

export function registerWidgetPages(router, base) {
  router.get('/c/:slug', async (req, res, next) => {
    const found = await botBySlug(req.params.slug);
    if (!found) return next();
    const { bot, ws } = found;
    const branding = await getSetting('branding');
    res.render('pages/chat', {
      title: `Chat with ${ws.name}`,
      description: `Ask ${ws.name} anything: prices, opening hours, orders and bookings. Instant replies, day and night.`,
      canonical: `${env.APP_URL}/c/${bot.slug}`,
      branding,
      business: ws.name,
      color: widgetConfig(bot).color,
      botKey: bot.public_id,
    });
  });

  router.get('/c/:slug/qr.:ext', async (req, res, next) => {
    if (!['svg', 'png'].includes(req.params.ext)) return next();
    const found = await botBySlug(req.params.slug);
    if (!found) return next();
    const url = `${env.APP_URL}/c/${found.bot.slug}`;
    const color = { dark: '#111827', light: '#ffffff' };
    res.set('Cache-Control', 'public, max-age=3600');
    if (req.query.download)
      res.set(
        'Content-Disposition',
        `attachment; filename="${found.bot.slug}-qr.${req.params.ext}"`,
      );
    if (req.params.ext === 'svg') {
      res
        .type('image/svg+xml')
        .send(
          await QRCode.toString(url, { type: 'svg', margin: 2, color, errorCorrectionLevel: 'M' }),
        );
    } else {
      res
        .type('image/png')
        .send(
          await QRCode.toBuffer(url, { width: 1024, margin: 2, color, errorCorrectionLevel: 'M' }),
        );
    }
  });

  // Mock business website with the widget: dashboard preview, onboarding and the homepage trial.
  router.get('/demo-site', async (req, res) => {
    const marketing = await getSetting('marketing');
    const trialId = ULID.test(String(req.query.trial ?? '')) ? String(req.query.trial) : null;
    let site;
    let botKey;
    let mode = req.query.preview ? 'preview' : 'demo';
    let banner = req.query.preview
      ? null
      : 'This is a preview site. The chat assistant in the corner is real.';
    if (trialId) {
      const t = await trialStatus(trialId);
      if (t.status !== 'ready')
        throw new AppError('NOT_FOUND', 'This preview isn’t ready yet', 404);
      botKey = t.botKey;
      mode = 'trial';
      banner = `Preview of ${t.host} with its new AI assistant · expires in 24 hours`;
      site = {
        name: t.name || t.host,
        color: t.color || '#0f766e',
        logoUrl: t.logoUrl,
        kicker: t.host,
        headline: t.name || t.host,
        description: t.description || '',
        cta: 'Contact us',
        topics: t.topics.length ? t.topics.slice(0, 5) : ['Home', 'About', 'Contact'],
        cards: CARDS.default.map(([title, body]) => ({ title, body })),
        city: '',
      };
    } else {
      const key = ULID.test(String(req.query.bot ?? ''))
        ? String(req.query.bot)
        : marketing.demoBotId;
      const bot = key
        ? await db('bots').where({ public_id: key }).whereNull('deleted_at').first()
        : null;
      const ws = bot
        ? await db('workspaces').where({ id: bot.workspace_id }).whereNull('deleted_at').first()
        : null;
      if (!bot || !ws || parse(ws.settings).system)
        throw new AppError('NOT_FOUND', 'Preview not found', 404);
      botKey = bot.public_id;
      site = siteFromWorkspace(ws, bot);
    }
    if (mode === 'preview') allowSameOriginFrame(res);
    else if (trialId) allowSameOriginFrame(res);
    res.set('X-Robots-Tag', 'noindex');
    res.render('pages/demo-site', { site, botKey, mode, banner, year: new Date().getFullYear() });
  });

  router.post(
    '/try',
    express.urlencoded({ extended: false, limit: '4kb' }),
    rateLimit({
      name: 'trial',
      limit: 3,
      windowSec: 86_400,
      persist: true,
      message: 'You’ve started a few previews today. Create a free account to keep going!',
    }),
    async (req, res) => {
      try {
        const id = await createTrial({ url: String(req.body?.url ?? ''), ip: req.ip });
        res.redirect(303, `/try/${id}`);
      } catch (err) {
        if (!(err instanceof AppError)) throw err;
        res.redirect(303, `/?try_error=${encodeURIComponent(err.message)}#try`);
      }
    },
  );

  router.get('/try/:id', async (req, res, next) => {
    if (!ULID.test(req.params.id)) return next();
    const t = await db('trial_sessions').where({ public_id: req.params.id }).first('host');
    if (!t) return next();
    res.set('X-Robots-Tag', 'noindex');
    res.render('pages/try', {
      ...(await base(req, { title: `Your assistant for ${t.host}` })),
      trialId: req.params.id,
      host: t.host,
    });
  });

  router.get('/try/:id/status', async (req, res) => {
    if (!ULID.test(req.params.id)) throw new AppError('NOT_FOUND', 'Not found', 404);
    res.set('Cache-Control', 'no-store');
    res.json(await trialStatus(req.params.id));
  });
}
