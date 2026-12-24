/**
 * "Set up my store with AI" (D-198). The hosted shop (/s/:slug) becomes the business's online store:
 * its own name, logo, tagline and colour, written by the AI from the business profile and products when
 * the owner leaves them empty. Setting it up puts every active product on the store; products added
 * later wait until the owner presses "Sync" (or go straight on with `autoSync`). Ready to share as the
 * link for Google Ads, Instagram bios and WhatsApp.
 */
import { db } from '../../db/knex.js';
import { AppError } from '../../lib/errors.js';
import { env } from '../../config/env.js';
import { scoped } from '../../lib/tenantRepo.js';
import { signedUrl } from '../../adapters/storage/index.js';
import { storeUpload, IMAGE_TYPES } from '../system/files.service.js';
import { aiText } from '../toolkit/ai.js';
import { commerceSettings, saveSettings } from './settings.js';

const now = () => new Date();
const json = (v) => (typeof v === 'string' ? JSON.parse(v) : (v ?? {}));
const active = (ws) =>
  db('products').where({ workspace_id: ws.id, status: 'active' }).whereNull('deleted_at');

export const storeUrl = (ws) => `${env.APP_URL.replace(/\/$/, '')}/s/${ws.slug}`;
export const logoUrl = (store) => (store?.logoKey ? signedUrl(store.logoKey, 7 * 86400) : null);

/**
 * The assistant that chats on the store: the one the owner picked, none, or (by default, and when the
 * picked one was deleted) the workspace's first assistant.
 */
export async function storeBot(ws, store = commerceSettings(ws).store) {
  if (store.botId === 'none') return null;
  const bots = db('bots').where({ workspace_id: ws.id }).whereNull('deleted_at');
  const picked = store.botId ? await bots.clone().where({ public_id: store.botId }).first() : null;
  return picked ?? (await bots.clone().orderBy('id').first());
}

/** Only this workspace's own assistants (or 'none' / null) can be put on its store. */
export async function checkBotId(ws, botId) {
  if (botId == null || botId === 'none') return;
  const ok = await db('bots')
    .where({ workspace_id: ws.id, public_id: botId })
    .whereNull('deleted_at')
    .first('id');
  if (!ok)
    throw new AppError('VALIDATION_FAILED', 'Choose one of your assistants', 422, {
      details: { fields: { botId: 'Choose one of your assistants' } },
    });
}

/** What the dashboard card shows. */
export async function storeStatus(ws) {
  const store = commerceSettings(ws).store;
  const setup = Boolean(store.setupAt);
  const total = Number((await active(ws).count({ n: '*' }).first()).n);
  const waitingRows = setup
    ? await active(ws).whereNull('store_listed_at').orderBy('id', 'desc').limit(10).select('name')
    : [];
  const waiting = setup
    ? Number((await active(ws).whereNull('store_listed_at').count({ n: '*' }).first()).n)
    : 0;
  return {
    setup,
    name: store.name || ws.name,
    tagline: store.tagline,
    about: store.about,
    color: store.color,
    logoUrl: logoUrl(store),
    autoSync: Boolean(store.autoSync),
    botId: store.botId ?? null,
    bot: setup
      ? ((b) => (b ? { id: b.public_id, name: b.name } : null))(await storeBot(ws, store))
      : null,
    offline: Boolean(store.offline),
    setupAt: store.setupAt,
    url: storeUrl(ws),
    products: total,
    listed: setup ? total - waiting : total,
    waiting,
    waitingNames: waitingRows.map((r) => r.name),
  };
}

/** Put every active product that isn't on the store yet on it. Returns how many were added. */
export async function syncStore(ws) {
  return active(ws).whereNull('store_listed_at').update({ store_listed_at: now() });
}

/** Called when a product is created: straight onto the store when the owner chose auto-sync. */
export function listedAtFor(ws) {
  const store = commerceSettings(ws).store;
  return store.setupAt && store.autoSync ? now() : null;
}

const SYSTEM = `You set up an online store for a small business. Answer only with JSON:
{"name": "store name (max 60 chars, usually the business name)", "tagline": "one short line that says what they sell and why buy here (max 120 chars)", "about": "two or three friendly sentences for the top of the store (max 400 chars)", "color": "#rrggbb brand colour that suits the business"}
Use only facts given. No prices, no made-up awards, delivery promises or discounts.`;

function templateCopy(ws, names, categories = []) {
  const list = (categories.length ? categories : names).slice(0, 3);
  const sample = list.length > 1 ? `${list.slice(0, -1).join(', ')} and ${list.at(-1)}` : list[0];
  return {
    name: ws.name,
    tagline: sample ? `${sample}, from ${ws.name}` : `Shop online with ${ws.name}`,
    about: `Welcome to ${ws.name}. Browse our products, add what you like to your cart and pay securely online. Questions? Chat with us any time.`,
  };
}

