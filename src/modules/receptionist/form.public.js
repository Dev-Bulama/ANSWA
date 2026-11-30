/**
 * Hosted lead form /f/:token (also embeddable with ?embed=1). Server-rendered,
 * no JavaScript; consent wording is shown and stored with each submission.
 */
import express from 'express';
import { db } from '../../db/knex.js';
import { rateLimit } from '../../middleware/rateLimit.js';
import { brand } from '../commerce/public.js';
import { complianceSettings, fill } from './settings.js';
import { intake } from './leads.js';

const form = express.urlencoded({ extended: false, limit: '20kb' });
const json = (v) => (typeof v === 'string' ? JSON.parse(v) : (v ?? {}));
const LABELS = {
  name: ['Full name', 'text', 'name'],
  phone: ['Phone number', 'tel', 'tel'],
  email: ['Email', 'email', 'email'],
  service: ['What do you need?', 'text', 'off'],
  postcode: ['Postcode / ZIP', 'text', 'postal-code'],
  company: ['Company', 'text', 'organization'],
  message: ['How can we help?', 'textarea', 'off'],
};

async function load(token) {
  if (!/^[A-Za-z0-9_-]{20,48}$/.test(String(token))) return null;
  const src = await db('lead_sources').where({ token, type: 'form', active: true }).first();
  if (!src) return null;
  const ws = await db('workspaces').where({ id: src.workspace_id }).whereNull('deleted_at').first();
  if (!ws || ws.status === 'suspended') return null;
  return { src, ws };
}

function allowEmbed(req, res) {
  if (req.query.embed !== '1') return;
  const csp = res.get('Content-Security-Policy');
  if (csp)
    res.set('Content-Security-Policy', csp.replace("frame-ancestors 'none'", 'frame-ancestors *'));
  res.removeHeader('X-Frame-Options');
}

async function render(req, res, { src, ws }, extra = {}) {
  const cfg = json(src.config);
  const fields = (cfg.fields ?? ['name', 'phone', 'email', 'message']).filter((f) => LABELS[f]);
  allowEmbed(req, res);
  res.render('pages/lead-form', {
    ...(await brand(ws)),
    title: cfg.title || `Contact ${ws.name}`,
    heading: cfg.title || `Get in touch with ${ws.name}`,
    intro: cfg.intro || 'Leave your details and we’ll get back to you within minutes.',
    fields: fields.map((f) => ({
      key: f,
      label: LABELS[f][0],
      type: LABELS[f][1],
      auto: LABELS[f][2],
      required: f === 'name' || f === 'phone',
    })),
    consent: fill(complianceSettings(ws).formConsentText, { business: ws.name }),
    embed: req.query.embed === '1',
    token: src.token,
    values: {},
    errors: {},
    done: false,
    ...extra,
  });
}

export function registerLeadFormPages(router) {
  router.get('/f/:token', async (req, res, next) => {
    const found = await load(req.params.token);
    if (!found) return next();
    await render(req, res, found);
  });
  router.post(
    '/f/:token',
    rateLimit({
      name: 'lead-form',
      limit: 8,
      windowSec: 600,
      key: (req) => `${req.ip}:${req.params.token}`,
    }),
    form,
    async (req, res, next) => {
      try {
        const found = await load(req.params.token);
        if (!found) return next();
        const b = req.body ?? {};
        const values = Object.fromEntries(
          Object.keys(LABELS).map((k) => [
            k,
            String(b[k] ?? '')
              .trim()
              .slice(0, k === 'message' ? 2000 : 200),
          ]),
        );
        // Bots fill the hidden field.
        if (b.website) return render(req, res, found, { done: true });
        const errors = {};
        if (!values.name) errors.name = 'Please enter your name';
        if (!/^\+?[0-9 ()-]{7,20}$/.test(values.phone))
          errors.phone = 'Please enter a phone number with area code';
        if (values.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(values.email))
          errors.email = 'Please check your email';
        if (b.consent !== 'yes') errors.consent = 'Please tick the box so we can contact you';
        if (Object.keys(errors).length)
          return render(req, res.status(422), found, { values, errors });
        const consent = fill(complianceSettings(found.ws).formConsentText, {
          business: found.ws.name,
        });
        await intake(found.src, {
          raw: Object.fromEntries(Object.entries(values).filter(([, v]) => v)),
          consent: { granted: true, wording: consent },
          ip: req.ip,
        });
        return render(req, res, found, { done: true });
      } catch (err) {
        next(err);
      }
    },
  );
}
