/**
 * Website & sales pages (D-180). A page is a list of sections (hero, features, products, pricing,
 * testimonials, FAQ, gallery, text, call to action, lead form, contact) rendered at /p/:slug.
 * Buttons point at what the business already has (WhatsApp, chat, shop, booking, call) through
 * `availableActions()`. Forms go through a hidden lead source, so speed-to-lead, consent and
 * Contacts work exactly as for the hosted lead form.
 */
import crypto from 'node:crypto';
import { z } from 'zod';
import { db } from '../../db/knex.js';
import { env } from '../../config/env.js';
import { AppError } from '../../lib/errors.js';
import { newPublicId } from '../../lib/ids.js';
import { assertWithinLimit } from '../../lib/planLimits.js';
import { availableActions } from '../content/bio.js';
import { brandKit } from '../content/brandkit.js';
import { topProducts, imageUrls } from '../commerce/catalog.js';
import { createSource, intake } from '../receptionist/leads.js';
import { aiText } from '../toolkit/ai.js';

const json = (v, d = null) => (typeof v === 'string' ? JSON.parse(v) : (v ?? d));
const base = () => env.APP_URL.replace(/\/$/, '');
export const pageUrl = (slug) => `${base()}/p/${slug}`;
export const sectionId = () => crypto.randomBytes(4).toString('hex');

export const KINDS = ['website', 'sales', 'event', 'service'];
export const ACTIONS = ['whatsapp', 'chat', 'shop', 'booking', 'call', 'form', 'link'];
const RESERVED = ['admin', 'api', 'app', 'www', 'new', 'preview'];

// ---------------- schemas ----------------

const text = (max) => z.string().trim().max(max).default('');
const url = z
  .string()
  .trim()
  .max(1000)
  .refine((u) => u === '' || /^https?:\/\//.test(u) || /^\/files\/public\//.test(u), {
    message: 'Use an https:// link',
  })
  .default('');
const button = z
  .object({ label: text(40), action: z.enum(ACTIONS).default('chat'), url })
  .prefault({});
const sid = z
  .string()
  .regex(/^[a-z0-9]{4,12}$/)
  .optional();

const SECTION = z.discriminatedUnion('type', [
  z.object({
    id: sid,
    type: z.literal('hero'),
    heading: text(140),
    subheading: text(400),
    image: url,
    button,
    secondary: button,
  }),
  z.object({
    id: sid,
    type: z.literal('features'),
    heading: text(140),
    items: z
      .array(z.object({ title: text(80), text: text(400) }))
      .max(12)
      .default([]),
  }),
  z.object({
    id: sid,
    type: z.literal('products'),
    heading: text(140),
    limit: z.number().int().min(1).max(12).default(6),
  }),
  z.object({
    id: sid,
    type: z.literal('pricing'),
    heading: text(140),
    items: z
      .array(
        z.object({
          name: text(60),
          price: text(40),
          period: text(30),
          features: z.array(z.string().trim().max(120)).max(12).default([]),
          button,
          featured: z.boolean().default(false),
        }),
      )
      .max(6)
      .default([]),
  }),
  z.object({
    id: sid,
    type: z.literal('testimonials'),
    heading: text(140),
    items: z
      .array(z.object({ quote: text(500), name: text(80) }))
      .max(12)
      .default([]),
  }),
  z.object({
    id: sid,
    type: z.literal('faq'),
    heading: text(140),
    items: z
      .array(z.object({ q: text(200), a: text(1000) }))
      .max(20)
      .default([]),
  }),
  z.object({
    id: sid,
    type: z.literal('gallery'),
    heading: text(140),
    images: z.array(url).max(12).default([]),
  }),
  z.object({ id: sid, type: z.literal('text'), heading: text(140), body: text(5000) }),
  z.object({
    id: sid,
    type: z.literal('cta'),
    heading: text(140),
    text: text(400),
    button,
  }),
  z.object({
    id: sid,
    type: z.literal('form'),
    heading: text(140),
    text: text(400),
    button: text(40),
    fields: z
      .array(z.enum(['name', 'phone', 'email', 'message']))
      .min(1)
      .default(['name', 'phone', 'email', 'message']),
  }),
  z.object({ id: sid, type: z.literal('contact'), heading: text(140), address: text(300) }),
]);
export const SECTION_TYPES = SECTION.options.map((o) => o.shape.type.value);

