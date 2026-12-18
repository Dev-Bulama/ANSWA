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
import { brandKit, DEFAULT_BRAND_KIT, FONTS } from './brandkit.js';
import { checkPrompt } from './safety.js';

const json = (v) => (typeof v === 'string' ? JSON.parse(v) : (v ?? null));
const FONT_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../assets/fonts',
);

/**
 * Design types. `hint` is the art direction a senior designer would give for that format.
 * `designed`: the model lays out the typography itself (headline, offer, services, call to
 * action, contact bar), like the professional flyers businesses post on Instagram and WhatsApp.
 */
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
    designed: true,
    hint: [
      'a complete, finished promotional flyer of the standard top Instagram and Pinterest graphic designers deliver for beauty, food, fashion and hospitality brands, ready to post as is',
      'LAYOUT: typography-led design on a clear grid with generous margins; the logo neatly at the top (top-left or top-centre); a huge headline as the main graphic element with 2–3 clear levels of hierarchy (for example a heavy condensed sans-serif in the brand colours stacked over two or three lines, or an elegant glossy gold or metallic 3D script for festive and luxury themes) plus a short italic tagline',
      'HERO: one photoreal hero (a well-lit person who fits the business, or the product) cut out cleanly with a soft rim light, large in frame on one side and overlapping the background shapes for depth, matching light and shadows',
      'INFORMATION: organised in rounded panels, pills or ribbons, e.g. a services list with bullet points, a row of two or three small rounded photo thumbnails, an offer badge (circle or rounded tag) and a call-to-action burst or ribbon (e.g. "BOOK NOW!", "ORDER NOW"), and a contact footer bar with clean phone and WhatsApp icons and the location',
      'DEPTH AND FINISH: layered curved shapes and waves, soft gradients, subtle drop shadows, gentle bokeh or sparkles and props that suit the business and occasion (seasonal ornaments, gift boxes, ribbons, garnish, fabric); a tight palette of 2–3 brand colours plus a warm neutral, with optional metallic gold accents; every word crisp and legible on a phone screen, nothing cramped or cut off at the edges',
    ].join('. '),
  },
  ad_creative: {
    label: 'Ad creative',
    designed: true,
    hint: 'high-converting paid social ad creative with agency polish: one clear message in a bold headline, the hero subject large in frame and cut out with rim light, an offer badge and a strong call-to-action button or ribbon, logo small at the top, clean layered brand-colour background, readable at a glance on a phone',
  },
  whatsapp_status: {
    label: 'WhatsApp status',
    designed: true,
    hint: 'vertical mobile story flyer, bold and simple: logo at the top, a big stacked headline, the hero subject in the middle third, a call-to-action ribbon and the phone number near the bottom; keep the top 8% and bottom 10% free of important text for the app buttons; vibrant and thumb-stopping',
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
  'Quality bar: award-winning, magazine-cover quality (Forbes, Vogue, Kinfolk) with a Pinterest-trending aesthetic; it must look made by a paid professional designer, never like generic AI art or a template',
  'ultra-detailed and tack-sharp on the subject, crisp edges, rich realistic textures and materials, accurate anatomy and hands, natural skin tones',
  'professional colour grading, high dynamic range, beautiful intentional lighting, clean composition with purposeful negative space',
  'Avoid: distortions, extra or missing fingers, warped objects, blurry or noisy areas, watermarks, signatures, borders, collage frames, clip-art look, low-resolution artefacts',
].join('; ');

