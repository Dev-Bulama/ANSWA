/**
 * Click-to-WhatsApp ads, set up end to end by the AI with one button (D-216).
 *
 * connectAds()   Facebook login (ads permissions) → we pick the ad account and Page ourselves.
 * oneClick()     checks, then job `ads.setup` runs every step and records it in `steps`:
 *                  promote  → what to advertise (best seller, else a product with a photo, else the business)
 *                  write    → three ad versions (AI JSON; template words when there is no AI)
 *                  picture  → the product photo, else a generated ad picture, else a branded card
 *                  audience → the business's city (Meta location key, 25 km) or its country, 18–65
 *                  launch   → campaign + ad set (lifetime budget = hard cap) + creatives + ads, then live
 * syncCampaign() job `ads.sync` (scheduler every 30 min): review status, results, tuning, alerts.
 * recordAdChat() called by the WhatsApp inbound pipeline when a chat came from an ad (referral).
 *
 * Money never passes through us: everything is created in the business's own ad account and Meta
 * bills them. The lifetime budget on the ad set is Meta's own hard cap.
 */
import sharp from 'sharp';
import { db } from '../../db/knex.js';
import { AppError, notFound } from '../../lib/errors.js';
import { encrypt, decrypt } from '../../lib/crypto.js';
import { newPublicId } from '../../lib/ids.js';
import { logger } from '../../lib/logger.js';
import { formatMoney } from '../../lib/money.js';
import { enqueue } from '../../jobs/queue.js';
import { registerJob } from '../../jobs/registry.js';
import { getSetting, getSecret } from '../platform/settings.service.js';
import { adsDriver, ADS_SCOPES, explainAdsError } from '../../adapters/ads/index.js';
import { readStored, signedUrl } from '../../adapters/storage/index.js';
import { storeUpload } from '../system/files.service.js';
import { demoAllowed } from '../messaging/channels.service.js';
import { assertWithinLimit } from '../../lib/planLimits.js';
import { effectiveLimits } from '../billing/limits.js';
import { aiText } from '../toolkit/ai.js';
import { brandKit } from '../content/brandkit.js';
import { notifyWorkspace } from '../notifications/service.js';

const PROVIDER = 'meta_ads'; // integrations row: { userToken, demo, adAccount, page, pages }
const RUNNING = ['setting_up', 'in_review', 'active', 'paused'];
export const STEPS = [
  ['promote', 'Pick what to promote'],
  ['write', 'Write the ad'],
  ['picture', 'Make the picture'],
  ['audience', 'Choose who sees it'],
  ['launch', 'Launch on Facebook and Instagram'],
];
const json = (v, d = null) => (v == null ? d : typeof v === 'string' ? JSON.parse(v) : v);
const digits = (s) => String(s ?? '').replace(/\D/g, '');

/* ---------------- settings, connection ---------------- */

export async function adsSettings() {
  return (await getSetting('ads')) ?? {};
}

/** Suggested budget for a currency (minor units), from settings `ads.dailyBudget`. */
export async function suggestedBudget(currency) {
  const cfg = await adsSettings();
  const cur = String(currency || 'NGN').toUpperCase();
  const daily = Number(cfg.dailyBudget?.[cur] ?? cfg.dailyBudget?.USD ?? 500);
  const min = Number(cfg.minDaily?.[cur] ?? cfg.minDaily?.USD ?? 100);
  const days = Number(cfg.days ?? 7);
  return { currency: cur, daily, min, days, total: daily * days };
}

async function connection(ws) {
  const row = await db('integrations').where({ workspace_id: ws.id, provider: PROVIDER }).first();
  if (!row?.credentials_enc || row.status !== 'connected') return null;
  return { row, ...json(decrypt(row.credentials_enc), {}) };
}

async function whatsappChannel(ws) {
  return db('channels')
    .where({ workspace_id: ws.id, type: 'whatsapp' })
    .whereIn('status', ['active', 'pending'])
    .orderByRaw("status = 'active' desc")
    .orderBy('id')
    .first();
}

async function runningCount(ws) {
  const r = await db('ad_campaigns')
    .where({ workspace_id: ws.id })
    .whereIn('status', RUNNING)
    .count({ n: '*' })
    .first();
  return Number(r?.n ?? 0);
}

/** Everything the WhatsApp ads page needs to show the one button (and what it will spend). */
export async function adsStatus(ws) {
  const cfg = await getSetting('messaging');
  const appSecret = await getSecret('messaging.meta.appSecret');
  const ready = Boolean(cfg.meta.appId && appSecret);
  const conn = await connection(ws);
  const channel = await whatsappChannel(ws);
  const { limits } = await effectiveLimits(ws);
  const currency = conn?.adAccount?.currency ?? ws.currency ?? 'NGN';
  return {
    available: ready,
    demo: demoAllowed(),
    login: ready
      ? {
          appId: cfg.meta.appId,
          sdkVersion: cfg.meta.sdkVersion,
          configId: cfg.meta.adsConfigId || null,
          scopes: cfg.meta.adsConfigId ? null : ADS_SCOPES,
        }
      : null,
    connected: conn
      ? {
          demo: Boolean(conn.demo),
          adAccount: conn.adAccount,
          page: conn.page ? { id: conn.page.id, name: conn.page.name } : null,
          adAccounts: conn.adAccounts ?? [],
          pages: (conn.pages ?? []).map((p) => ({ id: p.id, name: p.name })),
        }
      : null,
    whatsapp: channel
      ? { id: channel.public_id, number: channel.address ?? null, name: channel.name }
      : null,
    plan: { limit: limits.ad_campaigns ?? null, running: await runningCount(ws) },
    budget: await suggestedBudget(currency),
  };
}