export const pageSchema = z.object({
  title: z.string().trim().min(1, 'Give the page a name').max(160),
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9][a-z0-9-]{1,40}[a-z0-9]$/, 'Letters, numbers and dashes (3–42 characters)'),
  kind: z.enum(KINDS).default('website'),
  sections: z.array(SECTION).max(30).default([]),
  theme: z
    .object({
      color: z.string().regex(/^#[0-9a-fA-F]{6}$/),
      font: z.enum(['system', 'serif', 'rounded']),
      dark: z.boolean(),
    })
    .partial()
    .prefault({}),
  seo: z
    .object({ title: z.string().trim().max(70), description: z.string().trim().max(170) })
    .partial()
    .prefault({}),
  chatWidget: z.boolean().default(true),
});

/** Give every section a stable id (React keys, click tracking). */
export function withIds(sections) {
  return sections.map((s) => ({ ...s, id: s.id || sectionId() }));
}

// ---------------- read ----------------

export function serializePage(p) {
  return {
    id: p.public_id,
    title: p.title,
    slug: p.slug,
    url: pageUrl(p.slug),
    kind: p.kind,
    status: p.status,
    sections: json(p.sections, []),
    theme: { color: '#4f46e5', font: 'system', dark: false, ...json(p.theme, {}) },
    seo: json(p.seo, {}),
    chatWidget: Boolean(p.chat_widget),
    views: Number(p.views),
    leads: Number(p.leads),
    clicks: json(p.clicks, {}),
    publishedAt: p.published_at,
    createdAt: p.created_at,
    updatedAt: p.updated_at,
  };
}

const live = (wsId) => db('site_pages').where({ workspace_id: wsId }).whereNull('deleted_at');

export async function listPages(ws) {
  const rows = await live(ws.id).orderBy('updated_at', 'desc');
  return rows.map(serializePage);
}

export async function getPage(ws, publicId) {
  const p = await live(ws.id).where({ public_id: publicId }).first();
  if (!p) throw new AppError('NOT_FOUND', 'Page not found', 404);
  return p;
}

async function assertSlugFree(slug, exceptId = null) {
  const taken = await db('site_pages')
    .where({ slug })
    .modify((q) => exceptId && q.whereNot('id', exceptId))
    .first('id');
  if (taken || RESERVED.includes(slug))
    throw new AppError('VALIDATION_FAILED', 'Please check the highlighted fields', 422, {
      details: { fields: { slug: 'That address is taken. Try another.' } },
    });
}

/** A free slug from a name: "Ada's Kitchen" → ada-s-kitchen, ada-s-kitchen-2, … */
export async function freeSlug(name) {
  const root =
    String(name || 'page')
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 36) || 'page';
  const stem = root.length < 3 ? `${root}-page` : root;
  for (let i = 1; i < 50; i += 1) {
    const s = i === 1 ? stem : `${stem}-${i}`;
    if (RESERVED.includes(s)) continue;
    if (!(await db('site_pages').where({ slug: s }).first('id'))) return s;
  }
  return `${stem}-${crypto.randomBytes(3).toString('hex')}`;
}

// ---------------- write ----------------

export async function createPage(ws, body, { userId = null } = {}) {
  const count = await live(ws.id).count({ n: '*' }).first();
  await assertWithinLimit(ws, 'site_pages', Number(count.n));
  const slug = body.slug ? body.slug : await freeSlug(body.title || ws.name);
  await assertSlugFree(slug);
  const parsed = pageSchema.parse({ ...body, slug });
  const publicId = newPublicId();
  await db('site_pages').insert({
    public_id: publicId,
    workspace_id: ws.id,
    slug: parsed.slug,
    title: parsed.title,
    kind: parsed.kind,
    status: 'draft',
    sections: JSON.stringify(withIds(parsed.sections)),
    theme: JSON.stringify(parsed.theme),
    seo: JSON.stringify(parsed.seo),
    chat_widget: parsed.chatWidget,
    created_by: userId,
  });
  return db('site_pages').where({ public_id: publicId }).first();
}

