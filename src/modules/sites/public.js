/**
 * Published pages (D-180):
 *   GET  /p/:slug           the page (?preview=<token> shows a draft to the editor)
 *   POST /p/:slug/lead      the page's form → lead (no JavaScript needed)
 * The editor's live preview frames /p/:slug?preview=… from our own origin.
 */
import express from 'express';
import { rateLimit } from '../../middleware/rateLimit.js';
import { brand } from '../commerce/public.js';
import { complianceSettings, fill } from '../receptionist/settings.js';
import { formatMoney } from '../../lib/money.js';
import * as svc from './service.js';

const form = express.urlencoded({ extended: false, limit: '20kb' });
const FIELDS = {
  name: ['Full name', 'text', 'name'],
  phone: ['Phone number', 'tel', 'tel'],
  email: ['Email', 'email', 'email'],
  message: ['How can we help?', 'textarea', 'off'],
};
const ERRORS = {
  name: 'Please enter your name',
  phone: 'Please enter a phone number with area code',
  email: 'Please check your email',
  consent: 'Please tick the box so we can contact you',
};

function allowSelfFrame(res) {
  const csp = res.get('Content-Security-Policy');
  if (csp)
    res.set(
      'Content-Security-Policy',
      csp.replace("frame-ancestors 'none'", "frame-ancestors 'self'"),
    );
  res.set('X-Frame-Options', 'SAMEORIGIN');
}

export function registerSitePages(router) {
  router.get('/p/:slug', async (req, res, next) => {
    const found = await svc.publicPage(req.params.slug, { preview: req.query.preview ?? null });
    if (!found) return next();
    const { p, ws, isPreview } = found;
    if (isPreview) allowSelfFrame(res);
    else await svc.countView(p);
    const model = await svc.renderModel(p, ws);
    const b = await brand(ws);
    res.render('pages/site-page', {
      ...b,
      color: model.page.theme.color || b.color,
      title: model.page.seo.title || model.page.title,
      description: model.page.seo.description || '',
      noindex: isPreview,
      page: model.page,
      sections: model.sections,
      botKey: model.botKey,
      shopUrl: model.shopUrl,
      money: (n) => formatMoney(n, ws.currency),
      fields: FIELDS,
      consent: fill(complianceSettings(ws).formConsentText, { business: ws.name }),
      sent: req.query.sent === '1',
      error: ERRORS[req.query.err] ?? null,
      preview: isPreview,
      year: new Date().getFullYear(),
    });
  });

  router.post(
    '/p/:slug/lead',
    rateLimit({
      name: 'site-lead',
      limit: 8,
      windowSec: 600,
      key: (req) => `${req.ip}:${req.params.slug}`,
    }),
    form,
    async (req, res, next) => {
      try {
        const found = await svc.publicPage(req.params.slug);
        if (!found) return next();
        const back = (q) => res.redirect(303, `/p/${found.p.slug}?${q}#form`);
        const b = req.body ?? {};
        if (b.website) return back('sent=1'); // honeypot
        const values = Object.fromEntries(
          Object.keys(FIELDS).map((k) => [
            k,
            String(b[k] ?? '')
              .trim()
              .slice(0, k === 'message' ? 2000 : 200),
          ]),
        );
        if (!values.name) return back('err=name');
        if (!values.phone && !values.email) return back('err=phone');
        if (values.phone && !/^\+?[0-9 ()-]{7,20}$/.test(values.phone)) return back('err=phone');
        if (values.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(values.email))
          return back('err=email');
        if (b.consent !== 'yes') return back('err=consent');
        await svc.pageLead(found.p, found.ws, {
          values: Object.fromEntries(Object.entries(values).filter(([, v]) => v)),
          consentText: fill(complianceSettings(found.ws).formConsentText, {
            business: found.ws.name,
          }),
          ip: req.ip,
        });
        return back('sent=1');
      } catch (err) {
        next(err);
      }
    },
  );
}
