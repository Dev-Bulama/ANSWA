import { Router } from 'express';
import { z } from 'zod';
import { db } from '../../db/knex.js';
import { getSetting, getFeatureFlags } from './settings.service.js';
import { demoStatus } from '../../lib/demo.js';
import { validate } from '../../middleware/validate.js';
import { rateLimit } from '../../middleware/rateLimit.js';
import { sendTemplate } from '../mail/mailer.js';
import { env } from '../../config/env.js';

export const publicRouter = Router();

/** Everything the SPA needs before login: branding, flags, demo badge. */
publicRouter.get('/bootstrap', async (req, res) => {
  const [branding, security, maintenance, flags, demo] = await Promise.all([
    getSetting('branding'),
    getSetting('security'),
    getSetting('maintenance'),
    getFeatureFlags(),
    demoStatus(),
  ]);
  res.set('Cache-Control', 'no-store');
  const { brandingForHost } = await import('../agency/service.js');
  const agencyBrand = await brandingForHost(req.hostname);
  res.json({
    branding: agencyBrand
      ? { ...branding, ...agencyBrand }
      : { ...branding, name: branding.name || new URL(env.APP_URL).hostname },
    registrationOpen: security.allowRegistration,
    passwordMinLength: security.passwordMinLength,
    maintenance,
    features: flags,
    demo,
  });
});

publicRouter.get('/plans', async (req, res) => {
  const plans = await db('plans').where({ is_public: true }).orderBy('sort');
  res.json({
    plans: plans.map((p) => ({
      code: p.code,
      name: p.name,
      tagline: p.tagline,
      prices: typeof p.prices === 'string' ? JSON.parse(p.prices) : p.prices,
      limits: typeof p.limits === 'string' ? JSON.parse(p.limits) : p.limits,
      highlights: typeof p.highlights === 'string' ? JSON.parse(p.highlights) : p.highlights,
      trialDays: p.trial_days,
    })),
  });
});

export const contactSchema = z.object({
  name: z.string().trim().min(2, 'Enter your name').max(120),
  email: z.string().trim().toLowerCase().pipe(z.email('Enter a valid email address')),
  company: z.string().trim().max(160).optional().default(''),
  message: z.string().trim().min(10, 'Tell us a little more').max(5000),
  // Honeypot: real users never fill this hidden field.
  website: z.string().max(0).optional(),
});

export async function saveContactMessage(body, ip) {
  await db('contact_messages').insert({
    name: body.name,
    email: body.email,
    company: body.company || null,
    message: body.message,
    ip,
  });
  const branding = await getSetting('branding');
  if (branding.supportEmail) {
    await sendTemplate('contact_form', branding.supportEmail, {
      ...body,
      company: body.company || '—',
    });
  }
}

publicRouter.post(
  '/contact',
  rateLimit({ name: 'contact', limit: 5, windowSec: 3600, persist: true }),
  validate({ body: contactSchema }),
  async (req, res) => {
    await saveContactMessage(req.valid.body, req.ip);
    res.json({ ok: true });
  },
);
