/**
 * Image generation: presets and formats, Brand Kit in the prompt, crop to the
 * exact aspect ratio, server-side text overlay (sharp + bundled fonts, since
 * models garble text), logo stamp, variations, edits, credits.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { db } from '../../db/knex.js';
import { env } from '../../config/env.js';
import { AppError } from '../../lib/errors.js';
import { newPublicId } from '../../lib/ids.js';
import { getSetting } from '../platform/settings.service.js';
import { storeUpload } from '../system/files.service.js';
import { resolveStorage } from '../../adapters/storage/index.js';
import {
  getImageOverride,
  mockImageDriver,
  openaiImageDriver,
} from '../../adapters/images/index.js';
import { workspaceKey, platformKey } from '../ai/resolve.js';
import { globalKeyStatus, bump, counter, monthKey, recordUsage } from '../ai/metering.js';
import { planLimits } from '../../lib/planLimits.js';
import { brandKit, FONTS } from './brandkit.js';
import { checkPrompt } from './safety.js';

const json = (v) => (typeof v === 'string' ? JSON.parse(v) : (v ?? null));
const FONT_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../assets/fonts',
);

export const PRESETS = {
  product_shot: {
    label: 'Product shot',
    hint: 'clean commercial product photography, soft studio light, simple background',
  },
  social_post: {
    label: 'Social post',
    hint: 'eye-catching social media image, vibrant, scroll-stopping composition',
  },
  flyer: {
    label: 'Flyer / promo banner',
    hint: 'promotional banner composition with generous empty space for a headline',
  },
  ad_creative: {
    label: 'Ad creative',
    hint: 'high-converting advertising visual, clear focal point, room for text',
  },
  whatsapp_status: {
    label: 'WhatsApp status',
    hint: 'vertical mobile story image, bold and simple, room for a short headline',
  },
  blog_header: { label: 'Blog header', hint: 'wide editorial header image, calm and uncluttered' },
};
export const STYLES = {
  photo: 'photorealistic',
  studio: 'studio photography, seamless backdrop',
  lifestyle: 'natural lifestyle photography, warm daylight',
  flat: 'flat vector illustration',
  '3d': 'soft 3D render',
  watercolor: 'watercolour illustration',
  minimal: 'minimalist, lots of negative space',
  bold: 'bold graphic design, strong colour blocks',
};
export const FORMATS = { '1:1': [1, 1], '4:5': [4, 5], '9:16': [9, 16], '16:9': [16, 9] };

/** Which driver makes images for this workspace: own OpenAI key → platform key (if allowed) → demo. */
export async function imageDriver(ws) {
  const override = getImageOverride();
  if (override) return { driver: override(ws), keySource: 'test' };
  const cfg = await getSetting('content');
  const ai = await getSetting('ai');
  const base = ai.providers.openai?.baseUrl;
  if (env.DEMO_MODE !== 'on') {
    const own = await workspaceKey(ws.id, 'openai');
    if (own)
      return {
        driver: openaiImageDriver({
          apiKey: own,
          baseUrl: base,
          model: cfg.imageModel,
          quality: cfg.imageQuality,
        }),
        keySource: 'own',
      };
    const platform = await platformKey('openai');
    if (platform && cfg.allowGlobalImages && (await globalKeyStatus(ws)).allowed)
      return {
        driver: openaiImageDriver({
          apiKey: platform,
          baseUrl: base,
          model: cfg.imageModel,
          quality: cfg.imageQuality,
        }),
        keySource: 'global',
      };
    if (platform || env.DEMO_MODE === 'off')
      throw new AppError(
        'NEEDS_OPENAI',
        'Add an OpenAI key in Settings → AI keys to generate images.',
        402,
        { cta: ['ai_keys'] },
      );
  }
  return { driver: mockImageDriver(), keySource: 'mock' };
}