export async function updatePage(ws, p, patch) {
  if (patch.slug && patch.slug !== p.slug) await assertSlugFree(patch.slug, p.id);
  const row = {};
  if (patch.title !== undefined) row.title = patch.title;
  if (patch.slug !== undefined) row.slug = patch.slug;
  if (patch.kind !== undefined) row.kind = patch.kind;
  if (patch.sections !== undefined) row.sections = JSON.stringify(withIds(patch.sections));
  if (patch.theme !== undefined) row.theme = JSON.stringify(patch.theme);
  if (patch.seo !== undefined) row.seo = JSON.stringify(patch.seo);
  if (patch.chatWidget !== undefined) row.chat_widget = patch.chatWidget;
  if (Object.keys(row).length) await db('site_pages').where({ id: p.id }).update(row);
  return db('site_pages').where({ id: p.id }).first();
}

export async function setPublished(p, on) {
  if (on && !json(p.sections, []).length)
    throw new AppError('EMPTY', 'Add at least one section before publishing.', 422);
  await db('site_pages')
    .where({ id: p.id })
    .update({
      status: on ? 'published' : 'draft',
      published_at: on ? (p.published_at ?? new Date()) : p.published_at,
    });
  return db('site_pages').where({ id: p.id }).first();
}

export async function deletePage(p) {
  await db('site_pages')
    .where({ id: p.id })
    .update({ deleted_at: new Date(), slug: `deleted-${p.id}-${Date.now()}`.slice(0, 64) });
}

export async function duplicatePage(ws, p, { userId = null } = {}) {
  const s = serializePage(p);
  return createPage(
    ws,
    {
      title: `${s.title} (copy)`,
      kind: s.kind,
      sections: s.sections.map((x) => ({ ...x, id: undefined })),
      theme: s.theme,
      seo: s.seo,
      chatWidget: s.chatWidget,
    },
    { userId },
  );
}

// ---------------- AI draft ----------------

/** What we know about the business, for drafts and templates. */
async function facts(ws) {
  const kit = brandKit(ws);
  const products = await topProducts(ws.id, 6);
  const services = await db('services')
    .where({ workspace_id: ws.id, status: 'active' })
    .limit(6)
    .select('name');
  const ob = json(ws.onboarding, {}) ?? {};
  const profile = ob.profile ?? ob.site ?? {};
  return {
    name: ws.name,
    tagline: kit.tagline || '',
    color: kit.colors?.[0] || '#4f46e5',
    phone: kit.phone || profile.phone || '',
    location: kit.location || '',
    about: profile.description || ws.industry || '',
    products: products.map((p) => p.name),
    services: services.map((s) => s.name),
  };
}

