import { voiceIntroFor } from './voice-intro.js';
import { Router } from 'express';
import express from 'express';
import { db } from '../../db/knex.js';
import { brandName, getSetting } from '../platform/settings.service.js';
import { agentNotice } from '../../db/seeds/legal-ai.js';
import { env } from '../../config/env.js';
import { FEATURES, INDUSTRIES, INTEGRATIONS, LEGAL_SLUGS } from './content.js';
import { contactSchema, saveContactMessage } from '../platform/public.routes.js';
import { rateLimit } from '../../middleware/rateLimit.js';
import { registerWidgetPages } from './widget-pages.js';
import { registerStorePages } from '../commerce/public.js';
import { registerLeadFormPages } from '../receptionist/form.public.js';
import { registerChatFormPages } from '../forms/public.js';
import { registerCampaignPages } from '../campaigns/public.js';
import { registerReviewPages } from '../reviews/public.js';
import { registerStatusPages } from '../toolkit/public.js';
import { registerDnsSharePages } from '../email/share.public.js';
import { registerBioPages, registerImageSharePages } from '../content/public.js';
import { registerSocialMedia } from '../social/public.js';
import { registerCardImages } from '../commerce/card-image.js';
import { registerBillingPages } from '../billing/public.js';
import { registerGrowthPages } from '../growth/public.js';
import { registerTransferPages } from '../payments/public.js';
import { registerDocumentPages } from '../invoicing/public.js';
import { registerSitePages } from '../sites/public.js';
import { captureReferral } from '../referrals/service.js';
import { registerHelpPages } from '../help/public.js';
import { ARTICLES } from '../help/articles.js';
import { registerOrdersBoxPage } from '../commerce/orders-box.public.js';

export const marketingRouter = Router();
// ?ref=CODE on any page remembers who referred the visitor (D-074).
marketingRouter.use(captureReferral());

const json = (v) => (typeof v === 'string' ? JSON.parse(v) : v);

/** NGN for Nigerian visitors, USD otherwise. Manual switch via ?currency= (remembered in a cookie). */
export function detectCurrency(req) {
  const q = String(req.query.currency ?? '').toUpperCase();
  if (q === 'NGN' || q === 'USD') return { currency: q, remember: true };
  const c = req.cookies?.currency;
  if (c === 'NGN' || c === 'USD') return { currency: c };
  const country = String(req.get('cf-ipcountry') ?? req.get('x-country-code') ?? '').toUpperCase();
  if (country) return { currency: country === 'NG' ? 'NGN' : 'USD' };
  return { currency: /-NG\b/i.test(req.get('accept-language') ?? '') ? 'NGN' : 'USD' };
}

export function formatMoney(minor, currency) {
  const amount = minor / 100;
  return new Intl.NumberFormat(currency === 'NGN' ? 'en-NG' : 'en-US', {
    style: 'currency',
    currency,
    maximumFractionDigits: 0,
  }).format(amount);
}

async function base(req, { title, description, path }) {
  const [branding, marketing, marketers] = await Promise.all([
    getSetting('branding'),
    getSetting('marketing'),
    getSetting('marketers'),
  ]);
  const brand = branding.name || new URL(env.APP_URL).hostname;
  return {
    brand,
    branding,
    marketing,
    title: title ? `${title} · ${brand}` : `${brand}: ${marketing.heroTitle}`,
    description: description ?? marketing.heroSubtitle,
    canonical: `${env.APP_URL}${path ?? req.path}`,
    appUrl: env.APP_URL,
    path: req.path,
    features: await liveFeatures(),
    industries: INDUSTRIES,
    year: new Date().getFullYear(),
    // Footer link to the marketers programme (D-213), hidden while it's closed.
    marketersOpen: marketers?.enabled !== false,
  };
}

/** Features on sale right now: Domains & Hosting only once the admin opens sales (D-116). */
async function liveFeatures() {
  const selling = Boolean((await getSetting('domains'))?.selling);
  return FEATURES.filter((f) => f.slug !== 'domains-hosting' || selling);
}