/** Monthly image credits from the plan (`image_credits`). */
export async function credits(ws) {
  const { limits } = await planLimits(ws);
  const used = await counter(ws.id, monthKey(), 'image_credits');
  return {
    used,
    limit: limits.image_credits ?? null,
    left: limits.image_credits == null ? null : Math.max(0, limits.image_credits - used),
  };
}
async function spend(ws, n) {
  const c = await credits(ws);
  if (c.limit != null && c.used + n > c.limit)
    throw new AppError(
      'PLAN_LIMIT',
      `You’ve used ${c.used} of ${c.limit} image credits this month. Upgrade for more, or wait until next month.`,
      402,
      { cta: ['upgrade'], details: { limit: 'image_credits', ...c } },
    );
  await bump(ws.id, monthKey(), 'image_credits', n);
}

function buildPrompt({ prompt, preset, style, kit, overlay, ws }) {
  const parts = [prompt.trim()];
  if (PRESETS[preset]) parts.push(PRESETS[preset].hint);
  if (STYLES[style]) parts.push(`Style: ${STYLES[style]}`);
  parts.push(`Brand colours ${kit.colors.join(', ')}; mood: ${kit.tone}. For ${ws.name}.`);
  // Typography is added afterwards, so ask for an image without words.
  parts.push(
    overlay?.headline
      ? 'Do not include any text, letters or logos; leave clear space for a headline.'
      : 'Do not include any text, letters or logos.',
  );
  return parts.join('. ');
}

const esc = (s) =>
  String(s ?? '').replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);

/** Crop to the format, then draw the overlay (scrim + headline + subline) and the logo. */
export async function compose(buffer, { format, overlay, kit, logo }) {
  const [rw, rh] = FORMATS[format] ?? [1, 1];
  const meta = await sharp(buffer).metadata();
  const scale = Math.min(meta.width / rw, meta.height / rh);
  const W = Math.round(rw * scale);
  const H = Math.round(rh * scale);
  let img = sharp(buffer).resize(W, H, { fit: 'cover', position: 'attention' });
  const layers = [];
  const pad = Math.round(Math.min(W, H) * 0.06);
  if (overlay?.headline) {
    const font = FONTS[overlay.font ?? kit.font] ?? FONTS.inter;
    const top = overlay.position === 'top';
    const centre = overlay.position === 'center';
    const color = overlay.color ?? '#ffffff';
    // Wide images are shown small in feeds, so their text is a little larger.
    const wide = W / H > 1.4 ? 1.35 : 1;
    const size = Math.round(Math.min(W, H) * (overlay.headline.length > 30 ? 0.065 : 0.085) * wide);
    const head = await sharp({
      text: {
        text: `<span foreground="${color}">${esc(overlay.headline)}</span>`,
        font: `${font.family} Bold ${size}`,
        fontfile: path.join(FONT_DIR, font.bold),
        width: W - pad * 2,
        rgba: true,
        wrap: 'word',
        align: centre ? 'centre' : 'left',
      },
    })
      .png()
      .toBuffer({ resolveWithObject: true });
    let sub = null;
    if (overlay.sub)
      sub = await sharp({
        text: {
          text: `<span foreground="${color}">${esc(overlay.sub)}</span>`,
          font: `${font.family} ${Math.round(size * 0.45)}`,
          fontfile: path.join(FONT_DIR, font.regular),
          width: W - pad * 2,
          rgba: true,
          wrap: 'word',
          align: centre ? 'centre' : 'left',
        },
      })
        .png()
        .toBuffer({ resolveWithObject: true });
    const blockH = head.info.height + (sub ? sub.info.height + Math.round(size * 0.3) : 0);
    const y = top ? pad : centre ? Math.round((H - blockH) / 2) : H - pad - blockH;
    // Scrim for legibility on any image.
    const scrimH = Math.min(H, blockH + pad * 3);
    const scrimY = top ? 0 : centre ? Math.max(0, y - pad) : H - scrimH;
    const grad = top ? 'x1="0" y1="0" x2="0" y2="1"' : 'x1="0" y1="1" x2="0" y2="0"';
    layers.push({
      input: Buffer.from(
        `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${scrimH}"><defs><linearGradient id="s" ${grad}><stop offset="0" stop-color="#000" stop-opacity="${centre ? 0.45 : 0.6}"/><stop offset="1" stop-color="#000" stop-opacity="${centre ? 0.45 : 0}"/></linearGradient></defs><rect width="100%" height="100%" fill="url(#s)"/></svg>`,
      ),
      top: scrimY,
      left: 0,
    });
    const x = (w) => (centre ? Math.round((W - w) / 2) : pad);
    layers.push({ input: head.data, top: Math.max(0, y), left: x(head.info.width) });
    if (sub)
      layers.push({
        input: sub.data,
        top: Math.max(0, y + head.info.height + Math.round(size * 0.3)),
        left: x(sub.info.width),
      });
  }
  if (logo && kit.applyLogo) {
    const lw = Math.round(Math.min(W, H) * 0.16);
    const lg = await sharp(logo)
      .resize({ width: lw, height: lw, fit: 'inside' })
      .png()
      .toBuffer({ resolveWithObject: true });
    const [v, hz] = kit.logoPosition.split('-');
    layers.push({
      input: lg.data,
      top: v === 'top' ? pad : H - pad - lg.info.height,
      left: hz === 'left' ? pad : W - pad - lg.info.width,
    });
  }
  if (layers.length) img = sharp(await img.png().toBuffer()).composite(layers);
  return img.png().toBuffer();
}