/** A sensible page without AI (Demo Mode, or when the model's answer can't be used). */
export function templateSections(kind, f, brief = '') {
  const offer = f.products.length ? f.products : f.services;
  let what = brief || f.tagline || f.about || `Quality you can count on, from ${f.name}.`;
  let heading = kind === 'sales' && offer[0] ? offer[0] : f.name;
  // A brief describes the offer better than whichever product happens to be first.
  const split = brief.trim().match(/^(.{6,70}?)[,:.!;–—-]\s+(.+)$/s);
  if (split) {
    heading = split[1].trim();
    what = split[2].charAt(0).toUpperCase() + split[2].slice(1);
  } else if (brief.trim() && brief.trim().length <= 70) {
    heading = brief.trim();
    what = f.tagline || f.about || `Quality you can count on, from ${f.name}.`;
  }
  const hero = {
    type: 'hero',
    heading,
    subheading: what,
    button: {
      label: f.products.length ? 'Shop now' : 'Chat with us',
      action: f.products.length ? 'shop' : 'chat',
    },
    secondary: { label: 'WhatsApp us', action: 'whatsapp' },
  };
  const features = {
    type: 'features',
    heading: `Why customers choose ${f.name}`,
    items: [
      {
        title: 'Fast replies',
        text: 'Ask anything, any time. We answer in minutes, day or night.',
      },
      {
        title: 'Easy to pay',
        text: 'Pay by card, bank app or transfer. You get a receipt at once.',
      },
      {
        title: 'Trusted locally',
        text: f.location ? `Serving customers in ${f.location}.` : 'Real people, real service.',
      },
    ],
  };
  const sections = [hero, features];
  if (f.products.length)
    sections.push({ type: 'products', heading: 'Popular right now', limit: 6 });
  if (kind === 'sales' || kind === 'event')
    sections.push({
      type: 'testimonials',
      heading: 'What people say',
      items: [{ quote: 'Quick, friendly and exactly what I needed.', name: 'A happy customer' }],
    });
  sections.push({
    type: 'faq',
    heading: 'Questions',
    items: [
      {
        q: 'How do I order?',
        a: 'Tap a button on this page to chat with us, or fill in the form and we will reach out.',
      },
      {
        q: 'How fast do you reply?',
        a: 'Usually within minutes. Our assistant answers right away.',
      },
    ],
  });
  sections.push({
    type: 'form',
    heading: kind === 'event' ? 'Reserve your spot' : 'Get in touch',
    text: 'Leave your details and we will contact you shortly.',
    button: kind === 'event' ? 'Reserve' : 'Send',
    fields: ['name', 'phone', 'email', 'message'],
  });
  sections.push({ type: 'contact', heading: 'Find us', address: f.location });
  return withIds(sections.map((s) => SECTION.parse(s)));
}

const DRAFT_SYSTEM = `You write web pages for small businesses. Reply with JSON only: {"title": string, "sections": [...]}.
Allowed section objects:
{"type":"hero","heading","subheading","button":{"label","action"},"secondary":{"label","action"}}
{"type":"features","heading","items":[{"title","text"}]} (3–6 items)
{"type":"products","heading","limit":6} (only if the business sells products)
{"type":"pricing","heading","items":[{"name","price","period","features":[string],"button":{"label","action"}}]}
{"type":"testimonials","heading","items":[{"quote","name"}]} (never invent named people: use names like "A customer in Lagos")
{"type":"faq","heading","items":[{"q","a"}]}
{"type":"text","heading","body"}
{"type":"cta","heading","text","button":{"label","action"}}
{"type":"form","heading","text","button","fields":["name","phone","email","message"]}
{"type":"contact","heading","address"}
Button actions: whatsapp, chat, shop, booking, call, form. Short, clear, persuasive copy in plain English.
Never invent prices, awards, numbers or guarantees the brief does not give. 6–9 sections, starting with hero and ending with form or contact.`;

/** Parse a model answer into valid sections, dropping anything that doesn't fit. */
export function parseDraft(raw) {
  if (!raw) return null;
  const m = String(raw).match(/\{[\s\S]*\}/);
  if (!m) return null;
  let obj;
  try {
    obj = JSON.parse(m[0]);
  } catch {
    return null;
  }
  const sections = [];
  for (const s of Array.isArray(obj.sections) ? obj.sections : []) {
    const r = SECTION.safeParse(s);
    if (r.success) sections.push(r.data);
  }
  if (sections.length < 2) return null;
  return { title: String(obj.title ?? '').slice(0, 160), sections: withIds(sections) };
}

/** Write a page from a short brief: AI when available, otherwise a template from the business facts. */
export async function draftPage(ws, { kind = 'website', brief = '' }) {
  const f = await facts(ws);
  let out;
  try {
    const raw = await aiText(ws, {
      system: DRAFT_SYSTEM,
      prompt: [
        `Page type: ${kind} page.`,
        `Business: ${f.name}.`,
        f.about && `About: ${f.about}`,
        f.tagline && `Tagline: ${f.tagline}`,
        f.location && `Location: ${f.location}`,
        f.products.length && `Products: ${f.products.join(', ')}`,
        f.services.length && `Services: ${f.services.join(', ')}`,
        brief && `Brief from the owner: ${brief}`,
      ]
        .filter(Boolean)
        .join('\n'),
      maxTokens: 1800,
    });
    out = parseDraft(raw);
  } catch {
    out = null;
  }
  return {
    title:
      out?.title || (kind === 'website' ? f.name : `${f.name}: ${brief || kind}`).slice(0, 160),
    sections: out?.sections ?? templateSections(kind, f, brief),
    theme: { color: f.color },
    source: out ? 'ai' : 'template',
  };
}