async function publicPlans() {
  const rows = await db('plans').where({ is_public: true }).orderBy('sort');
  return rows.map((p) => ({
    ...p,
    prices: json(p.prices),
    limits: json(p.limits),
    highlights: json(p.highlights) ?? [],
  }));
}

marketingRouter.get('/', async (req, res) => {
  const plans = await publicPlans();
  const { currency } = detectCurrency(req);
  const marketing = await getSetting('marketing');
  const demoBot = marketing.demoBotId
    ? await db('bots')
        .where({ public_id: marketing.demoBotId })
        .whereNull('deleted_at')
        .first('public_id')
    : null;
  const common = await base(req, { path: '/' });
  res.render('pages/home', {
    ...common,
    voiceIntro: voiceIntroFor(common.brand, common.marketing),
    plans,
    currency,
    formatMoney,
    demoBotKey: demoBot?.public_id ?? null,
    tryError: typeof req.query.try_error === 'string' ? req.query.try_error.slice(0, 200) : null,
  });
});

marketingRouter.get('/features', async (req, res) => {
  res.render(
    'pages/features',
    await base(req, {
      title: 'Features',
      description:
        'Everything your business needs to answer, capture, book and sell, on every channel.',
    }),
  );
});

marketingRouter.get('/features/:slug', async (req, res, next) => {
  const feature = (await liveFeatures()).find((f) => f.slug === req.params.slug);
  if (!feature) return next();
  res.render('pages/feature', {
    ...(await base(req, { title: feature.title, description: feature.short })),
    feature,
  });
});

marketingRouter.get('/solutions', async (req, res) => {
  res.render(
    'pages/solutions',
    await base(req, {
      title: 'Solutions by industry',
      description: 'See how businesses like yours use an AI front desk.',
    }),
  );
});

marketingRouter.get('/solutions/:slug', async (req, res, next) => {
  const industry = INDUSTRIES.find((i) => i.slug === req.params.slug);
  if (!industry) return next();
  res.render('pages/solution', {
    ...(await base(req, { title: `For ${industry.title}`, description: industry.pitch })),
    industry,
  });
});

marketingRouter.get('/pricing', async (req, res) => {
  const { currency, remember } = detectCurrency(req);
  if (remember)
    res.cookie('currency', currency, { maxAge: 365 * 86400_000, sameSite: 'lax', httpOnly: true });
  const plans = await publicPlans();
  res.render('pages/pricing', {
    ...(await base(req, {
      title: 'Pricing',
      description: 'Simple plans in Naira and US Dollars. Start free.',
    })),
    plans,
    currency,
    formatMoney,
    interval: req.query.interval === 'yearly' ? 'yearly' : 'monthly',
  });
});

marketingRouter.get('/integrations', async (req, res) => {
  res.render('pages/integrations', {
    ...(await base(req, {
      title: 'Integrations',
      description: 'Works with the tools you already use.',
    })),
    integrations: INTEGRATIONS,
  });
});

marketingRouter.get('/contact', async (req, res) => {
  res.render('pages/contact', {
    ...(await base(req, { title: 'Contact us' })),
    sent: req.query.sent === '1',
    errors: {},
    values: {},
  });
});

marketingRouter.post(
  '/contact',
  express.urlencoded({ extended: false, limit: '20kb' }),
  rateLimit({ name: 'contact', limit: 5, windowSec: 3600, persist: true }),
  async (req, res) => {
    const parsed = contactSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      const errors = Object.fromEntries(
        parsed.error.issues.map((i) => [i.path.join('.'), i.message]),
      );
      return res.status(422).render('pages/contact', {
        ...(await base(req, { title: 'Contact us' })),
        sent: false,
        errors,
        values: req.body ?? {},
      });
    }
    await saveContactMessage(parsed.data, req.ip);
    res.redirect(303, '/contact?sent=1');
  },
);