/** What each kind of reference image is for, in the instructions to the model. */
const REF_ROLES = {
  logo: 'the business logo: place it unchanged (exact shapes, colours and proportions), clearly visible but tidy, as a small, clean brand mark sitting directly on the design (no white box or card behind it unless the logo needs it to stay readable); never redraw, restyle or distort it. If the logo would make the design look cluttered or amateur, leave it out entirely: a professional result matters more than showing the logo. Build the whole design around it: take the palette from the logo’s colours and match its personality (an elegant script or serif logo calls for an elegant, luxurious layout; a bold geometric logo for a bold modern one; a playful logo for a playful one)',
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
/**
 * Up-front checks before a background generation (D-122): an image provider is available and
 * enough credits are left, so the user hears about it at once instead of after polling.
 */
/** Credits one image costs: typeset flyers/ads/statuses use the sharper, ~4× pricier quality (D-162). */
export function creditsFor(cfg, designed) {
  return designed && cfg.designQuality === 'high'
    ? (cfg.creditsPerDesigned ?? cfg.creditsPerImage)
    : cfg.creditsPerImage;
}

export async function assertCredits(ws, n = 1, preset = null) {
  const { driver } = await imageDriver(ws);
  const cfg = await getSetting('content');
  const c = await credits(ws);
  const designed =
    !!PRESETS[preset]?.designed && cfg.designedText !== false && driver.rendersText !== false;
  const need = n * creditsFor(cfg, designed);
  if (c.limit != null && c.used + need > c.limit)
    throw new AppError(
      'PLAN_LIMIT',
      `You’ve used ${c.used} of ${c.limit} image credits this month. Upgrade for more, or wait until next month.`,
      402,
      { cta: ['upgrade'], details: { limit: 'image_credits', ...c } },
    );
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
  'You are the creative director of a world-class design studio whose flyers and social designs trend on Pinterest and Instagram. Turn a business owner’s short request into one rich, concrete brief for an AI image model.',
  'Describe, in 80–140 words of plain prose: the subject and what it is doing, the setting, composition and camera angle, lighting, the colour palette (use the brand colours given), mood, props and the small details that make it feel premium and real. For a flyer, ad or status design, also describe the layout: where the logo, headline, hero, panels, badge, call to action and contact bar go.',
  'Stay faithful to the request and the business; never add other brands, celebrities or real people’s likenesses.',
  'Reply in exactly this format and nothing else:',
  'BRIEF: <the brief>',
  'TEXT:',
  '- <each piece of text to print on the design, one per line, in reading order>',
  'Under TEXT, only for flyer, ad and status designs (otherwise write "TEXT: none"): a short punchy headline (2–5 words), an optional tagline, up to four services or highlights taken from the business description or request, the offer only if the request states one, a 1–3 word call to action, and the contact details exactly as given. Never invent prices, discounts, dates, phone numbers or addresses.',
].join('\n');

/** What we know about the business, for the brief and the contact bar of a designed flyer. */
export function businessFacts(ws, kit = brandKit(ws)) {
  const st = json(ws.settings) ?? {};
  const profile = st.profile ?? {};
  let site;
  try {
    site = ws.website_url ? new URL(ws.website_url).host.replace(/^www\./, '') : null;
  } catch {
    site = null;
  }
  return {
    name: ws.name,
    industry: ws.industry ? String(ws.industry).replace(/_/g, ' ') : null,
    description: profile.description || null,
    tagline: kit.tagline || null,
    phone: kit.phone || profile.phone || null,
    location: kit.location || st.city || null,
    website: site,
  };
}

/** Parse the art director's reply: { brief, text: string[] }. */
export function parseBrief(out) {
  const raw = String(out ?? '').trim();
  if (!raw) return { brief: null, text: [] };
  const m = raw.match(/BRIEF:\s*([\s\S]*?)(?:\n\s*TEXT:([\s\S]*))?$/i);
  const brief =
    (m ? m[1] : raw)
      .replace(/^["“]|["”]$/g, '')
      .trim()
      .slice(0, 1800) || null;
  const text = (m?.[2] ?? '')
    .split('\n')
    .map((l) => l.replace(/^\s*[-•*]\s*/, '').trim())
    .filter((l) => l && !/^none\.?$/i.test(l))
    .slice(0, 12)
    .map((l) => l.slice(0, 90));
  return { brief, text };
}

/** Ask the chat model to expand a short request into a full visual brief + copy (null in Demo Mode). */
async function enhancePrompt(ws, { prompt, preset, style, palette, kit, facts, contact }) {
  if ((await getSetting('content')).enhancePrompts === false) return null;
  try {
    const { aiText } = await import('../toolkit/ai.js');
    const out = await aiText(ws, {
      system: ART_DIRECTOR,
      prompt: [
        `Request: ${prompt}`,
        `Business: ${facts.name}${facts.industry ? ` (${facts.industry})` : ''}${facts.description ? `. ${facts.description}` : ''}`,
        facts.tagline ? `Tagline: ${facts.tagline}` : null,
        `Design type: ${PRESETS[preset]?.label ?? preset}. Style: ${STYLES[style] ?? style}.`,
        `Brand colours${palette.fromLogo ? ' (taken from the logo)' : ''}: ${palette.colors.join(', ')}. Brand tone: ${kit.tone}.`,
        ws.country ? `Country: ${countryName(ws.country) ?? ws.country}` : null,
        contact
          ? `Contact details: ${contactLine(facts) || 'none given'}`
          : 'Do not add contact details.',
      ]
        .filter(Boolean)
        .join('\n'),
      maxTokens: 500,
    });
    const parsed = parseBrief(out);
    return parsed.brief ? parsed : null;
  } catch {
    return null;
  }
}

/** Contact line from the facts we have, e.g. "0803 000 0000 · Lekki, Lagos · site.ng". */
export function contactLine(facts) {
  return [facts.phone, facts.location, facts.website].filter(Boolean).join(' · ');
}

/**
 * The logo's main colours (ignoring transparent and near-white background pixels), most used
 * first, so a design can match the logo instead of the default brand kit colours.
 */
export async function logoPalette(buffer, max = 4) {
  try {
    const { data, info } = await sharp(buffer)
      .resize(64, 64, { fit: 'inside' })
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    const buckets = new Map();
    for (let i = 0; i < data.length; i += info.channels) {
      const [r, g, b, a] = [data[i], data[i + 1], data[i + 2], data[i + 3]];
      if (a < 128 || (r > 238 && g > 238 && b > 238)) continue;
      const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
      const e = buckets.get(key) ?? { n: 0, r: 0, g: 0, b: 0 };
      e.n += 1;
      e.r += r;
      e.g += g;
      e.b += b;
      buckets.set(key, e);
    }
    const sorted = [...buckets.values()]
      .filter((e) => e.n >= 3)
      .sort((x, y) => y.n - x.n)
      .map((e) => [e.r / e.n, e.g / e.n, e.b / e.n]);
    const picked = [];
    for (const c of sorted) {
      if (picked.every((p) => Math.hypot(p[0] - c[0], p[1] - c[1], p[2] - c[2]) > 60))
        picked.push(c);
      if (picked.length >= max) break;
    }
    return picked.map(
      (c) => '#' + c.map((v) => Math.round(v).toString(16).padStart(2, '0')).join(''),
    );
  } catch {
    return [];
  }
}

/**
 * Does an uploaded picture look like a logo? Transparent background, or a flat graphic with
 * few colours, or "logo" in the file name. Used to pre-select "Logo" for an upload.
 */
export async function looksLikeLogo(buffer, filename = '') {
  if (/logo|brand|icon/i.test(filename)) return true;
  try {
    const { data, info } = await sharp(buffer)
      .resize(48, 48, { fit: 'inside' })
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    let clear = 0;
    const colours = new Set();
    const px = data.length / info.channels;
    for (let i = 0; i < data.length; i += info.channels) {
      if (data[i + 3] < 32) clear += 1;
      colours.add(((data[i] >> 5) << 6) | ((data[i + 1] >> 5) << 3) | (data[i + 2] >> 5));
    }
    return clear / px > 0.15 || colours.size <= 24;
  } catch {
    return false;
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

/** Fallback copy for a designed flyer when no chat model writes it (Demo Mode, AI off). */
function defaultCopy({ prompt, overlay, facts, contact }) {
  const words = quotedText(prompt);
  return [
    ...(overlay?.headline ? [overlay.headline] : words.length ? [] : [facts.name]),
    ...words,
    ...(overlay?.sub ? [overlay.sub] : facts.tagline ? [facts.tagline] : []),
    ...(contact && contactLine(facts) ? [contactLine(facts)] : []),
  ];
}

/**
 * The full instructions for the image model: brief, art direction, brand palette, references,
 * the exact copy for designed flyers, and the quality rules.
 */
export function buildPrompt({
  prompt,
  brief,
  preset,
  style,
  kit,
  overlay,
  ws,
  refs = [],
  palette = null,
  copy = null,
  designText = false,
}) {
  const colors = palette?.colors?.length ? palette.colors : kit.colors;
  const parts = [brief || prompt.trim()];
  if (brief) parts.push(`(Original request: ${prompt.trim()})`);
  if (PRESETS[preset]) parts.push(`Art direction: ${PRESETS[preset].hint}`);
  if (STYLES[style]) parts.push(`Style: ${STYLES[style]}`);
  parts.push(
    palette?.fromLogo
      ? `Brand: ${ws.name}. Colour palette taken from the logo: ${colors.join(', ')}. Build the backgrounds, shapes, panels and type from these hues (with their lighter tints and deeper shades) so everything is in sync with the logo; mood: ${kit.tone}`
      : `Brand: ${ws.name}. Use the brand colours ${colors.join(', ')} as the main palette; mood: ${kit.tone}`,
  );
  const country = ws.country ? countryName(ws.country) : null;
  if (country) parts.push(`If people or places appear, they should look authentic to ${country}`);
  if (refs.length)
    parts.push(
      `Reference images supplied: ${refs.map((r, i) => `image ${i + 1} is ${REF_ROLES[r.kind] ?? REF_ROLES.product}`).join('; ')}`,
    );
  parts.push(QUALITY);
  const words = quotedText(prompt);
  if (designText && copy?.length) {
    // Designed flyers: the model sets the type itself, like a real designer would.
    parts.push(
      `Typography: print exactly this text and no other words, spelled exactly, with a clear hierarchy (the first line is the headline): ${copy.map((w) => `"${w}"`).join(' / ')}. Use crisp, professional, perfectly kerned type with high contrast against its background; use simple phone and WhatsApp icons beside phone numbers`,
    );
    if (designText)
      parts.push(
        'Composition: the whole design must be complete and fully visible inside the frame: keep every word, the logo, icons, panels and contact details at least 6% away from every edge, never touching or running off an edge, and never place a row of cards, tiles or panels that does not fit entirely within the width; the outer margins are plain background only',
      );
  } else if (words.length) {
    parts.push(
      `Render only this text, spelled exactly, in clean modern professional typography: ${words.map((w) => `"${w}"`).join(', ')}. No other words or letters`,
    );
  } else {
    // Typography is added afterwards by our own overlay.
    parts.push(
      overlay?.headline
        ? 'Do not include any text or letters other than a supplied logo; leave clear, calm space for a headline'
        : 'Do not include any text or letters other than a supplied logo',
    );
  }
  return parts.join('. ') + '.';
}

const esc = (s) =>
  String(s ?? '').replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);

/**
 * Fit a finished design to the exact ratio without losing any of it: the canvas grows on the short
 * sides and the new strips continue the design's own edge colours (its outer rows/columns
 * stretched and softened). Typeset flyers carry text and logos right up to their margins, so cropping
 * them (as we do for photos) cut words, logos and phone numbers off (D-166).
 */
export async function extendToRatio(buffer, rw, rh) {
  const { width: w, height: h } = await sharp(buffer).metadata();
  const tall = w / h > rw / rh; // too wide for the target: add height
  const W = tall ? w : Math.round((h * rw) / rh);
  const H = tall ? Math.round((w * rh) / rw) : h;
  const extra = tall ? H - h : W - w;
  if (extra <= 1) return { buffer, width: w, height: h };
  const first = Math.floor(extra / 2);
  const second = extra - first;
  const band = Math.max(4, Math.round((tall ? h : w) * 0.02));
  const strip = async (atStart, size) => {
    if (size <= 0) return null;
    const region = tall
      ? { left: 0, top: atStart ? 0 : h - band, width: w, height: band }
      : { left: atStart ? 0 : w - band, top: 0, width: band, height: h };
    // Squeeze the edge into a few colour samples, then spread them out: a smooth band of the design's
    // own background colours, with no stretched details.
    const samples = await sharp(buffer)
      .extract(region)
      .resize(tall ? 6 : 1, tall ? 1 : 6, { fit: 'fill' })
      .png()
      .toBuffer();
    return sharp(samples)
      .resize(tall ? w : size, tall ? size : h, { fit: 'fill', kernel: 'cubic' })
      .blur(Math.max(3, Math.round(Math.min(w, h) / 20)))
      .png()
      .toBuffer();
  };
  const edge = await sharp(buffer)
    .extract(
      tall
        ? { left: 0, top: h - band, width: w, height: band }
        : { left: 0, top: 0, width: band, height: h },
    )
    .stats();
  const [r, g, b] = edge.channels.map((c) => Math.round(c.mean));
  const layers = [];
  const a1 = await strip(true, first);
  const a2 = await strip(false, second);
  if (a1) layers.push({ input: a1, left: 0, top: 0 });
  layers.push({
    input: await sharp(buffer).removeAlpha().png().toBuffer(),
    left: tall ? 0 : first,
    top: tall ? first : 0,
  });
  if (a2) layers.push({ input: a2, left: tall ? 0 : first + w, top: tall ? first + h : 0 });
  const out = await sharp({
    create: { width: W, height: H, channels: 3, background: { r, g, b } },
  })
    .composite(layers)
    .png()
    .toBuffer();
  return { buffer: out, width: W, height: H };
}

/**
 * Fit to the format, then draw the overlay (scrim + headline + subline) and the logo. Photos are
 * cropped (smart crop); designs with text in them (`keepAll`) are extended instead, so nothing is cut.
 */
export async function compose(buffer, { format, overlay, kit, logo, keepAll = false }) {
  const [rw, rh] = FORMATS[format] ?? [1, 1];
  let W;
  let H;
  let img;
  if (keepAll) {
    const fitted = await extendToRatio(buffer, rw, rh);
    W = fitted.width;
    H = fitted.height;
    img = sharp(fitted.buffer);
  } else {
    const meta = await sharp(buffer).metadata();
    const scale = Math.min(meta.width / rw, meta.height / rh);
    W = Math.round(rw * scale);
    H = Math.round(rh * scale);
    img = sharp(buffer).resize(W, H, { fit: 'cover', position: 'attention' });
  }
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
  return {
    id: stored.id,
    url: stored.url,
    name: filename,
    kind: (await looksLikeLogo(buffer, filename)) ? 'logo' : 'product',
  };
}

/**
 * The palette for a design: when a logo is part of it (or the brand kit still has the default
 * colours), the logo's own colours, so the design is in sync with the logo.
 */
async function designPalette(ws, kit, refs) {
  const defaults = kit.colors.join() === DEFAULT_BRAND_KIT.colors.join();
  let logo = refs.find((r) => r.kind === 'logo')?.data;
  if (!logo && defaults && kit.logoFileId) logo = await readFile(kit.logoFileId);
  if (logo) {
    const colors = await logoPalette(logo);
    if (colors.length) return { colors, fromLogo: true };
  }
  return { colors: kit.colors, fromLogo: false };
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
    contact = null,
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
  // Flyers, ads and statuses: the model sets the type (headline, offer, contact bar) itself.
  const designText =
    !!PRESETS[preset]?.designed && cfg.designedText !== false && driver.rendersText !== false;
  const per = creditsFor(cfg, designText);
  await spend(ws, n * per);
  const kit = brandKit(ws);
  const facts = businessFacts(ws, kit);
  const withContact = contact ?? !!PRESETS[preset]?.designed;
  let out;
  let brief;
  let copy = null;
  try {
    const refs = await loadReferences(ws, kit, references, useLogo);
    const palette = await designPalette(ws, kit, refs);
    const directed =
      keySource === 'test'
        ? null
        : await enhancePrompt(ws, {
            prompt,
            preset,
            style,
            palette,
            kit,
            facts,
            contact: withContact,
          });
    brief = directed?.brief ?? null;
    if (designText) {
      copy = directed?.text?.length
        ? directed.text
        : defaultCopy({ prompt, overlay, facts, contact: withContact });
      // The user's own headline and words always make it onto the design.
      for (const w of [overlay?.headline, overlay?.sub, ...quotedText(prompt)])
        if (w && !copy.some((c) => c.toLowerCase().includes(w.toLowerCase()))) copy.unshift(w);
    }
    const full = buildPrompt({
      prompt,
      brief,
      preset,
      style,
      kit,
      overlay,
      ws,
      refs,
      palette,
      copy,
      designText,
    });
    const size = cfg.sizes[format] ?? '1024x1024';
    // Typeset designs need the sharper "design" quality so small text stays legible.
    const quality = designText ? cfg.designQuality || undefined : undefined;
    // With reference images (logo, product photos) the model designs around them via its edit endpoint.
    out = refs.length
      ? await driver.edit({
          images: refs.map((r) => r.data),
          prompt: full,
          size,
          n,
          quality,
          colors: palette.colors,
        })
      : await driver.generate({ prompt: full, size, n, quality, colors: palette.colors });
    // The logo is already in the design: don't stamp it a second time.
    if (refs.some((r) => r.kind === 'logo')) kit.applyLogo = false;
  } catch (err) {
    if (err instanceof AppError && err.status < 500) {
      await bump(ws.id, monthKey(), 'image_credits', -n * per);
      throw err;
    }
    await bump(ws.id, monthKey(), 'image_credits', -n * per);
    throw new AppError('IMAGE_FAILED', `The image service said: ${err.message}`, 502);
  }
  const logo = await readFile(kit.logoFileId);
  const items = [];
  for (const raw of out.images) {
    const baseId = await save(ws, raw, 'base.png');
    const fileId = await save(
      ws,
      // A typeset design already carries its headline: no second text layer on top.
      await compose(raw, {
        format,
        overlay: designText ? null : overlay,
        kit,
        logo,
        keepAll: designText,
      }),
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
        ...(designText ? { designed: true, copy } : {}),
        ...(contact != null ? { contact } : {}),
        ...(references.length || useLogo ? { references, useLogo } : {}),
      }),
      provider: driver.name,
      model: driver.model,
      credits: per,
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
      costMicros: Math.round(
        (designText && cfg.designQuality === 'high'
          ? (cfg.imageUsdHigh ?? cfg.imageUsdEach)
          : cfg.imageUsdEach) *
          1e6 *
          out.images.length,
      ),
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
      // Keep what the design was made from (brief, references, typeset copy).
      overlay: JSON.stringify({
        ...Object.fromEntries(
          Object.entries(meta).filter(
            ([k]) => !['headline', 'sub', 'position', 'color', 'font'].includes(k),
          ),
        ),
        ...(overlay ?? {}),
      }),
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