// ---------------- public ----------------

export async function publicPage(slug, { preview = null } = {}) {
  if (!/^[a-z0-9-]{3,64}$/.test(String(slug))) return null;
  const p = await db('site_pages').where({ slug }).whereNull('deleted_at').first();
  if (!p) return null;
  const isPreview = preview && preview === previewToken(p);
  if (p.status !== 'published' && !isPreview) return null;
  const ws = await db('workspaces').where({ id: p.workspace_id }).whereNull('deleted_at').first();
  if (!ws || ws.status === 'suspended') return null;
  return { p, ws, isPreview };
}

/** Lets the editor show a draft (HMAC of the page id, no expiry: drafts aren't secret). */
export function previewToken(p) {
  return crypto
    .createHmac('sha256', env.SESSION_SECRET || env.APP_ENCRYPTION_KEY || 'preview')
    .update(`site-page:${p.public_id}`)
    .digest('base64url')
    .slice(0, 24);
}

/** Everything the template needs: resolved button links and product cards. */
export async function renderModel(p, ws) {
  const page = serializePage(p);
  const avail = await availableActions(ws);
  const hasForm = page.sections.some((s) => s.type === 'form');
  const href = (b) => {
    if (!b?.label) return null;
    if (b.action === 'link') return b.url || null;
    if (b.action === 'form') return hasForm ? '#form' : avail.chat;
    return avail[b.action] ?? avail.chat ?? avail.whatsapp ?? (hasForm ? '#form' : null);
  };
  const products = page.sections.some((s) => s.type === 'products')
    ? (await topProducts(ws.id, 12)).map((x) => ({
        name: x.name,
        price: Number(x.price),
        image: imageUrls(x.images)[0] ?? null,
      }))
    : [];
  const bot = page.chatWidget
    ? await db('bots')
        .where({ workspace_id: ws.id })
        .whereNull('deleted_at')
        .orderBy('id')
        .first('public_id')
    : null;
  const sections = page.sections.map((s) => {
    const out = { ...s };
    if (s.button && typeof s.button === 'object')
      out.button = { ...s.button, href: href(s.button) };
    if (s.secondary) out.secondary = { ...s.secondary, href: href(s.secondary) };
    if (s.type === 'pricing')
      out.items = s.items.map((i) => ({ ...i, button: { ...i.button, href: href(i.button) } }));
    if (s.type === 'products') out.products = products.slice(0, s.limit);
    if (s.type === 'contact') out.links = avail;
    return out;
  });
  return { page, sections, botKey: bot?.public_id ?? null, shopUrl: avail.shop };
}

export async function countView(p) {
  await db('site_pages').where({ id: p.id }).increment('views', 1);
}

/** A form on the page → lead (contact, consent, speed-to-lead) through the page's lead source. */
export async function pageLead(p, ws, { values, consentText, ip }) {
  let src = p.lead_source_id
    ? await db('lead_sources').where({ id: p.lead_source_id }).first()
    : null;
  if (!src) {
    src = await createSource(ws, {
      type: 'form',
      name: `Page: ${p.title}`.slice(0, 120),
      config: { fields: ['name', 'phone', 'email', 'message'], page: p.public_id },
    });
    await db('site_pages').where({ id: p.id }).update({ lead_source_id: src.id });
  }
  const out = await intake(src, {
    raw: { ...values, page: p.title },
    consent: consentText ? { granted: true, wording: consentText } : null,
    ip,
  });
  await db('site_pages').where({ id: p.id }).increment('leads', 1);
  return out;
}
