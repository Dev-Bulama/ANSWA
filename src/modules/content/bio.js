/** Link-in-bio pages: one hosted page per workspace with chat, booking, shop and custom links. */
import { z } from 'zod';
import { db } from '../../db/knex.js';
import { env } from '../../config/env.js';
import { AppError } from '../../lib/errors.js';

const json = (v) => (typeof v === 'string' ? JSON.parse(v) : (v ?? null));
export const bioUrl = (slug) => `${env.APP_URL.replace(/\/$/, '')}/l/${slug}`;

export const bioSchema = z.object({
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9][a-z0-9-]{1,40}[a-z0-9]$/, 'Letters, numbers and dashes (3–42 characters)'),
  title: z.string().trim().min(1).max(120),
  bio: z.string().trim().max(300).nullish(),
  theme: z
    .object({
      color: z.string().regex(/^#[0-9a-fA-F]{6}$/),
      style: z.enum(['soft', 'solid', 'outline']),
      dark: z.boolean(),
    })
    .partial()
    .prefault({}),
  actions: z
    .object({
      whatsapp: z.boolean(),
      booking: z.boolean(),
      shop: z.boolean(),
      call: z.boolean(),
      chat: z.boolean(),
    })
    .partial()
    .prefault({}),
  links: z
    .array(
      z.object({
        id: z.string().regex(/^[a-z0-9]{6,12}$/),
        label: z.string().trim().min(1).max(60),
        url: z
          .url()
          .max(1000)
          .refine((u) => /^https?:\/\//.test(u), 'Use an http(s) link'),
      }),
    )
    .max(20)
    .default([]),
  published: z.boolean().default(true),
});

export function serializeBio(p, extra = {}) {
  return {
    id: p.public_id,
    slug: p.slug,
    url: bioUrl(p.slug),
    title: p.title,
    bio: p.bio,
    theme: { color: '#4f46e5', style: 'soft', dark: false, ...(json(p.theme) ?? {}) },
    actions: {
      whatsapp: true,
      booking: true,
      shop: true,
      call: false,
      chat: true,
      ...(json(p.actions) ?? {}),
    },
    links: json(p.links) ?? [],
    published: Boolean(p.published),
    views: p.views,
    clicks: json(p.clicks) ?? {},
    ...extra,
  };
}

export async function assertSlugFree(slug, exceptId = null) {
  const taken = await db('bio_pages')
    .where({ slug })
    .modify((q) => exceptId && q.whereNot('id', exceptId))
    .first('id');
  if (taken || ['admin', 'api', 'app', 'www'].includes(slug))
    throw new AppError('VALIDATION_FAILED', 'Please check the highlighted fields', 422, {
      details: { fields: { slug: 'That address is taken' } },
    });
}

/** The action buttons this business can actually offer (only those that are set up). */
export async function availableActions(ws) {
  const wa = await db('channels')
    .where({ workspace_id: ws.id, type: 'whatsapp', status: 'active' })
    .first('address', 'external_id');
  const number = await db('phone_numbers')
    .where({ workspace_id: ws.id, status: 'active' })
    .first('e164');
  const bot = await db('bots')
    .where({ workspace_id: ws.id })
    .whereNull('deleted_at')
    .orderBy('id')
    .first('slug');
  const shop = await db('products')
    .where({ workspace_id: ws.id, status: 'active' })
    .whereNull('deleted_at')
    .first('id');
  const svc = await db('services').where({ workspace_id: ws.id, status: 'active' }).first('id');
  const base = env.APP_URL.replace(/\/$/, '');
  const waNum = (wa?.address ?? '').replace(/\D/g, '');
  return {
    whatsapp: waNum ? `https://wa.me/${waNum}` : null,
    booking: svc ? `${base}/book/${ws.slug}` : null,
    shop: shop ? `${base}/s/${ws.slug}` : null,
    call: number ? `tel:${number.e164}` : null,
    chat: bot ? `${base}/c/${bot.slug}` : null,
  };
}
