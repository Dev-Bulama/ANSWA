/**
 * Express application factory. Kept separate from server.js so tests can build
 * an app without opening a port or starting background workers.
 */
import { siteChatMiddleware, extraWeb, extraSocket } from './modules/marketing/site-chat.js';
import express from 'express';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { env } from './config/env.js';
import { requestId } from './middleware/requestId.js';
import { errorHandler, notFoundHandler } from './middleware/errors.js';
import { sessionMiddleware } from './middleware/session.js';
import { csrfCookie, csrfProtect } from './middleware/csrf.js';
import { loadUser } from './middleware/auth.js';
import { AppError } from './lib/errors.js';
import { healthRouter } from './modules/system/health.routes.js';
import { internalRouter } from './modules/system/internal.routes.js';
import { filesRouter } from './modules/system/files.routes.js';
import { authRouter } from './modules/auth/routes.js';
import { workspacesRouter, tenantRouter } from './modules/workspaces/routes.js';
import { publicRouter } from './modules/platform/public.routes.js';
import { adminRouter } from './modules/admin/routes.js';
import { widgetRouter } from './modules/widget/routes.js';
import { ordersBoxApiRouter } from './modules/commerce/orders-box.public.js';
import developerApiRouter from './modules/developer/api.routes.js';
import { marketingRouter } from './modules/marketing/routes.js';
import { getSetting } from './modules/platform/settings.service.js';
import { icon } from './views/icons.js';
import './jobs/handlers.js';

import { webhooksRouter } from './modules/messaging/webhooks.js';
import { paymentWebhooksRouter } from './modules/payments/webhooks.js';
import { storeWebhooksRouter } from './modules/commerce/store.webhooks.js';
import { printRouter } from './modules/commerce/print.routes.js';
import { emailWebhooksRouter } from './modules/email/webhooks.js';
import { billingWebhooksRouter } from './modules/billing/public.js';
import { referralsRouter } from './modules/referrals/routes.js';
import { marketerRouter } from './modules/marketers/routes.js';
import { calendarOAuthRouter } from './modules/bookings/routes.js';
import { voiceRouter } from './modules/receptionist/voice.routes.js';
import { elevenLabsRouter } from './modules/receptionist/elevenlabs.routes.js';
import { billingVoiceRouter } from './modules/billing/outreach.voice.js';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SPA_INDEX = path.join(root, 'public/app/index.html');

/** Hosted checkout pages of the payment gateways we redirect to (Paystack, Flutterwave, Stripe, PayPal). */
export const PAYMENT_CHECKOUT_ORIGINS = [
  'https://checkout.paystack.com',
  'https://*.paystack.com',
  'https://checkout.flutterwave.com',
  'https://*.flutterwave.com',
  'https://checkout.stripe.com',
  'https://*.stripe.com',
  'https://www.paypal.com',
  'https://www.sandbox.paypal.com',
];

const baseDirectives = {
  'default-src': ["'self'"],
  'base-uri': ["'self'"],
  'object-src': ["'none'"],
  'font-src': ["'self'", 'https://fonts.gstatic.com', 'data:'],
  'img-src': ["'self'", 'data:', 'blob:', 'https:'],
  'connect-src': ["'self'"],
  'frame-ancestors': ["'none'"],
  // "Pay now" forms post to us and we redirect to the gateway's hosted checkout; browsers apply
  // form-action to that redirect too, so the gateways' checkout domains are allowed here.
  'form-action': ["'self'", ...PAYMENT_CHECKOUT_ORIGINS],
};

/** Marketing pages: nonce-based CSP (inline brand style + JSON-LD only, plus the admin's site chat, D-083). */
const marketingHelmet = helmet({
  contentSecurityPolicy: {
    useDefaults: false,
    directives: {
      ...baseDirectives,
      'script-src': ["'self'", (req, res) => `'nonce-${res.locals.cspNonce}'`, extraWeb],
      'style-src': [
        "'self'",
        'https://fonts.googleapis.com',
        (req, res) => `'nonce-${res.locals.cspNonce}'`,
        extraWeb,
      ],
      'connect-src': ["'self'", extraSocket],
      // Guide videos (D-112): YouTube (privacy mode) and Vimeo embeds, MP4 links on https.
      'frame-src': [
        "'self'",
        'https://www.youtube-nocookie.com',
        'https://player.vimeo.com',
        extraWeb,
      ],
      'font-src': [...baseDirectives['font-src'], extraWeb],
      'media-src': ["'self'", 'https:', 'blob:', extraWeb],
      'upgrade-insecure-requests': env.NODE_ENV === 'production' ? [] : null,
    },
  },
  crossOriginEmbedderPolicy: false,
});