/** Facebook login done: keep the token and choose the ad account and Page ourselves. */
export async function connectAds(ws, { code, accessToken, demo = false }) {
  if (demo && !demoAllowed()) throw new AppError('DEMO_OFF', 'Demo Mode is off.', 422);
  const status = await adsStatus(ws);
  if (!demo && !status.available)
    throw new AppError(
      'META_NOT_SET_UP',
      'Facebook ads aren’t set up on this platform yet. Ask the platform admin.',
      422,
    );
  if (!demo && !code && !accessToken)
    throw new AppError('META_LOGIN', 'Log in with Facebook first.', 422);
  const driver = await adsDriver({ demo, currency: ws.currency ?? 'NGN' });
  let token;
  let accounts;
  let pages;
  try {
    token = code ? await driver.exchangeCode(code) : await driver.extendToken(accessToken);
    [accounts, pages] = await Promise.all([driver.adAccounts(token), driver.pages(token)]);
  } catch (err) {
    throw new AppError('META_LOGIN_FAILED', explainAdsError(err), 422);
  }
  const active = accounts.filter((a) => a.active);
  if (!active.length)
    throw new AppError(
      'NO_AD_ACCOUNT',
      accounts.length
        ? 'Your Facebook ad account is disabled. Open Facebook Ads Manager to fix it, then connect again.'
        : 'You don’t have a Facebook ad account yet. Open Facebook Ads Manager once (it creates one), add a payment method, then connect again.',
      422,
      { cta: { label: 'Open Ads Manager', href: 'https://adsmanager.facebook.com/' } },
    );
  if (!pages.length)
    throw new AppError(
      'NO_PAGE',
      'Ads need a Facebook Page. Create one for your business, link your WhatsApp number to it, then connect again.',
      422,
    );
  const adAccount =
    active.find((a) => a.currency === String(ws.currency ?? '').toUpperCase()) ?? active[0];
  const page = await pickPage(ws, pages);
  await saveConnection(ws, { userToken: token, demo, adAccount, page, adAccounts: active, pages });
  return adsStatus(ws);
}

/** The Page already connected for Messenger/Instagram, else the one linked to our WhatsApp number. */
async function pickPage(ws, pages) {
  const social = await db('social_accounts')
    .where({ workspace_id: ws.id })
    .whereNot('status', 'disconnected')
    .pluck('page_id');
  const channel = await whatsappChannel(ws);
  const ours = digits(channel?.address);
  return (
    pages.find((p) => social.includes(p.id)) ??
    (ours ? pages.find((p) => p.whatsapp && digits(p.whatsapp).endsWith(ours.slice(-9))) : null) ??
    pages[0]
  );
}

async function saveConnection(ws, data) {
  await db('integrations')
    .insert({
      workspace_id: ws.id,
      provider: PROVIDER,
      status: 'connected',
      config: JSON.stringify({ at: new Date().toISOString(), demo: Boolean(data.demo) }),
      credentials_enc: encrypt(JSON.stringify(data)),
    })
    .onConflict(['workspace_id', 'provider'])
    .merge(['status', 'config', 'credentials_enc', 'updated_at']);
}

/** Change the ad account or Page we picked. */
export async function chooseAds(ws, { adAccountId, pageId }) {
  const conn = await connection(ws);
  if (!conn) throw new AppError('META_LOGIN', 'Connect Facebook first.', 422);
  const next = { ...conn };
  delete next.row;
  if (adAccountId) {
    const a = (conn.adAccounts ?? []).find((x) => x.id === adAccountId);
    if (!a) throw notFound('Ad account');
    next.adAccount = a;
  }
  if (pageId) {
    const p = (conn.pages ?? []).find((x) => x.id === pageId);
    if (!p) throw notFound('Page');
    next.page = p;
  }
  await saveConnection(ws, next);
  return adsStatus(ws);
}

export async function disconnectAds(ws) {
  await db('integrations')
    .where({ workspace_id: ws.id, provider: PROVIDER })
    .update({ status: 'disconnected', credentials_enc: null });
}

/* ---------------- one click ---------------- */

/**
 * Start the end-to-end setup. Everything is checked here (so the button fails fast and clearly),
 * then job `ads.setup` does the work; the page polls the campaign.
 */