/** The AI's name / tagline / about / colour (template when there's no AI). */
export async function draftStore(ws, { instructions = '' } = {}) {
  const names = (await active(ws).orderBy('id', 'desc').limit(30).select('name')).map(
    (r) => r.name,
  );
  const categories = (
    await db('product_categories')
      .where({ workspace_id: ws.id })
      .orderBy('id')
      .limit(5)
      .select('name')
  ).map((r) => r.name);
  const fallback = templateCopy(ws, names, categories);
  const profile = json(ws.onboarding)?.profile ?? json(ws.settings)?.profile ?? {};
  const out = await aiText(ws, {
    system: SYSTEM,
    prompt: [
      `Business: ${ws.name}`,
      ws.industry && `Industry: ${String(ws.industry).replace(/_/g, ' ')}`,
      profile.description && `About: ${String(profile.description).slice(0, 600)}`,
      names.length && `Products: ${names.join(', ')}`,
      instructions && `The owner says: ${String(instructions).slice(0, 500)}`,
    ]
      .filter(Boolean)
      .join('\n'),
    maxTokens: 400,
  }).catch(() => null);
  let ai = null;
  try {
    const m = String(out ?? '').match(/\{[\s\S]*\}/);
    ai = m ? JSON.parse(m[0]) : null;
  } catch {
    // keep the template
  }
  const clip = (v, n) =>
    String(v ?? '')
      .trim()
      .slice(0, n);
  return {
    name: clip(ai?.name, 80) || fallback.name,
    tagline: clip(ai?.tagline, 160) || fallback.tagline,
    about: clip(ai?.about, 600) || fallback.about,
    color: /^#[0-9a-fA-F]{6}$/.test(ai?.color ?? '') ? ai.color : null,
    builtWith: ai ? 'ai' : 'template',
  };
}

/**
 * Set the store up (or redo it): fields the owner typed win, the AI fills the rest; turns the shop
 * on and puts every active product on the store.
 */
export async function setupStore(ws, input = {}) {
  await checkBotId(ws, input.botId);
  const draft = await draftStore(ws, { instructions: input.instructions });
  const cur = commerceSettings(ws).store;
  const pick = (k) => (input[k] ?? '').trim?.() || draft[k] || cur[k];
  await saveSettings(ws, 'commerce', {
    enabled: true,
    shopEnabled: true,
    store: {
      name: pick('name'),
      tagline: pick('tagline'),
      about: pick('about'),
      color: input.color || cur.color || draft.color || null,
      autoSync: input.autoSync ?? cur.autoSync ?? false,
      botId: input.botId !== undefined ? input.botId : (cur.botId ?? null),
      offline: false,
      setupAt: cur.setupAt ?? now().toISOString(),
    },
  });
  const added = await syncStore(ws);
  const fresh = await db('workspaces').where({ id: ws.id }).first();
  return { ...(await storeStatus(fresh)), added, builtWith: draft.builtWith };
}

export async function uploadStoreLogo(ws, user, { buffer, filename }) {
  const stored = await storeUpload({
    buffer,
    filename: filename || 'logo',
    allowed: IMAGE_TYPES.filter((t) => t !== 'image/x-icon'),
    maxBytes: 3 * 1024 * 1024,
    workspaceId: ws.id,
    userId: user?.id ?? null,
    purpose: 'store:logo',
    visibility: 'public',
  });
  const f = await scoped(db, ws.id)
    .table('files')
    .where({ public_id: stored.id })
    .first('storage_key');
  await saveSettings(ws, 'commerce', { store: { logoKey: f.storage_key } });
  return storeStatus(await db('workspaces').where({ id: ws.id }).first());
}

/** Change store details; the assistant must be one of this workspace's own. */
export async function updateStore(ws, patch) {
  if (patch.botId !== undefined) await checkBotId(ws, patch.botId);
  await saveSettings(ws, 'commerce', { store: patch });
  return storeStatus(await db('workspaces').where({ id: ws.id }).first());
}

/**
 * Delete the store: name, logo, welcome text, assistant choice and the product listing go. Products stay
 * in the catalogue, and the shop link goes back to the plain shop (chat checkouts keep working).
 */
export async function deleteStore(ws) {
  await saveSettings(ws, 'commerce', {
    store: {
      name: '',
      tagline: '',
      about: '',
      logoKey: null,
      color: null,
      setupAt: null,
      autoSync: false,
      botId: null,
      offline: false,
    },
  });
  await db('products').where({ workspace_id: ws.id }).update({ store_listed_at: null });
  return storeStatus(await db('workspaces').where({ id: ws.id }).first());
}