async function readFile(fileId) {
  const f = fileId ? await db('files').where({ id: fileId }).first() : null;
  if (!f) return null;
  const storage = await resolveStorage();
  return storage.get(f.storage_key);
}

async function save(ws, buffer, name) {
  const stored = await storeUpload({
    buffer,
    filename: name,
    allowed: ['image/png'],
    maxBytes: 25 * 1024 * 1024,
    workspaceId: ws.id,
    purpose: 'content:image',
    forceMime: 'image/png',
  });
  return (await db('files').where({ public_id: stored.id }).first('id')).id;
}

/**
 * Generate 1–4 images. Returns the created content items.
 * @param {{prompt: string, preset?: string, style?: string, format?: string, overlay?: object, n?: number, parentId?: number}} p
 */
export async function generateImages(
  ws,
  user,
  {
    prompt,
    preset = 'social_post',
    style = 'photo',
    format = '1:1',
    overlay = null,
    n = 1,
    parent = null,
  },
) {
  await checkPrompt(
    ws,
    user,
    'image',
    `${prompt} ${overlay?.headline ?? ''} ${overlay?.sub ?? ''}`,
  );
  const cfg = await getSetting('content');
  const { driver, keySource } = await imageDriver(ws);
  await spend(ws, n * cfg.creditsPerImage);
  const kit = brandKit(ws);
  const full = buildPrompt({ prompt, preset, style, kit, overlay, ws });
  let out;
  try {
    out = await driver.generate({
      prompt: full,
      size: cfg.sizes[format] ?? '1024x1024',
      n,
      colors: kit.colors,
    });
  } catch (err) {
    await bump(ws.id, monthKey(), 'image_credits', -n * cfg.creditsPerImage);
    throw new AppError('IMAGE_FAILED', `The image service said: ${err.message}`, 502);
  }
  const logo = await readFile(kit.logoFileId);
  const items = [];
  for (const raw of out.images) {
    const baseId = await save(ws, raw, 'base.png');
    const fileId = await save(
      ws,
      await compose(raw, { format, overlay, kit, logo }),
      `${preset}.png`,
    );
    const publicId = newPublicId();
    await db('content_items').insert({
      public_id: publicId,
      workspace_id: ws.id,
      kind: 'image',
      parent_id: parent?.id ?? null,
      prompt: String(prompt).slice(0, 4000),
      preset,
      format,
      style,
      file_id: fileId,
      overlay: JSON.stringify({ ...(overlay ?? {}), baseFileId: baseId }),
      provider: driver.name,
      model: driver.model,
      credits: cfg.creditsPerImage,
      created_by: user?.id ?? null,
    });
    items.push(await db('content_items').where({ public_id: publicId }).first());
  }
  if (keySource !== 'mock' && keySource !== 'test')
    await recordUsage({
      workspaceId: ws.id,
      kind: 'image',
      provider: 'openai',
      model: driver.model,
      units: out.images.length,
      costMicros: Math.round(cfg.imageUsdEach * 1e6 * out.images.length),
      keySource,
    });
  return items;
}