export async function oneClick(ws, user, { dailyBudget, days, productId } = {}) {
  const conn = await connection(ws);
  if (!conn)
    throw new AppError('META_LOGIN', 'Connect Facebook first (one login).', 422, {
      details: { needs: 'facebook' },
    });
  const channel = await whatsappChannel(ws);
  if (!channel)
    throw new AppError(
      'NO_WHATSAPP',
      'Connect your WhatsApp number first: the ad opens a chat with it, and your AI answers.',
      422,
      { details: { needs: 'whatsapp' } },
    );
  await assertWithinLimit(ws, 'ad_campaigns', await runningCount(ws));
  const busy = await db('ad_campaigns')
    .where({ workspace_id: ws.id, status: 'setting_up' })
    .first('id');
  if (busy) throw new AppError('BUSY', 'An ad is being set up already. Give it a minute.', 409);

  const budget = await suggestedBudget(conn.adAccount.currency);
  const cfg = await adsSettings();
  const daily = dailyBudget != null ? Math.round(Number(dailyBudget)) : budget.daily;
  const runDays = days != null ? Math.round(Number(days)) : budget.days;
  if (!(daily >= budget.min))
    throw new AppError(
      'BUDGET_LOW',
      `The daily budget must be at least ${formatMoney(budget.min, budget.currency)}.`,
      422,
    );
  const maxDaily = Number(cfg.maxDaily?.[budget.currency] ?? 0);
  if (maxDaily && daily > maxDaily)
    throw new AppError(
      'BUDGET_HIGH',
      `For safety the daily budget is at most ${formatMoney(maxDaily, budget.currency)} here. Use Facebook Ads Manager for bigger budgets.`,
      422,
    );
  if (!(runDays >= 1 && runDays <= 30))
    throw new AppError('DAYS', 'Run the ad for 1 to 30 days.', 422);
  let product = null;
  if (productId) {
    product = await db('products')
      .where({ workspace_id: ws.id, public_id: String(productId), status: 'active' })
      .whereNull('deleted_at')
      .first();
    if (!product) throw notFound('Product');
  }

  const publicId = newPublicId();
  const [id] = await db('ad_campaigns').insert({
    public_id: publicId,
    workspace_id: ws.id,
    name: `WhatsApp ad · ${new Date().toISOString().slice(0, 10)}`,
    status: 'setting_up',
    demo: Boolean(conn.demo),
    product_id: product?.id ?? null,
    steps: JSON.stringify(STEPS.map(([key, label]) => ({ key, label, state: 'waiting' }))),
    currency: budget.currency,
    daily_budget: daily,
    days: runDays,
    total_budget: daily * runDays,
    ad_account_id: conn.adAccount.id,
    page_id: conn.page?.id ?? null,
    whatsapp_number: channel.address ? digits(channel.address) : null,
    created_by: user?.id ?? null,
  });
  await enqueue('ads.setup', { campaignId: id });
  return serializeCampaign(await db('ad_campaigns').where({ id }).first());
}

async function setStep(c, key, state, note = null) {
  const steps = json(c.steps, []).map((s) =>
    s.key === key ? { ...s, state, note: note ? String(note).slice(0, 300) : (s.note ?? null) } : s,
  );
  c.steps = JSON.stringify(steps);
  await db('ad_campaigns').where({ id: c.id }).update({ steps: c.steps });
}

/** Job: every step, in order; any failure stops cleanly with a plain-words reason. */
export async function runSetup(campaignId) {
  const c = await db('ad_campaigns').where({ id: campaignId }).first();
  if (!c || c.status !== 'setting_up') return;
  const ws = await db('workspaces').where({ id: c.workspace_id }).first();
  const user = c.created_by ? await db('users').where({ id: c.created_by }).first() : null;
  const conn = await connection(ws);
  let current = 'promote';
  const created = [];
  let driver;
  try {
    if (!conn) throw new Error('Facebook was disconnected. Connect it again.');
    driver = await adsDriver({ demo: Boolean(c.demo), currency: c.currency });

    await setStep(c, 'promote', 'running');
    const promo = await pickPromotion(ws, c.product_id);
    await db('ad_campaigns')
      .where({ id: c.id })
      .update({
        promote: JSON.stringify(promo.view),
        product_id: promo.product?.id ?? null,
        name: `WhatsApp ad · ${promo.view.title}`.slice(0, 191),
      });
    await setStep(c, 'promote', 'done', promo.view.title);

    current = 'write';
    await setStep(c, 'write', 'running');
    const versions = await writeAds(ws, promo);
    await setStep(c, 'write', 'done', `${versions.length} versions`);

    current = 'picture';
    await setStep(c, 'picture', 'running');
    const pic = await adPicture(ws, user, promo);
    await setStep(c, 'picture', 'done', pic.note);

    current = 'audience';
    await setStep(c, 'audience', 'running');
    const audience = await chooseAudience(ws, driver, conn.userToken);
    await db('ad_campaigns')
      .where({ id: c.id })
      .update({ audience: JSON.stringify(audience.view) });
    await setStep(c, 'audience', 'done', audience.view.label);

    current = 'launch';
    await setStep(c, 'launch', 'running');
    const token = conn.userToken;
    const account = c.ad_account_id;
    const imageHash = await driver.uploadImage(token, account, pic.buffer);
    const campaign = await driver.createCampaign(token, account, { name: c.name });
    created.push(campaign.id);
    const start = new Date(Date.now() + 10 * 60_000);
    const end = new Date(start.getTime() + c.days * 86_400_000);
    const adset = await driver.createAdSet(token, account, {
      name: `${promo.view.title} · WhatsApp`.slice(0, 200),
      campaignId: campaign.id,
      pageId: c.page_id,
      whatsappNumber: c.whatsapp_number,
      totalBudget: Number(c.total_budget),
      startTime: start,
      endTime: end,
      targeting: audience.targeting,
    });
    for (const [i, v] of versions.entries()) {
      const creative = await driver.createCreative(token, account, {
        name: `${promo.view.title} · version ${i + 1}`.slice(0, 200),
        pageId: c.page_id,
        imageHash,
        headline: v.headline,
        body: v.body,
      });
      const ad = await driver.createAd(token, account, {
        name: `${promo.view.title} · version ${i + 1}`.slice(0, 200),
        adsetId: adset.id,
        creativeId: creative.id,
      });
      await db('ad_creatives').insert({
        public_id: newPublicId(),
        workspace_id: ws.id,
        campaign_id: c.id,
        headline: v.headline,
        body: v.body,
        file_id: pic.fileId,
        image_hash: imageHash,
        meta_creative_id: creative.id,
        meta_ad_id: ad.id,
        status: 'in_review',
      });
    }
    await driver.setStatus(token, adset.id, 'ACTIVE');
    await driver.setStatus(token, campaign.id, 'ACTIVE');
    await db('ad_campaigns').where({ id: c.id }).update({
      status: 'in_review',
      meta_campaign_id: campaign.id,
      meta_adset_id: adset.id,
      starts_at: start,
      ends_at: end,
      last_error: null,
    });
    await setStep(c, 'launch', 'done', 'Facebook is reviewing your ad');
    await enqueue('ads.sync', { campaignId: c.id }, { delayMs: 5 * 60_000 });
  } catch (err) {
    const reason = current === 'launch' ? explainAdsError(err) : String(err.message);
    logger.warn({ err: err.message, campaignId: c.id, step: current }, 'ads: setup failed');
    await setStep(c, current, 'failed', reason);
    await db('ad_campaigns')
      .where({ id: c.id })
      .update({ status: 'failed', last_error: reason.slice(0, 500) });
    // Nothing half-made is left running in their ad account.
    if (driver && created.length)
      await driver.setStatus(conn.userToken, created[0], 'DELETED').catch(() => {});
  }
}

