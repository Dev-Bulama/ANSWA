/**
 * Menu import from a photo (D-223). Each photo is read by a vision model in a background job
 * (`commerce.menu.read`), then the owner reviews the dishes and imports them as products.
 * Tests swap the reader with `setMenuReader`.
 */
import { z } from 'zod';
import { db } from '../../db/knex.js';
import { AppError, notFound } from '../../lib/errors.js';
import { newPublicId } from '../../lib/ids.js';
import { logger } from '../../lib/logger.js';
import { enqueue } from '../../jobs/queue.js';
import { registerJob } from '../../jobs/registry.js';
import { getSetting } from '../platform/settings.service.js';

export const MENU_MIMES = ['image/jpeg', 'image/png', 'image/webp'];
export const MAX_MENU_BYTES = 5 * 1024 * 1024;
const MAX_ITEMS = 300;

const PROMPT =
  'This is a photo of a restaurant or food menu (or a price list). List every dish or drink with its price. ' +
  'Reply with JSON only, no prose: {"isMenu":boolean,"currency":"ISO 4217 code"|null,' +
  '"items":[{"name":string,"price":number|null (major units, e.g. 2500 or 4.50),"description":string|null,' +
  '"category":string|null (the menu section heading, e.g. "Soups"),' +
  '"sizes":[{"name":string,"price":number}] (only when one dish has several sizes or portions)}]}. ' +
  'Copy names as written (fix obvious spelling only). Do not invent dishes, prices or descriptions. ' +
  'Prices like "2.5k" mean 2500. Skip phone numbers, addresses and opening hours.';

const DEMO_MENU = {
  isMenu: true,
  currency: null,
  items: [
    {
      name: 'Jollof Rice & Chicken',
      price: 3500,
      category: 'Rice',
      description: 'Smoky party jollof with fried chicken',
    },
    { name: 'Fried Rice & Turkey', price: 4500, category: 'Rice' },
    {
      name: 'Egusi Soup',
      price: null,
      category: 'Soups',
      description: 'With pounded yam, eba or semo',
      sizes: [
        { name: 'Regular', price: 3000 },
        { name: 'Large', price: 4500 },
      ],
    },
    { name: 'Pepper Soup (Goat meat)', price: 3800, category: 'Soups' },
    { name: 'Suya (per stick)', price: 1500, category: 'Grills' },
    { name: 'Chapman', price: 1800, category: 'Drinks' },
    { name: 'Zobo', price: 800, category: 'Drinks' },
  ],
};

