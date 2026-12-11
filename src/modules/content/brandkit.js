/** Brand Kit (workspaces.settings.brandKit): logo, colours, fonts, tone, applied to every generation. */
import { z } from 'zod';
import { db } from '../../db/knex.js';

const json = (v) => (typeof v === 'string' ? JSON.parse(v) : (v ?? {}));
const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/);

export const FONTS = {
  inter: {
    label: 'Inter (modern sans)',
    bold: 'Inter-Bold.otf',
    regular: 'Inter-Regular.otf',
    family: 'Inter',
  },
  serif: {
    label: 'Serif (classic)',
    bold: 'DejaVuSerif-Bold.ttf',
    regular: 'DejaVuSerif-Bold.ttf',
    family: 'DejaVu Serif',
  },
};
export const TONES = ['friendly', 'professional', 'playful', 'luxury', 'bold'];

export const DEFAULT_BRAND_KIT = {
  logoFileId: null,
  colors: ['#4f46e5', '#0f172a', '#f59e0b'],
  font: 'inter',
  tone: 'friendly',
  applyLogo: true,
  logoPosition: 'top-right',
  tagline: '',
  // Printed in the contact bar of flyers, ads and statuses (falls back to the business profile).
  phone: '',
  location: '',
};

export const brandKitSchema = z
  .object({
    colors: z.array(hex).min(1).max(5),
    font: z.enum(Object.keys(FONTS)),
    tone: z.enum(TONES),
    applyLogo: z.boolean(),
    logoPosition: z.enum(['top-left', 'top-right', 'bottom-left', 'bottom-right']),
    tagline: z.string().trim().max(80),
    phone: z.string().trim().max(40),
    location: z.string().trim().max(80),
  })
  .partial();

export function brandKit(ws) {
  return { ...DEFAULT_BRAND_KIT, ...(json(ws.settings).brandKit ?? {}) };
}

export async function saveBrandKit(ws, patch) {
  const fresh = await db('workspaces').where({ id: ws.id }).first('settings');
  const all = json(fresh.settings);
  all.brandKit = { ...(all.brandKit ?? {}), ...patch };
  await db('workspaces')
    .where({ id: ws.id })
    .update({ settings: JSON.stringify(all) });
  return { ...DEFAULT_BRAND_KIT, ...all.brandKit };
}
