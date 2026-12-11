/**
 * Image generation (Content Studio, D-070). OpenAI's Images API (model, sizes
 * and quality from Admin → Content settings) and a Demo Mode driver that draws
 * on-brand abstract artwork locally, so the studio works without a key.
 * Tests swap drivers with `setImageDriverFactory` or the network with `setProviderFetch`.
 */
import crypto from 'node:crypto';
import sharp from 'sharp';
import { providerFetch } from '../http.js';

let override = null;
export function setImageDriverFactory(fn) {
  override = fn;
}
export const getImageOverride = () => override;

export function openaiImageDriver({
  apiKey,
  baseUrl = 'https://api.openai.com/v1',
  model,
  quality = 'medium',
}) {
  const base = baseUrl.replace(/\/+$/, '');
  const auth = { authorization: `Bearer ${apiKey}` };
  const decode = (json) => (json?.data ?? []).map((d) => Buffer.from(d.b64_json, 'base64'));
  return {
    name: 'openai',
    model,
    canEdit: true,
    async generate({ prompt, size, n = 1, quality: q }) {
      const { json } = await providerFetch(`${base}/images/generations`, {
        method: 'POST',
        headers: { ...auth, 'content-type': 'application/json' },
        timeoutMs: 180_000,
        body: JSON.stringify({ model, prompt, size, n, quality: q || quality }),
      });
      return { images: decode(json), usage: json?.usage ?? null };
    },
    /**
     * Edit an image, or design a new one from reference images (logo, product photos: up to 16,
     * sent as repeated `image[]` fields), with a prompt and an optional mask for the first image.
     */
    async edit({ image, images, mask, prompt, size, n = 1, quality: q }) {
      const inputs = (images ?? [image]).filter(Boolean).slice(0, 16);
      const form = new FormData();
      form.append('model', model);
      form.append('prompt', prompt);
      form.append('size', size);
      form.append('quality', q || quality);
      if (n > 1) form.append('n', String(n));
      const field = inputs.length > 1 ? 'image[]' : 'image';
      inputs.forEach((buf, i) => {
        const t = sniff(buf);
        form.append(field, new Blob([buf], { type: t.mime }), `image-${i + 1}.${t.ext}`);
      });
      if (mask) form.append('mask', new Blob([mask], { type: 'image/png' }), 'mask.png');
      const { json } = await providerFetch(`${base}/images/edits`, {
        method: 'POST',
        headers: auth,
        timeoutMs: 180_000,
        body: form,
      });
      return { images: decode(json), usage: json?.usage ?? null };
    },
  };
}

/** PNG / JPEG / WebP by magic bytes (the edits endpoint accepts these three). */
function sniff(buf) {
  if (buf[0] === 0xff && buf[1] === 0xd8) return { mime: 'image/jpeg', ext: 'jpg' };
  if (buf.slice(8, 12).toString() === 'WEBP') return { mime: 'image/webp', ext: 'webp' };
  return { mime: 'image/png', ext: 'png' };
}

const hsl = (h, s, l) => `hsl(${Math.round(h) % 360} ${s}% ${l}%)`;

/** Demo artwork: brand-coloured gradient with soft shapes, seeded by the prompt. */
export function mockImageDriver() {
  async function draw({ prompt, size, colors = [], seedSalt = '' }) {
    const [w, h] = size.split('x').map(Number);
    const hash = crypto.createHash('sha256').update(`${prompt}|${seedSalt}`).digest();
    const hue = (hash[0] / 255) * 360;
    const c1 = colors[0] ?? hsl(hue, 70, 55);
    const c2 = colors[1] ?? hsl(hue + 40, 75, 40);
    const c3 = colors[2] ?? hsl(hue + 180, 70, 70);
    const shapes = Array.from({ length: 7 }, (_, i) => {
      const x = (hash[(i * 3 + 1) % 32] / 255) * w;
      const y = (hash[(i * 3 + 2) % 32] / 255) * h;
      const r = (0.08 + (hash[(i * 3 + 3) % 32] / 255) * 0.25) * Math.min(w, h);
      return `<circle cx="${x.toFixed(0)}" cy="${y.toFixed(0)}" r="${r.toFixed(0)}" fill="${i % 2 ? c3 : '#ffffff'}" opacity="${(0.08 + (i % 3) * 0.06).toFixed(2)}"/>`;
    }).join('');
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">
      <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${c1}"/><stop offset="1" stop-color="${c2}"/></linearGradient></defs>
      <rect width="100%" height="100%" fill="url(#g)"/>${shapes}
      <rect x="${w * 0.18}" y="${h * 0.22}" width="${w * 0.64}" height="${h * 0.4}" rx="${Math.min(w, h) * 0.05}" fill="#ffffff" opacity="0.12"/>
    </svg>`;
    return sharp(Buffer.from(svg)).png().toBuffer();
  }
  return {
    name: 'demo',
    // The demo artwork can't set type: flyers keep our own text overlay.
    rendersText: false,
    model: 'demo-art',
    isMock: true,
    canEdit: true,
    async generate({ prompt, size, n = 1, colors }) {
      const images = [];
      for (let i = 0; i < n; i++)
        images.push(await draw({ prompt, size, colors, seedSalt: String(i) }));
      return { images, usage: null };
    },
    async edit({ image, images, prompt, size = '1024x1024', n = 1, colors }) {
      // A plain edit tints the picture; with references, demo artwork shows them laid out in it.
      if (!images) {
        const hash = crypto.createHash('sha256').update(prompt).digest();
        const out = await sharp(image)
          .modulate({ hue: hash[0] % 120, saturation: 1.1 })
          .png()
          .toBuffer();
        return { images: [out], usage: null };
      }
      const [w, h] = size.split('x').map(Number);
      const out = [];
      for (let i = 0; i < n; i++) {
        const bg = await draw({ prompt, size, colors, seedSalt: String(i) });
        const box = Math.round(Math.min(w, h) / Math.max(2, images.length + 1));
        const layers = [];
        for (const [k, buf] of images.entries()) {
          const pic = await sharp(buf)
            .resize({ width: box, height: box, fit: 'inside' })
            .png()
            .toBuffer({ resolveWithObject: true });
          const step = w / (images.length + 1);
          layers.push({
            input: pic.data,
            left: Math.max(0, Math.round(step * (k + 1) - pic.info.width / 2)),
            top: Math.round((h - pic.info.height) / 2),
          });
        }
        out.push(await sharp(bg).composite(layers).png().toBuffer());
      }
      return { images: out, usage: null };
    },
  };
}