/** SPA + API: no inline scripts; inline styles allowed for UI libraries' runtime styles. */
const appHelmet = helmet({
  contentSecurityPolicy: {
    useDefaults: false,
    directives: {
      ...baseDirectives,
      'script-src': ["'self'"],
      'style-src': ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
      'upgrade-insecure-requests': env.NODE_ENV === 'production' ? [] : null,
    },
  },
  crossOriginEmbedderPolicy: false,
});

/**
 * The SPA document additionally allows Meta's JavaScript SDK for WhatsApp
 * Embedded Signup (script + login popup frames). The API keeps the strict policy.
 */
const spaHelmet = helmet({
  contentSecurityPolicy: {
    useDefaults: false,
    directives: {
      ...baseDirectives,
      'script-src': ["'self'", 'https://connect.facebook.net'],
      'style-src': ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
      'frame-src': [
        "'self'",
        'https://www.facebook.com',
        'https://web.facebook.com',
        'https://www.youtube-nocookie.com',
        'https://player.vimeo.com',
      ],
      'media-src': ["'self'", 'https:', 'blob:'],
      'connect-src': ["'self'", 'https://graph.facebook.com', 'https://www.facebook.com'],
      'upgrade-insecure-requests': env.NODE_ENV === 'production' ? [] : null,
    },
  },
  crossOriginEmbedderPolicy: false,
  // FB.login() opens a popup that must be able to message us back.
  crossOriginOpenerPolicy: { policy: 'same-origin-allow-popups' },
});

/** Block the workspace API during maintenance (admins, auth and public routes still work). */
function maintenanceGate() {
  return async (req, res, next) => {
    if (/^\/(auth|public|admin|health)/.test(req.path)) return next();
    const m = await getSetting('maintenance');
    if (m.enabled && !req.ctx?.user?.platform_role) {
      return next(new AppError('MAINTENANCE', m.message, 503));
    }
    next();
  };
}