/** Re-render the text overlay on the same base image (free: no new generation). */
export async function reOverlay(ws, item, overlay) {
  await checkPrompt(ws, null, 'image', `${overlay?.headline ?? ''} ${overlay?.sub ?? ''}`);
  const meta = json(item.overlay) ?? {};
  const raw = await readFile(meta.baseFileId);
  if (!raw) throw new AppError('NO_BASE', 'The original image is no longer available.', 409);
  const kit = brandKit(ws);
  const fileId = await save(
    ws,
    await compose(raw, { format: item.format, overlay, kit, logo: await readFile(kit.logoFileId) }),
    'overlay.png',
  );
  await db('content_items')
    .where({ id: item.id })
    .update({
      file_id: fileId,
      overlay: JSON.stringify({ ...(overlay ?? {}), baseFileId: meta.baseFileId }),
    });
  return db('content_items').where({ id: item.id }).first();
}

/** Edit an image with a prompt (provider edit endpoint), as a new item. */
export async function editImage(ws, user, item, prompt) {
  await checkPrompt(ws, user, 'image', prompt);
  const cfg = await getSetting('content');
  const { driver, keySource } = await imageDriver(ws);
  if (!driver.canEdit)
    throw new AppError(
      'EDIT_UNSUPPORTED',
      'Editing isn’t available with this image provider.',
      422,
    );
  const meta = json(item.overlay) ?? {};
  const raw = await readFile(meta.baseFileId ?? item.file_id);
  await spend(ws, cfg.creditsPerImage);
  let out;
  try {
    out = await driver.edit({
      image: raw,
      prompt: `${prompt}. Do not add any text.`,
      size: cfg.sizes[item.format] ?? '1024x1024',
    });
  } catch (err) {
    await bump(ws.id, monthKey(), 'image_credits', -cfg.creditsPerImage);
    throw new AppError('IMAGE_FAILED', `The image service said: ${err.message}`, 502);
  }
  const kit = brandKit(ws);
  const baseId = await save(ws, out.images[0], 'base.png');
  const overlay = { ...meta, baseFileId: baseId };
  const fileId = await save(
    ws,
    await compose(out.images[0], {
      format: item.format,
      overlay,
      kit,
      logo: await readFile(kit.logoFileId),
    }),
    'edit.png',
  );
  const publicId = newPublicId();
  await db('content_items').insert({
    public_id: publicId,
    workspace_id: ws.id,
    kind: 'image',
    parent_id: item.id,
    prompt: `${item.prompt}\n\nEdit: ${prompt}`.slice(0, 4000),
    preset: item.preset,
    format: item.format,
    style: item.style,
    file_id: fileId,
    overlay: JSON.stringify(overlay),
    provider: driver.name,
    model: driver.model,
    credits: cfg.creditsPerImage,
    created_by: user?.id ?? null,
  });
  if (keySource !== 'mock' && keySource !== 'test')
    await recordUsage({
      workspaceId: ws.id,
      kind: 'image',
      provider: 'openai',
      model: driver.model,
      units: 1,
      costMicros: Math.round(cfg.imageUsdEach * 1e6),
      keySource,
    });
  return db('content_items').where({ public_id: publicId }).first();
}