registerJob('ads.setup', ({ campaignId }) => runSetup(campaignId));

/* ---------------- the steps ---------------- */

/** Best seller of the last 90 days, else the newest product with a photo, else the business. */
export async function pickPromotion(ws, productId = null) {
  let product = productId
    ? await db('products').where({ id: productId, workspace_id: ws.id }).first()
    : null;
  let why = productId ? 'You picked it' : null;
  if (!product) {
    const best = await db('order_items')
      .join('orders', 'orders.id', 'order_items.order_id')
      .join('products', 'products.id', 'order_items.product_id')
      .where('order_items.workspace_id', ws.id)
      .where('orders.payment_status', 'paid')
      .where('orders.created_at', '>=', new Date(Date.now() - 90 * 86_400_000))
      .where('products.status', 'active')
      .whereNull('products.deleted_at')
      .groupBy('order_items.product_id')
      .orderByRaw('SUM(order_items.qty) DESC')
      .first('order_items.product_id as id');
    if (best) {
      product = await db('products').where({ id: best.id }).first();
      why = 'Your best seller in the last 3 months';
    }
  }
  if (!product) {
    const withPhoto = await db('products')
      .where({ workspace_id: ws.id, status: 'active' })
      .whereNull('deleted_at')
      .whereNotNull('images')
      .whereRaw(
        "JSON_LENGTH(images) > 0 AND (external_source IS NULL OR external_source <> 'sample')",
      )
      .orderBy('id', 'desc')
      .first();
    if (withPhoto) {
      product = withPhoto;
      why = 'Your newest product with a photo';
    }
  }
  const kit = brandKit(ws);
  if (product)
    return {
      product,
      view: {
        kind: 'product',
        title: product.name,
        price: Number(product.price) || null,
        currency: product.currency ?? ws.currency,
        why,
      },
    };
  return {
    product: null,
    view: {
      kind: 'business',
      title: ws.name,
      price: null,
      currency: ws.currency,
      why: kit.tagline || 'Your business as a whole (add products to advertise one)',
    },
  };
}

