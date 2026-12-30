/** Per-workspace commerce and booking settings (stored in workspaces.settings). */
import { z } from 'zod';
import { db } from '../../db/knex.js';

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
export const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
export const hoursSchema = z.partialRecord(z.enum(DAYS), z.array(z.tuple([hhmm, hhmm])).max(4));

// D-221: restaurants and food vendors (kitchen.js).
export const DEFAULT_KITCHEN = {
  hoursOn: false, // off = orders any time
  hours: {
    mon: [['09:00', '21:00']],
    tue: [['09:00', '21:00']],
    wed: [['09:00', '21:00']],
    thu: [['09:00', '21:00']],
    fri: [['09:00', '22:00']],
    sat: [['10:00', '22:00']],
    sun: [['12:00', '20:00']],
  },
  closedMessage: '',
  prepMinutes: 0, // 0 = don't promise a time
  deliveryMinutes: 0,
  dineIn: { enabled: false, tables: 10 },
};

export const DEFAULT_COMMERCE = {
  enabled: true,
  delivery: true,
  pickup: { enabled: true, address: '', note: 'We’ll message you when it’s ready.' },
  payOnDelivery: false,
  minOrder: 0,
  followUp: {
    enabled: true,
    hours: 4,
    message:
      'Hi {{name}}! Still thinking about {{product}}? I can place the order for you whenever you’re ready.',
  },
  restockMessage: 'Good news: {{product}} is back in stock! Reply here to order.',
  shopEnabled: true,
  // D-198: the online store the AI sets up (/s/:slug). Until setupAt, every active product shows.
  store: {
    name: '',
    tagline: '',
    about: '',
    logoKey: null,
    color: null,
    setupAt: null,
    autoSync: false,
    botId: null, // assistant on the store: a bot's public id, 'none', or null = the first assistant
    offline: false, // store page closed; chat checkouts and order pages keep working
  },
  // D-200: buyers review what they bought from their order page; approve = owner checks first.
  productReviews: { enabled: true, approve: false },
  kitchen: DEFAULT_KITCHEN,
};

export const DEFAULT_BOOKINGS = {
  enabled: true,
  hours: {
    mon: [['09:00', '17:00']],
    tue: [['09:00', '17:00']],
    wed: [['09:00', '17:00']],
    thu: [['09:00', '17:00']],
    fri: [['09:00', '17:00']],
    sat: [['10:00', '14:00']],
  },
  slotStep: 30,
  minNoticeHours: 2,
  maxDaysAhead: 60,
  reminders: { h24: true, h2: true },
  cancelUntilHours: 12,
  allowReschedule: true,
  pageEnabled: true,
  intro: '',
};

export const commerceSettingsSchema = z
  .object({
    enabled: z.boolean(),
    delivery: z.boolean(),
    pickup: z
      .object({ enabled: z.boolean(), address: z.string().max(300), note: z.string().max(300) })
      .partial(),
    payOnDelivery: z.boolean(),
    minOrder: z.number().int().min(0),
    followUp: z
      .object({
        enabled: z.boolean(),
        hours: z.number().int().min(1).max(72),
        message: z.string().max(500),
      })
      .partial(),
    restockMessage: z.string().max(500),
    shopEnabled: z.boolean(),
    productReviews: z.object({ enabled: z.boolean(), approve: z.boolean() }).partial(),
    // D-221: restaurants and food vendors (see kitchen.js).
    kitchen: z
      .object({
        hoursOn: z.boolean(),
        hours: hoursSchema,
        closedMessage: z.string().trim().max(300),
        prepMinutes: z.number().int().min(0).max(600),
        deliveryMinutes: z.number().int().min(0).max(600),
        dineIn: z
          .object({ enabled: z.boolean(), tables: z.number().int().min(1).max(200) })
          .partial(),
      })
      .partial(),
    store: z
      .object({
        name: z.string().trim().max(80),
        tagline: z.string().trim().max(160),
        about: z.string().trim().max(600),
        color: z
          .string()
          .regex(/^#[0-9a-fA-F]{6}$/)
          .nullable(),
        autoSync: z.boolean(),
        botId: z.string().max(26).nullable(),
        offline: z.boolean(),
      })
      .partial(),
  })
  .partial();

export const bookingSettingsSchema = z
  .object({
    enabled: z.boolean(),
    hours: hoursSchema,
    slotStep: z.union([z.literal(10), z.literal(15), z.literal(20), z.literal(30), z.literal(60)]),
    minNoticeHours: z.number().int().min(0).max(168),
    maxDaysAhead: z.number().int().min(1).max(365),
    reminders: z.object({ h24: z.boolean(), h2: z.boolean() }).partial(),
    cancelUntilHours: z.number().int().min(0).max(168),
    allowReschedule: z.boolean(),
    pageEnabled: z.boolean(),
    intro: z.string().max(1000),
  })
  .partial();

const parse = (ws) =>
  typeof ws.settings === 'string' ? JSON.parse(ws.settings) : (ws.settings ?? {});
const merge = (def, cur = {}) => {
  const out = { ...def };
  for (const [k, v] of Object.entries(cur ?? {}))
    out[k] =
      v &&
      typeof v === 'object' &&
      !Array.isArray(v) &&
      def[k] &&
      typeof def[k] === 'object' &&
      !Array.isArray(def[k]) &&
      k !== 'hours'
        ? { ...def[k], ...v }
        : v;
  return out;
};

export const commerceSettings = (ws) => merge(DEFAULT_COMMERCE, parse(ws).commerce);
export const bookingSettings = (ws) => merge(DEFAULT_BOOKINGS, parse(ws).bookings);

export async function saveSettings(ws, key, patch) {
  const fresh = await db('workspaces').where({ id: ws.id }).first('settings');
  const all = parse(fresh);
  all[key] = merge(all[key] ?? {}, patch);
  await db('workspaces')
    .where({ id: ws.id })
    .update({ settings: JSON.stringify(all) });
  return key === 'commerce' ? merge(DEFAULT_COMMERCE, all[key]) : merge(DEFAULT_BOOKINGS, all[key]);
}
