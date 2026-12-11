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
import { readStored } from '../../adapters/storage/index.js';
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

/** Design types. `hint` is the art direction a senior designer would give for that format. */
export const PRESETS = {
  product_shot: {
    label: 'Product shot',
    hint: 'premium commercial product photograph for a luxury catalogue: the product is the hero, perfectly in focus, three-point softbox lighting with a subtle rim light, clean seamless backdrop with a soft natural reflection and contact shadow, 100mm lens at f/8, true-to-life colours and materials',
  },
  social_post: {
    label: 'Social post',
    hint: 'scroll-stopping social media visual in the style of top Pinterest and Instagram creatives: one bold focal point, strong colour contrast, rule-of-thirds composition, layered foreground and background for depth, editorial colour grading',
  },
  flyer: {
    label: 'Flyer / promo banner',
    hint: 'professional promotional flyer artwork by a senior graphic designer: clear visual hierarchy, a striking hero visual, balanced layout with generous clean space reserved for the headline and details, cohesive palette, print-ready finish',
  },
  ad_creative: {
    label: 'Ad creative',
    hint: 'high-converting paid social ad creative with agency polish: readable at a glance, one clear message, hero subject large in frame, clean uncluttered background that leaves room for copy',
  },
  whatsapp_status: {
    label: 'WhatsApp status',
    hint: 'vertical mobile story design, bold and simple, subject in the middle third, top and bottom areas kept clean for text and app buttons, vibrant and thumb-stopping',
  },
  blog_header: {
    label: 'Blog header',
    hint: 'wide editorial header image like a Forbes or Monocle feature opener: calm, sophisticated and uncluttered, cinematic depth of field, subject offset to one side',
  },
};
export const STYLES = {
  photo:
    'photorealistic, shot on a full-frame camera with a prime lens, natural light, lifelike detail',
  studio: 'high-end studio photography, seamless backdrop, controlled softbox lighting',
  lifestyle: 'authentic lifestyle photography, warm golden daylight, candid and aspirational',
  flat: 'refined flat vector illustration, clean geometric shapes, harmonious limited palette',
  '3d': 'polished 3D render, soft global illumination, smooth materials, octane-style quality',
  watercolor: 'elegant watercolour illustration, delicate washes, visible paper texture',
  minimal: 'minimalist luxury aesthetic, lots of negative space, restrained palette',
  bold: 'bold modern graphic design, strong colour blocks, confident contrast',
};

/** Applied to every image, whatever the user typed: the quality bar. */
const QUALITY = [
  'Quality bar: award-winning, magazine-cover quality (Forbes, Vogue, Kinfolk) with a Pinterest-trending aesthetic',
  'ultra-detailed and tack-sharp on the subject, crisp edges, rich realistic textures and materials, accurate anatomy and hands, natural skin tones',
  'professional colour grading, high dynamic range, beautiful intentional lighting, clean composition with purposeful negative space',
  'Avoid: distortions, extra or missing fingers, warped objects, blurry or noisy areas, watermarks, signatures, borders, collage frames, clip-art look, low-resolution artefacts',
].join('; ');

/** What each kind of reference image is for, in the instructions to the model. */
const REF_ROLES = {
  logo: 'the business logo: place it unchanged (exact shapes, colours and proportions), clearly visible but tidy, as a brand mark; never redraw, restyle or distort it',
  product:
    'the business’s own product or photo: keep it exactly as shown (shape, label, colours, details) and integrate it naturally into the scene with matching light, perspective and shadows',
  style:
    'a style and mood reference: borrow its colours, lighting and feel, but do not copy its content',
};
export const REFERENCE_KINDS = Object.keys(REF_ROLES);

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

const ART_DIRECTOR = [
  'You are the creative director of a world-class design studio. Turn a business owner’s short request into one rich, concrete image brief for an AI image model.',
  'Describe, in 70–120 words: the subject and what it is doing, the setting, composition and camera angle, lighting, colour palette, mood and the small details that make it feel premium and real.',
  'Stay faithful to the request and the business; never add brands, celebrities or real people’s likenesses. Write the brief as plain prose, no lists, no headings, no quotes, nothing else.',
].join(' ');

/** Ask the chat model to expand a short request into a full visual brief (null in Demo Mode). */
async function enhancePrompt(ws, { prompt, preset, style, kit }) {
  if ((await getSetting('content')).enhancePrompts === false) return null;
  try {
    const { aiText } = await import('../toolkit/ai.js');
    const out = await aiText(ws, {
      system: ART_DIRECTOR,
      prompt: [
        `Request: ${prompt}`,
        `Business: ${ws.name}${ws.industry ? ` (${String(ws.industry).replace(/_/g, ' ')})` : ''}`,
        `Design type: ${PRESETS[preset]?.label ?? preset}. Style: ${STYLES[style] ?? style}.`,
        `Brand colours: ${kit.colors.join(', ')}. Brand tone: ${kit.tone}.`,
      ].join('\n'),
      maxTokens: 300,
    });
    return out ? out.replace(/^["“]|["”]$/g, '').slice(0, 1500) : null;
  } catch {
    return null;
  }
}