const clip = (s, n) => {
  const t = String(s ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  return t.length <= n ? t : `${t.slice(0, n - 1).replace(/\s+\S*$/, '')}…`;
};

/** Three short versions; the AI writes them from real facts, template words otherwise. */
export async function writeAds(ws, promo) {
  const st = json(ws.settings, {});
  const facts = [
    `Business: ${ws.name}${ws.industry ? ` (${String(ws.industry).replace(/_/g, ' ')})` : ''}`,
    st.city ? `City: ${st.city}` : null,
    promo.product
      ? `Advertising: ${promo.product.name}${promo.view.price ? ` at ${formatMoney(promo.view.price, promo.view.currency)}` : ''}`
      : 'Advertising: the business itself',
    promo.product?.description ? `Details: ${clip(promo.product.description, 400)}` : null,
  ]
    .filter(Boolean)
    .join('\n');
  let versions;
  try {
    const out = await aiText(ws, {
      system:
        'You write Facebook and Instagram ads whose button opens a WhatsApp chat with the business. ' +
        'Reply with JSON only: {"ads":[{"headline":"…","body":"…"}]} with exactly 3 ads, each a different angle ' +
        '(the benefit, the offer or price, trust/convenience). headline: at most 40 characters. body: 1–2 short ' +
        'sentences, at most 125 characters, ending with a reason to tap "Send WhatsApp message" now. Use ONLY the ' +
        'facts given: never invent prices, discounts, delivery promises or awards. Plain, warm, local English. ' +
        'No hashtags, at most one emoji.',
      prompt: facts,
      maxTokens: 500,
    });
    const s = String(out ?? '');
    const parsed = JSON.parse(s.slice(s.indexOf('{'), s.lastIndexOf('}') + 1));
    versions = (parsed.ads ?? [])
      .map((a) => ({ headline: clip(a.headline, 40), body: clip(a.body, 125) }))
      .filter((a) => a.headline && a.body)
      .slice(0, 3);
  } catch {
    versions = null;
  }
  if (versions?.length) return versions;
  const name = promo.product ? promo.product.name : ws.name;
  const price = promo.view.price ? ` ${formatMoney(promo.view.price, promo.view.currency)}.` : '';
  return [
    {
      headline: clip(name, 40),
      body: clip(`${name}${price} Chat with us on WhatsApp and order in minutes.`, 125),
    },
    {
      headline: clip(`Order ${name} today`, 40),
      body: clip(`Questions about ${name}? Tap the button: we reply on WhatsApp right away.`, 125),
    },
    {
      headline: clip(`${ws.name} on WhatsApp`, 40),
      body: clip(`Fast replies, easy payment. Send us a WhatsApp message to get ${name}.`, 125),
    },
  ];
}

async function productPhoto(product) {
  const ref = (json(product?.images) ?? [])[0];
  if (!ref) return null;
  if (ref.storageKey) return readStored(ref.storageKey);
  if (ref.fileId) {
    const f = await db('files').where({ public_id: ref.fileId }).first();
    if (f) return readStored(f.storage_key, f.driver);
  }
  return null;
}

/** 1080×1080 JPEG: the product photo on a clean square, a generated ad picture, or a branded card. */
export async function adPicture(ws, user, promo) {
  const kit = brandKit(ws);
  const square = (buf) =>
    sharp(buf)
      .resize(1080, 1080, { fit: 'contain', background: '#ffffff' })
      .flatten({ background: '#ffffff' })
      .jpeg({ quality: 88 })
      .toBuffer();
  let buffer = null;
  let note = null;
  const photo = promo.product ? await productPhoto(promo.product).catch(() => null) : null;
  if (photo) {
    buffer = await square(photo).catch(() => null);
    note = 'Your product photo';
  }
  if (!buffer && (await adsSettings()).generatePictures !== false) {
    try {
      const { generateImages } = await import('../content/images.js');
      const [item] = await generateImages(ws, user, {
        prompt: `Advert for ${promo.view.title} from ${ws.name}${promo.product?.description ? `: ${clip(promo.product.description, 200)}` : ''}. Invite people to chat on WhatsApp.`,
        preset: 'ad_creative',
        format: '1:1',
        n: 1,
      });
      const f = item ? await db('files').where({ id: item.file_id }).first() : null;
      const data = f ? await readStored(f.storage_key, f.driver) : null;
      if (data) {
        buffer = await square(data);
        note = 'Made by Content Studio';
      }
    } catch (err) {
      logger.info({ err: err.message, workspaceId: ws.id }, 'ads: picture generation skipped');
    }
  }
  if (!buffer) {
    const esc = (s) => String(s).replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
    const color = /^#[0-9a-f]{6}$/i.test(kit.colors?.[0] ?? '') ? kit.colors[0] : '#4f46e5';
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1080"><rect width="1080" height="1080" fill="${color}"/><text x="540" y="470" font-family="sans-serif" font-size="84" font-weight="700" fill="#fff" text-anchor="middle">${esc(clip(promo.view.title, 22))}</text><text x="540" y="580" font-family="sans-serif" font-size="46" fill="#fff" text-anchor="middle">${esc(clip(ws.name, 34))}</text><rect x="290" y="700" width="500" height="110" rx="55" fill="#25D366"/><text x="540" y="772" font-family="sans-serif" font-size="44" font-weight="700" fill="#fff" text-anchor="middle">Chat on WhatsApp</text></svg>`;
    buffer = await sharp(Buffer.from(svg)).jpeg({ quality: 90 }).toBuffer();
    note = 'A simple card in your brand colour';
  }
  const stored = await storeUpload({
    buffer,
    filename: 'whatsapp-ad.jpg',
    allowed: ['image/jpeg'],
    maxBytes: 10 * 1024 * 1024,
    workspaceId: ws.id,
    purpose: 'ads:image',
  });
  const fileId = (await db('files').where({ public_id: stored.id }).first('id')).id;
  return { buffer, fileId, note };
}

/** The business's city within 25 km when Meta knows it, else the whole country. Ages 18–65. */
export async function chooseAudience(ws, driver, token) {
  const cfg = await adsSettings();
  const kit = brandKit(ws);
  const st = json(ws.settings, {});
  const country = String(ws.country ?? 'NG').toUpperCase();
  const place = String(kit.location || st.city || '')
    .split(/[,·]/)
    .map((s) => s.trim())
    .filter(Boolean)
    .pop();
  const radiusKm = Number(cfg.radiusKm ?? 25);
  let city = null;
  if (place) city = await driver.findCity(token, { q: place, country }).catch(() => null);
  const geo = city
    ? { cities: [{ key: city.key, radius: radiusKm, distance_unit: 'kilometer' }] }
    : { countries: [country] };
  return {
    targeting: {
      geo_locations: geo,
      age_min: 18,
      age_max: 65,
      targeting_automation: { advantage_audience: 1 },
    },
    view: {
      place: city?.name ?? null,
      country,
      radiusKm: city ? radiusKm : null,
      ageMin: 18,
      ageMax: 65,
      label: city
        ? `${city.name} and ${radiusKm} km around, ages 18–65`
        : `All of ${country}, ages 18–65`,
    },
  };
}

/* ---------------- results, tuning, alerts ---------------- */

const STATE = {
  ACTIVE: 'active',
  PENDING_REVIEW: 'in_review',
  IN_PROCESS: 'in_review',
  PREAPPROVED: 'in_review',
  DISAPPROVED: 'rejected',
  WITH_ISSUES: 'rejected',
  PAUSED: 'paused',
  CAMPAIGN_PAUSED: 'paused',
  ADSET_PAUSED: 'paused',
  ARCHIVED: 'paused',
  DELETED: 'paused',
};

async function notifyOnce(c, key, payload) {
  const done = json(c.notified, {});
  if (done[key]) return;
  done[key] = new Date().toISOString();
  c.notified = JSON.stringify(done);
  await db('ad_campaigns').where({ id: c.id }).update({ notified: c.notified });
  const ws = await db('workspaces').where({ id: c.workspace_id }).first('public_id');
  await notifyWorkspace(c.workspace_id, ['owner', 'admin'], {
    type: 'campaign',
    link: `/app/w/${ws.public_id}/campaigns/whatsapp-ads?ad=${c.public_id}`,
    ...payload,
  }).catch(() => {});
}

/** Pull review status and results from Meta, tune, and tell the owner what changed. */
export async function syncCampaign(campaignId) {
  const c = await db('ad_campaigns').where({ id: campaignId }).first();
  if (!c || !['in_review', 'active', 'paused'].includes(c.status) || !c.meta_adset_id) return;
  const ws = await db('workspaces').where({ id: c.workspace_id }).first();
  const conn = await connection(ws);
  if (!conn) {
    await db('ad_campaigns')
      .where({ id: c.id })
      .update({ last_error: 'Facebook was disconnected, so results can’t be updated.' });
    return;
  }
  const driver = await adsDriver({ demo: Boolean(c.demo), currency: c.currency });
  const creatives = await db('ad_creatives').where({ campaign_id: c.id });
  const adIds = creatives.map((x) => x.meta_ad_id).filter(Boolean);
  try {
    const [state, rows] = await Promise.all([
      driver.adsState(conn.userToken, adIds),
      driver.insights(conn.userToken, c.meta_adset_id, { currency: c.currency, adIds }),
    ]);
    const byAd = Object.fromEntries(rows.map((r) => [r.adId, r]));
    for (const x of creatives) {
      const s = state[x.meta_ad_id];
      const r = byAd[x.meta_ad_id];
      const patch = {};
      if (s && x.status !== 'paused') patch.status = STATE[s.status] ?? x.status;
      if (s?.note) patch.review_note = s.note;
      if (r)
        Object.assign(patch, {
          spend: r.spend,
          impressions: r.impressions,
          clicks: r.clicks,
          conversations: r.conversations,
        });
      if (Object.keys(patch).length) {
        await db('ad_creatives').where({ id: x.id }).update(patch);
        Object.assign(x, patch);
      }
    }
    const sum = (k) => creatives.reduce((n, x) => n + Number(x[k] ?? 0), 0);
    const patch = {
      spend: sum('spend'),
      impressions: sum('impressions'),
      clicks: sum('clicks'),
      conversations: sum('conversations'),
      last_synced_at: new Date(),
      last_error: null,
    };
    const statuses = creatives.map((x) => x.status);
    let next = c.status;
    if (c.status !== 'paused') {
      if (statuses.includes('active')) next = 'active';
      else if (statuses.length && statuses.every((s) => s === 'rejected')) next = 'rejected';
    }
    if ((c.ends_at && new Date(c.ends_at) < new Date()) || patch.spend >= Number(c.total_budget))
      next = 'finished';
    patch.status = next;
    if (next === 'rejected')
      patch.review_note = creatives.map((x) => x.review_note).filter(Boolean)[0] ?? null;
    await db('ad_campaigns').where({ id: c.id }).update(patch);
    Object.assign(c, patch);

    const money = (v) => formatMoney(v, c.currency);
    if (next === 'active')
      await notifyOnce(c, 'approved', {
        title: 'Your WhatsApp ad is live',
        body: `Facebook approved “${c.name}”. Chats from it go straight to your AI.`,
      });
    if (next === 'rejected')
      await notifyOnce(c, 'rejected', {
        title: 'Facebook didn’t approve your WhatsApp ad',
        body: c.review_note ?? 'Open the ad to see why and try again with different words.',
      });
    if (next === 'finished') {
      const r = await campaignResults(c);
      await notifyOnce(c, 'finished', {
        title: 'Your WhatsApp ad has finished',
        body: `Spent ${money(c.spend)} · ${r.chats} chats · ${r.orders} orders · ${money(r.revenue)} in sales.`,
      });
    }
    if (next === 'active') await optimise(c, creatives, driver, conn.userToken);
  } catch (err) {
    await db('ad_campaigns')
      .where({ id: c.id })
      .update({ last_error: explainAdsError(err).slice(0, 500), last_synced_at: new Date() });
  }
}

/**
 * Tuning: once a third of the budget is spent, pause a version that costs far more per chat than
 * the best one (or brought no chats at all). One version always stays on.
 */
export async function optimise(c, creatives, driver, token) {
  const cfg = await adsSettings();
  if (cfg.autoOptimise === false) return [];
  if (Number(c.spend) < Number(c.total_budget) * Number(cfg.optimiseAfterShare ?? 0.3)) return [];
  const live = creatives.filter((x) => x.status === 'active');
  if (live.length < 2) return [];
  const cost = (x) => (x.conversations ? Number(x.spend) / x.conversations : Infinity);
  const best = Math.min(...live.map(cost));
  const factor = Number(cfg.pauseCostFactor ?? 2.5);
  const fair = Number(c.total_budget) / Math.max(1, creatives.length) / 3;
  const paused = [];
  for (const x of [...live].sort((a, b) => cost(b) - cost(a))) {
    if (live.length - paused.length <= 1) break;
    const worse = Number.isFinite(best) ? cost(x) > best * factor : false;
    const nothing = !x.conversations && Number(x.spend) >= fair;
    if (!(worse || nothing)) continue;
    await driver.setStatus(token, x.meta_ad_id, 'PAUSED');
    const why = nothing
      ? 'Paused: spent its share without bringing a chat.'
      : `Paused: a chat cost ${formatMoney(Math.round(cost(x)), c.currency)}, more than ${factor}× your best version.`;
    await db('ad_creatives').where({ id: x.id }).update({ status: 'paused', paused_reason: why });
    paused.push(x.public_id);
  }
  return paused;
}

registerJob('ads.sync', async ({ campaignId } = {}) => {
  if (campaignId) return syncCampaign(campaignId);
  const ids = await db('ad_campaigns')
    .whereIn('status', ['in_review', 'active'])
    .orWhere((q) =>
      q.where('status', 'paused').where('updated_at', '>=', new Date(Date.now() - 86_400_000)),
    )
    .pluck('id');
  for (const id of ids)
    await syncCampaign(id).catch((err) =>
      logger.warn({ err: err.message, campaignId: id }, 'ads: sync failed'),
    );
});

/* ---------------- chats and sales from ads ---------------- */

/**
 * A WhatsApp chat came from an ad (Meta's `referral` on the first message). Remember who, from which
 * ad, so orders can be credited to it. Ads made elsewhere (Ads Manager) are recorded too.
 */
export async function recordAdChat(channel, contact, conv, referral) {
  if (!referral?.sourceId || referral.sourceType !== 'ad') return null;
  const creative = await db('ad_creatives')
    .where({ workspace_id: channel.workspace_id, meta_ad_id: String(referral.sourceId) })
    .first('id', 'campaign_id');
  await db.raw(
    `INSERT IGNORE INTO ad_leads (workspace_id, campaign_id, creative_id, contact_id, conversation_id, source_id, headline, click_id)
     VALUES (?,?,?,?,?,?,?,?)`,
    [
      channel.workspace_id,
      creative?.campaign_id ?? null,
      creative?.id ?? null,
      contact.id,
      conv?.id ?? null,
      String(referral.sourceId).slice(0, 64),
      referral.headline ? String(referral.headline).slice(0, 200) : null,
      referral.clickId ? String(referral.clickId).slice(0, 255) : null,
    ],
  );
  await db.raw('INSERT IGNORE INTO tags (public_id, workspace_id, name, color) VALUES (?,?,?,?)', [
    newPublicId(),
    channel.workspace_id,
    'WhatsApp ad',
    'green',
  ]);
  const tag = await db('tags')
    .where({ workspace_id: channel.workspace_id, name: 'WhatsApp ad' })
    .first('id');
  if (tag)
    await db.raw(
      'INSERT IGNORE INTO contact_tags (workspace_id, contact_id, tag_id) VALUES (?,?,?)',
      [channel.workspace_id, contact.id, tag.id],
    );
  return creative ?? { campaign_id: null };
}

/** What the AI is told about the ad, so its first reply follows on from it. */
export function adNote(referral) {
  if (!referral || referral.sourceType !== 'ad') return '';
  const what = [referral.headline, referral.body].filter(Boolean).join(' — ');
  return `\n\n[This customer tapped the business's Facebook/Instagram ad${what ? `: "${clip(what, 300)}"` : ''}. Greet them warmly and help them with what the ad offers.]`;
}

/** Chats (ours), orders and paid sales from people who came from this campaign (30-day window). */
export async function campaignResults(c) {
  const chats = await db('ad_leads').where({ campaign_id: c.id }).count({ n: '*' }).first();
  const sales = await db('orders')
    .where('orders.workspace_id', c.workspace_id)
    .where('orders.payment_status', 'paid')
    .whereExists(
      db('ad_leads')
        .where('ad_leads.campaign_id', c.id)
        .whereRaw('ad_leads.contact_id = orders.contact_id')
        .whereRaw('orders.created_at >= ad_leads.created_at')
        .whereRaw('orders.created_at <= DATE_ADD(ad_leads.created_at, INTERVAL 30 DAY)')
        .select(db.raw('1')),
    )
    .count({ n: '*' })
    .sum({ total: 'orders.total' })
    .first();
  return {
    chats: Number(chats?.n ?? 0),
    orders: Number(sales?.n ?? 0),
    revenue: Number(sales?.total ?? 0),
  };
}

/* ---------------- list, detail, actions ---------------- */

export function serializeCampaign(c, extra = {}) {
  return {
    id: c.public_id,
    name: c.name,
    status: c.status,
    demo: Boolean(c.demo),
    promote: json(c.promote),
    audience: json(c.audience),
    steps: json(c.steps, []),
    currency: c.currency,
    dailyBudget: Number(c.daily_budget),
    days: c.days,
    totalBudget: Number(c.total_budget),
    spend: Number(c.spend),
    impressions: c.impressions,
    clicks: c.clicks,
    conversations: c.conversations,
    startsAt: c.starts_at,
    endsAt: c.ends_at,
    lastSyncedAt: c.last_synced_at,
    lastError: c.last_error,
    reviewNote: c.review_note,
    createdAt: c.created_at,
    ...extra,
  };
}

export async function listCampaigns(ws) {
  const rows = await db('ad_campaigns')
    .where({ workspace_id: ws.id })
    .orderBy('id', 'desc')
    .limit(50);
  const out = [];
  for (const c of rows) {
    const r = await campaignResults(c);
    out.push(serializeCampaign(c, { results: withRates(c, r) }));
  }
  return out;
}

function withRates(c, r) {
  const chats = Math.max(r.chats, Number(c.conversations));
  return {
    ...r,
    chats,
    costPerChat: chats ? Math.round(Number(c.spend) / chats) : null,
    returnOnSpend: Number(c.spend) ? Math.round((r.revenue / Number(c.spend)) * 10) / 10 : null,
  };
}

export async function campaignFor(ws, publicId) {
  const c = await db('ad_campaigns')
    .where({ workspace_id: ws.id, public_id: String(publicId) })
    .first();
  if (!c) throw notFound('Ad');
  return c;
}

export async function campaignDetail(ws, publicId) {
  const c = await campaignFor(ws, publicId);
  const creatives = await db('ad_creatives')
    .leftJoin('files', 'files.id', 'ad_creatives.file_id')
    .where('ad_creatives.campaign_id', c.id)
    .orderBy('ad_creatives.id')
    .select('ad_creatives.*', 'files.storage_key');
  const leads = await db('ad_leads')
    .where({ campaign_id: c.id })
    .select('creative_id')
    .count({ n: '*' })
    .groupBy('creative_id');
  const chatsBy = Object.fromEntries(leads.map((l) => [l.creative_id, Number(l.n)]));
  return serializeCampaign(c, {
    results: withRates(c, await campaignResults(c)),
    versions: creatives.map((x) => ({
      id: x.public_id,
      headline: x.headline,
      body: x.body,
      image: x.storage_key ? signedUrl(x.storage_key, 3600) : null,
      status: x.status,
      pausedReason: x.paused_reason,
      reviewNote: x.review_note,
      spend: Number(x.spend),
      impressions: x.impressions,
      clicks: x.clicks,
      conversations: Math.max(x.conversations, chatsBy[x.id] ?? 0),
    })),
  });
}

export async function campaignAction(ws, publicId, action) {
  const c = await campaignFor(ws, publicId);
  const conn = await connection(ws);
  if (!conn) throw new AppError('META_LOGIN', 'Connect Facebook again first.', 422);
  const driver = await adsDriver({ demo: Boolean(c.demo), currency: c.currency });
  const allowed = {
    pause: ['in_review', 'active'],
    resume: ['paused'],
    stop: ['in_review', 'active', 'paused'],
  };
  if (!allowed[action]?.includes(c.status))
    throw new AppError('BAD_STATE', 'That can’t be done to this ad right now.', 409);
  try {
    if (action === 'resume') {
      await assertWithinLimit(ws, 'ad_campaigns', (await runningCount(ws)) - 1);
      await driver.setStatus(conn.userToken, c.meta_campaign_id, 'ACTIVE');
    } else await driver.setStatus(conn.userToken, c.meta_campaign_id, 'PAUSED');
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw new AppError('META_ERROR', explainAdsError(err), 422);
  }
  const status = action === 'resume' ? 'active' : action === 'pause' ? 'paused' : 'finished';
  await db('ad_campaigns').where({ id: c.id }).update({ status });
  return campaignDetail(ws, publicId);
}