registerWidgetPages(marketingRouter, base);
registerStorePages(marketingRouter);
registerLeadFormPages(marketingRouter);
registerChatFormPages(marketingRouter);
registerCampaignPages(marketingRouter);
registerReviewPages(marketingRouter);
registerStatusPages(marketingRouter);
registerDnsSharePages(marketingRouter);
registerBioPages(marketingRouter);
registerImageSharePages(marketingRouter);
registerSocialMedia(marketingRouter);
registerCardImages(marketingRouter);
registerBillingPages(marketingRouter);
registerGrowthPages(marketingRouter);
registerTransferPages(marketingRouter);
registerDocumentPages(marketingRouter);
registerSitePages(marketingRouter);
registerOrdersBoxPage(marketingRouter);
registerHelpPages(marketingRouter, base);

marketingRouter.get('/legal/:slug', async (req, res, next) => {
  if (!LEGAL_SLUGS.includes(req.params.slug)) return next();
  const page = await db('legal_pages').where({ slug: req.params.slug }).first();
  if (!page) return next();
  const all = await db('legal_pages').select('slug', 'title').orderBy('id');
  res.render('pages/legal', { ...(await base(req, { title: page.title })), page, legalPages: all });
});

// D-203: AI search/answer crawlers may read public pages (so we're cited and linked); AI training and
// dataset crawlers may not read anything. Everyone stays out of the app, API and private files.
const AI_TRAINING_BOTS = [
  'GPTBot',
  'ClaudeBot',
  'anthropic-ai',
  'CCBot',
  'Google-Extended',
  'Applebot-Extended',
  'Bytespider',
  'meta-externalagent',
  'FacebookBot',
  'Amazonbot',
  'cohere-ai',
  'cohere-training-data-crawler',
  'Diffbot',
  'Omgilibot',
  'ImagesiftBot',
  'Timpibot',
  'img2dataset',
];
const AI_SEARCH_BOTS = [
  'OAI-SearchBot',
  'ChatGPT-User',
  'Claude-SearchBot',
  'Claude-User',
  'PerplexityBot',
  'Perplexity-User',
];

export function robotsTxt(base) {
  const closed =
    'Disallow: /app/\nDisallow: /api/\nDisallow: /files/\nDisallow: /o/\nDisallow: /t/\nDisallow: /d/\n';
  return [
    `# AI use of this site is governed by ${base}/legal/ai-use (summary: ${base}/llms.txt)`,
    '',
    ...AI_TRAINING_BOTS.map((b) => `User-agent: ${b}`),
    'Disallow: /',
    '',
    ...AI_SEARCH_BOTS.map((b) => `User-agent: ${b}`),
    `Allow: /\n${closed}`,
    'User-agent: *',
    `Allow: /\n${closed}`,
    `Sitemap: ${base}/sitemap.xml`,
    '',
  ].join('\n');
}

marketingRouter.get('/robots.txt', (req, res) => {
  res.type('text/plain').send(robotsTxt(env.APP_URL));
});

const agentNoticeText = async () => {
  const b = await getSetting('branding');
  return agentNotice({ brand: await brandName(), url: env.APP_URL, email: b?.supportEmail });
};
marketingRouter.get(['/llms.txt', '/ai.txt'], async (req, res) => {
  res.type('text/plain').send(await agentNoticeText());
});

marketingRouter.get('/sitemap.xml', async (req, res) => {
  const paths = [
    '/',
    '/features',
    '/solutions',
    '/pricing',
    '/integrations',
    '/contact',
    '/guide',
    '/developers',
    ...ARTICLES.map((x) => `/guide/${x.slug}`),
    ...(await liveFeatures()).map((f) => `/features/${f.slug}`),
    ...INDUSTRIES.map((i) => `/solutions/${i.slug}`),
    ...LEGAL_SLUGS.map((s) => `/legal/${s}`),
  ];
  const urls = paths
    .map(
      (p) =>
        `  <url><loc>${env.APP_URL}${p}</loc><changefreq>weekly</changefreq><priority>${p === '/' ? '1.0' : '0.7'}</priority></url>`,
    )
    .join('\n');
  res
    .type('application/xml')
    .send(
      `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`,
    );
});