const countryName = (code) => {
  try {
    return new Intl.DisplayNames(['en'], { type: 'region' }).of(code);
  } catch {
    return null;
  }
};

/** Exact text the user asked to appear in the image, if they put it in quotes. */
export function quotedText(prompt) {
  return [...String(prompt).matchAll(/["“]([^"”]{1,80})["”]/g)].map((m) => m[1].trim());
}

/** The full instructions for the image model: brief, art direction, brand, references, rules. */
export function buildPrompt({ prompt, brief, preset, style, kit, overlay, ws, refs = [] }) {
  const parts = [brief || prompt.trim()];
  if (brief) parts.push(`(Original request: ${prompt.trim()})`);
  if (PRESETS[preset]) parts.push(`Art direction: ${PRESETS[preset].hint}`);
  if (STYLES[style]) parts.push(`Style: ${STYLES[style]}`);
  parts.push(
    `Brand: ${ws.name}. Use the brand colours ${kit.colors.join(', ')} as the main accents; mood: ${kit.tone}`,
  );
  const country = ws.country ? countryName(ws.country) : null;
  if (country) parts.push(`If people or places appear, they should look authentic to ${country}`);
  if (refs.length)
    parts.push(
      `Reference images supplied: ${refs.map((r, i) => `image ${i + 1} is ${REF_ROLES[r.kind] ?? REF_ROLES.product}`).join('; ')}`,
    );
  parts.push(QUALITY);
  // Typography is added afterwards (models used to garble text), unless the user quoted exact words.
  const words = quotedText(prompt);
  if (words.length)
    parts.push(
      `Render only this text, spelled exactly, in clean modern professional typography: ${words.map((w) => `"${w}"`).join(', ')}. No other words or letters`,
    );
  else
    parts.push(
      overlay?.headline
        ? 'Do not include any text or letters other than a supplied logo; leave clear, calm space for a headline'
        : 'Do not include any text or letters other than a supplied logo',
    );
  return parts.join('. ') + '.';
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
  return readStored(f.storage_key, f.driver);
}

/** A reference image (logo, product photo) uploaded for a design. Returns { id, url, name }. */
export async function uploadReference(ws, user, { buffer, filename }) {
  const stored = await storeUpload({
    buffer,
    filename,
    allowed: ['image/png', 'image/jpeg', 'image/webp'],
    maxBytes: 10 * 1024 * 1024,
    workspaceId: ws.id,
    userId: user?.id ?? null,
    purpose: 'content:reference',
  });
  return { id: stored.id, url: stored.url, name: filename };
}

/** Load the chosen reference images (this workspace's files only) plus the brand logo if asked. */
async function loadReferences(ws, kit, references = [], useLogo = false) {
  const refs = [];
  if (useLogo && kit.logoFileId) {
    const data = await readFile(kit.logoFileId);
    if (data) refs.push({ kind: 'logo', data });
  }
  for (const r of references.slice(0, 4)) {
    const f = await db('files').where({ public_id: r.id, workspace_id: ws.id }).first();
    if (!f)
      throw new AppError('NOT_FOUND', 'One of the reference images is no longer available.', 404);
    if (!/^image\/(png|jpeg|webp)$/.test(f.mime))
      throw new AppError('FILE_TYPE', 'Reference images must be PNG, JPG or WebP.', 415);
    const data = await readStored(f.storage_key, f.driver);
    if (!data)
      throw new AppError('NOT_FOUND', 'One of the reference images is no longer available.', 404);
    refs.push({ kind: r.kind ?? 'product', data });
  }
  return refs;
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
    references = [],
    useLogo = false,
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
  let out;
  let brief;
  try {
    const refs = await loadReferences(ws, kit, references, useLogo);
    brief = keySource === 'test' ? null : await enhancePrompt(ws, { prompt, preset, style, kit });
    const full = buildPrompt({ prompt, brief, preset, style, kit, overlay, ws, refs });
    const size = cfg.sizes[format] ?? '1024x1024';
    // With reference images (logo, product photos) the model designs around them via its edit endpoint.
    out = refs.length
      ? await driver.edit({
          images: refs.map((r) => r.data),
          prompt: full,
          size,
          n,
          colors: kit.colors,
        })
      : await driver.generate({ prompt: full, size, n, colors: kit.colors });
    // The logo is already in the design: don't stamp it a second time.
    if (refs.some((r) => r.kind === 'logo')) kit.applyLogo = false;
  } catch (err) {
    if (err instanceof AppError && err.status < 500) {
      await bump(ws.id, monthKey(), 'image_credits', -n * cfg.creditsPerImage);
      throw err;
    }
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
      overlay: JSON.stringify({
        ...(overlay ?? {}),
        baseFileId: baseId,
        ...(brief ? { brief } : {}),
        ...(references.length || useLogo ? { references, useLogo } : {}),
      }),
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