export function createApp({ worker = null } = {}) {
  const app = express();
  app.disable('x-powered-by');
  if (env.TRUST_PROXY) app.set('trust proxy', 1);
  app.set('view engine', 'ejs');
  app.set('views', path.join(root, 'src/views'));
  app.locals.icon = icon;
  app.locals.assetVersion = `${process.env.npm_package_version ?? '0'}-${Date.now().toString(36)}`;

  app.use(requestId());
  app.use((req, res, next) => {
    res.locals.cspNonce = crypto.randomBytes(16).toString('base64');
    next();
  });
  app.use(cookieParser());

  // Static assets (built SPA under /app/assets is fingerprinted → long cache).
  app.use(
    express.static(path.join(root, 'public'), {
      index: false,
      setHeaders(res, filePath) {
        if (filePath.includes(`${path.sep}assets${path.sep}`))
          res.set('Cache-Control', 'public, max-age=31536000, immutable');
      },
    }),
  );

  // ---- Public widget API: cross-origin, token auth, no cookies/CSRF (D-033) ----
  app.use(
    '/api/widget',
    helmet({ contentSecurityPolicy: false, crossOriginResourcePolicy: false }),
    widgetRouter,
    notFoundHandler,
  );

  // ---- Orders box on businesses' own websites (D-208): cross-origin, viewer token ----
  app.use(
    '/api/orders-box',
    helmet({ contentSecurityPolicy: false, crossOriginResourcePolicy: false }),
    ordersBoxApiRouter,
    notFoundHandler,
  );

  // ---- Public REST API v1 (Phase 11): bearer API keys, no cookies/CSRF ----
  app.use('/api/v1', appHelmet, developerApiRouter);

  // ---- API ----
  const api = express.Router();
  api.use(appHelmet);
  api.use(express.json({ limit: '1mb' }));
  api.use(sessionMiddleware);
  api.use(csrfCookie());
  api.use(loadUser());
  api.use(healthRouter);
  api.use(csrfProtect());
  api.use(maintenanceGate());
  api.use('/public', publicRouter);
  api.use('/auth', authRouter);
  api.use('/workspaces', workspacesRouter);
  api.use('/w/:ws', tenantRouter);
  api.use('/referrals', referralsRouter);
  api.use('/marketer', marketerRouter);
  api.use('/admin', adminRouter);
  api.use(notFoundHandler);
  app.use('/api', api);

  // Provider webhooks: raw bodies for signature checks, no session/CSRF.
  app.use('/webhooks/payments', appHelmet, paymentWebhooksRouter, notFoundHandler);
  app.use('/webhooks/woocommerce', appHelmet, storeWebhooksRouter, notFoundHandler);
  // Kitchen printers fetch tickets here (D-222).
  app.use('/print', appHelmet, printRouter, notFoundHandler);
  app.use('/webhooks/billing', appHelmet, billingWebhooksRouter, notFoundHandler);
  app.use('/webhooks/email', appHelmet, emailWebhooksRouter, notFoundHandler);
  app.use('/oauth', appHelmet, calendarOAuthRouter);
  app.use('/voice/billing', appHelmet, billingVoiceRouter, notFoundHandler);
  app.use('/voice/el', appHelmet, elevenLabsRouter, notFoundHandler);
  app.use('/voice', appHelmet, voiceRouter, notFoundHandler);
  app.use('/webhooks', appHelmet, webhooksRouter, notFoundHandler);
  app.use('/internal', appHelmet, internalRouter(worker));
  app.use('/files', appHelmet, filesRouter);

  // ---- PWA manifest (brand from platform settings, never hardcoded) ----
  app.get('/app/manifest.webmanifest', async (req, res, next) => {
    try {
      const b = await getSetting('branding');
      const name = b.name || new URL(env.APP_URL).hostname;
      res.type('application/manifest+json').set('Cache-Control', 'no-cache');
      res.send(
        JSON.stringify({
          name,
          short_name: name.slice(0, 12),
          description: b.tagline || 'Your AI front desk',
          start_url: '/app',
          scope: '/app/',
          display: 'standalone',
          background_color: '#ffffff',
          theme_color: b.primaryColor || '#4f46e5',
          icons: [
            { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
            { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
            {
              src: '/icons/icon-512-maskable.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'maskable',
            },
          ],
          shortcuts: [
            { name: 'Inbox', url: '/app?go=inbox' },
            { name: 'Contacts', url: '/app?go=contacts' },
          ],
        }),
      );
    } catch (err) {
      next(err);
    }
  });

  // ---- SPA (dashboard + admin) ----
  // A missing script or style under /app (an old page after a deploy) must be a 404, not the HTML page:
  // a browser can't run HTML as a script, which left the dashboard blank.
  app.get(['/app/assets/*rest', /^\/app\/.+\.(js|css|map|png|svg|woff2?)$/], (req, res) => {
    res.set('Cache-Control', 'no-store').status(404).type('text/plain').send('Not found');
  });
  app.get(['/app', '/app/*rest'], spaHelmet, (req, res) => {
    if (!fs.existsSync(SPA_INDEX)) {
      return res
        .status(503)
        .type('text/plain')
        .send('Dashboard not built yet. Run `npm run build`.');
    }
    res.set('Cache-Control', 'no-cache');
    res.sendFile(SPA_INDEX);
  });

  // ---- Marketing site ----
  app.use(siteChatMiddleware());
  app.use(marketingHelmet);
  app.use(marketingRouter);
  app.use(async (req, res, next) => {
    if (req.method !== 'GET') return next();
    try {
      const [branding, marketing] = await Promise.all([
        getSetting('branding'),
        getSetting('marketing'),
      ]);
      const brand = branding.name || new URL(env.APP_URL).hostname;
      res.status(404).render('pages/404', {
        brand,
        branding,
        marketing,
        title: `Page not found · ${brand}`,
        description: '',
        canonical: env.APP_URL,
        appUrl: env.APP_URL,
        path: req.path,
        features: (await import('./modules/marketing/content.js')).FEATURES,
        industries: [],
        year: new Date().getFullYear(),
      });
    } catch (err) {
      next(err);
    }
  });
  app.use(errorHandler);
  return app;
}