/** Turn whatever the model said into import items (prices in minor units). Pure: exported for tests. */
export function normaliseMenu(raw, fallbackCurrency = 'NGN') {
  const currency =
    typeof raw?.currency === 'string' && /^[A-Z]{3}$/.test(raw.currency.toUpperCase())
      ? raw.currency.toUpperCase()
      : fallbackCurrency;
  const minor = (v) => {
    const n = typeof v === 'string' ? parseMoney(v) : Number(v);
    return Number.isFinite(n) && n > 0 ? Math.round(n * 100) : null;
  };
  const clean = (v, max) =>
    typeof v === 'string' && v.trim() ? v.replace(/\s+/g, ' ').trim().slice(0, max) : null;
  const seen = new Set();
  const items = [];
  for (const it of Array.isArray(raw?.items) ? raw.items : []) {
    const name = clean(it?.name, 200);
    if (!name || seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    const sizes = (Array.isArray(it.sizes) ? it.sizes : [])
      .map((s) => ({ name: clean(s?.name, 40), price: minor(s?.price) }))
      .filter((s) => s.name && s.price)
      .filter((s, i, all) => all.findIndex((x) => x.name === s.name) === i)
      .slice(0, 20);
    const item = {
      name,
      description: clean(it.description, 1000),
      category: clean(it.category, 120),
      price:
        sizes.length > 1
          ? Math.min(...sizes.map((s) => s.price))
          : (minor(it.price) ?? sizes[0]?.price ?? 0),
      currency,
      sizes: sizes.length > 1 ? sizes : [],
    };
    items.push(item);
    if (items.length >= MAX_ITEMS) break;
  }
  return { isMenu: raw?.isMenu !== false && items.length > 0, currency, items };
}

function parseMoney(s) {
  const t = s.replace(/[^\d.,kK]/g, '');
  const k = /k$/i.test(t);
  const n = Number(t.replace(/[kK]/g, '').replace(/,/g, ''));
  return k ? n * 1000 : n;
}

/** Product input for `saveImported` (sizes become a "Size" option with variants). */
export function productInput(item) {
  const base = {
    name: item.name,
    description: item.description ?? null,
    category: item.category ?? null,
    currency: item.currency,
    price: item.price ?? 0,
    status: item.price > 0 || item.sizes?.length ? 'active' : 'draft',
  };
  if (!item.sizes?.length) return base;
  return {
    ...base,
    options: [{ name: 'Size', values: item.sizes.map((s) => s.name) }],
    variants: item.sizes.map((s) => ({ name: s.name, values: { Size: s.name }, price: s.price })),
  };
}

export const menuItemSchema = z.object({
  name: z.string().trim().min(1).max(200),
  description: z.string().trim().max(1000).nullish(),
  category: z.string().trim().max(120).nullish(),
  price: z.number().int().min(0).max(1e12),
  currency: z.string().regex(/^[A-Z]{3}$/),
  sizes: z
    .array(
      z.object({
        name: z.string().trim().min(1).max(40),
        price: z.number().int().min(1).max(1e12),
      }),
    )
    .max(20)
    .default([]),
});

let reader = readWithAi;
/** Tests swap the AI menu reader: `(ws, buffer, mime) => raw JSON | null`. */
export function setMenuReader(fn) {
  reader = fn ?? readWithAi;
}

/** Ask a vision model. Demo Mode (no AI key) returns a sample menu so the flow can be tried. */
async function readWithAi(ws, buffer, mime) {
  const { resolveChat } = await import('../ai/resolve.js');
  const { recordUsage, chatCostMicros } = await import('../ai/metering.js');
  const ai = await getSetting('ai');
  let resolved;
  try {
    resolved = await resolveChat(ws, { provider: ai.defaults.provider, model: ai.defaults.model });
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw new AppError(
      'AI_UNAVAILABLE',
      'The AI is not available right now. Please try again.',
      503,
    );
  }
  if (resolved.keySource === 'mock') return { ...DEMO_MENU, demo: true };
  const b64 = buffer.toString('base64');
  const image =
    resolved.provider === 'anthropic'
      ? { type: 'image', source: { type: 'base64', media_type: mime, data: b64 } }
      : resolved.provider === 'openai'
        ? { type: 'image_url', image_url: { url: `data:${mime};base64,${b64}`, detail: 'high' } }
        : null;
  if (!image)
    throw new AppError(
      'NO_VISION',
      'Your AI provider can’t read photos. Use OpenAI or Anthropic, or import a CSV instead.',
      422,
    );
  const out = await resolved.driver.chat({
    model: resolved.model,
    system: 'You read menus and price lists and output strict JSON.',
    messages: [
      {
        role: 'user',
        content:
          resolved.provider === 'anthropic'
            ? [image, { type: 'text', text: PROMPT }]
            : [{ type: 'text', text: PROMPT }, image],
      },
    ],
    maxTokens: 8000,
  });
  const u = out.usage ?? {};
  await recordUsage({
    workspaceId: ws.id,
    botId: null,
    kind: 'chat',
    provider: resolved.provider,
    model: resolved.model,
    input: u.input ?? 0,
    output: u.output ?? 0,
    costMicros: chatCostMicros(ai, resolved.model, u.input ?? 0, u.output ?? 0),
    keySource: resolved.keySource,
  }).catch(() => {});
  const m = String(out.text ?? '').match(/\{[\s\S]*\}/);
  if (!m) return null;
  try {
    return JSON.parse(m[0]);
  } catch {
    return null;
  }
}

/** Save one photo and queue it for reading. */
export async function startMenuRead(ws, { buffer, mime }) {
  if (!MENU_MIMES.includes(mime))
    throw new AppError('BAD_IMAGE', 'Upload a photo (JPG, PNG or WebP).', 422);
  if (!buffer?.length || buffer.length > MAX_MENU_BYTES)
    throw new AppError('BAD_IMAGE', 'The photo must be smaller than 5 MB.', 422);
  await db('menu_reads')
    .where({ workspace_id: ws.id })
    .where('created_at', '<', new Date(Date.now() - 2 * 86_400_000))
    .delete();
  const publicId = newPublicId();
  const [id] = await db('menu_reads').insert({
    public_id: publicId,
    workspace_id: ws.id,
    mime,
    image: buffer,
  });
  await enqueue(
    'commerce.menu.read',
    { id },
    { queue: 'ai', maxAttempts: 1, timeoutS: 300, workspaceId: ws.id },
  );
  return { id: publicId, status: 'pending' };
}

export async function runMenuRead(id) {
  const row = await db('menu_reads').where({ id }).first();
  if (!row || row.status !== 'pending') return;
  await db('menu_reads').where({ id }).update({ status: 'running' });
  let update;
  try {
    const ws = await db('workspaces').where({ id: row.workspace_id }).first();
    const raw = await reader(ws, row.image, row.mime);
    const menu = normaliseMenu(raw ?? {}, ws.currency ?? 'NGN');
    update = menu.isMenu
      ? { status: 'done', result: JSON.stringify({ ...menu, demo: Boolean(raw?.demo) }) }
      : {
          status: 'failed',
          error:
            'We couldn’t find dishes and prices in this photo. Take it straight on, in good light, with the whole menu in view.',
        };
  } catch (err) {
    if (!(err instanceof AppError)) logger.warn({ err: err?.message }, 'menu read failed');
    update = {
      status: 'failed',
      error:
        err instanceof AppError
          ? err.message.slice(0, 300)
          : 'Something went wrong while reading the menu. Please try again.',
    };
  }
  await db('menu_reads')
    .where({ id })
    .update({ ...update, image: null, finished_at: new Date() });
}

registerJob('commerce.menu.read', async ({ id }) => runMenuRead(id));

export async function getMenuRead(ws, publicId) {
  const row = await db('menu_reads').where({ workspace_id: ws.id, public_id: publicId }).first();
  if (!row) throw notFound('Menu photo');
  const result = row.result ? JSON.parse(row.result) : null;
  return {
    id: row.public_id,
    status: row.status,
    error: row.error ?? null,
    currency: result?.currency ?? null,
    demo: result?.demo ?? false,
    items: result?.items ?? [],
  };
}
