/** Per-workspace receptionist and compliance settings (in workspaces.settings). */
import { z } from 'zod';
import { db } from '../../db/knex.js';
import { bookingSettings } from '../commerce/settings.js';
import { zonedParts } from '../bookings/time.js';

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const phone = z
  .string()
  .trim()
  .regex(/^\+?[0-9 ()-]{7,20}$/, 'A phone number with country code');

export const DEFAULT_RECEPTIONIST = {
  enabled: true,
  engine: 'auto', // auto = realtime voice when available, otherwise the IVR
  botId: null,
  voice: 'alloy',
  // Voicebip lines (D-154): the catalogue voice_id the agent speaks with; '' = Voicebip's default.
  phoneVoice: '',
  language: 'en-US',
  style: 'friendly',
  greeting: 'Thanks for calling {{business}}! I’m the virtual assistant. How can I help you today?',
  aiDisclosure: true,
  recording: { enabled: true, disclosure: 'This call may be recorded.' },
  whenOpen: 'ai', // ai | forward_then_ai | forward
  whenClosed: 'ai', // ai | voicemail
  forwardTo: '',
  ringSeconds: 20,
  transfer: {
    enabled: true,
    number: '',
    keywords: [
      'emergency',
      'urgent',
      'manager',
      'a person',
      'a human',
      'real person',
      'representative',
    ],
    vipNumbers: [],
  },
  voicemailGreeting:
    'Sorry we can’t take your call right now. Please leave your name, number and a short message after the tone, and we’ll call you back.',
  missedCallTextBack: {
    enabled: true,
    message:
      'Hi! Sorry we missed your call at {{business}}. How can we help? Reply here and we’ll get right back to you.',
  },
  alerts: { email: true, push: true, sms: '' },
  avgJobValue: 0,
  // Callers the business never wants the AI to answer (D-129): dropped before any minute is used.
  blockedNumbers: [],
};

export const receptionistSchema = z
  .object({
    enabled: z.boolean(),
    engine: z.enum(['auto', 'realtime', 'ivr']),
    botId: z.string().nullable(),
    voice: z.string().max(40),
    phoneVoice: z.string().trim().max(120),
    language: z.string().regex(/^[a-z]{2}(-[A-Z]{2})?$/),
    style: z.enum(['friendly', 'professional', 'calm', 'energetic']),
    greeting: z.string().trim().min(5).max(400),
    aiDisclosure: z.boolean(),
    recording: z.object({ enabled: z.boolean(), disclosure: z.string().trim().max(200) }).partial(),
    whenOpen: z.enum(['ai', 'forward_then_ai', 'forward']),
    whenClosed: z.enum(['ai', 'voicemail']),
    forwardTo: z.union([phone, z.literal('')]),
    ringSeconds: z.number().int().min(5).max(60),
    transfer: z
      .object({
        enabled: z.boolean(),
        number: z.union([phone, z.literal('')]),
        keywords: z.array(z.string().trim().min(2).max(40)).max(30),
        vipNumbers: z.array(phone).max(50),
      })
      .partial(),
    voicemailGreeting: z.string().trim().min(5).max(400),
    missedCallTextBack: z
      .object({ enabled: z.boolean(), message: z.string().trim().min(5).max(320) })
      .partial(),
    alerts: z
      .object({ email: z.boolean(), push: z.boolean(), sms: z.union([phone, z.literal('')]) })
      .partial(),
    avgJobValue: z.number().int().min(0).max(1e12),
    blockedNumbers: z.array(phone).max(200),
  })
  .partial();

export const DEFAULT_COMPLIANCE = {
  quietHours: { enabled: true, start: '21:00', end: '08:00' },
  formConsentText:
    'By submitting, you agree that {{business}} may contact you by phone, SMS or WhatsApp about your enquiry. Reply STOP to opt out.',
  speedToLead: {
    enabled: true,
    channels: ['sms'],
    call: false,
    message:
      'Hi {{name}}, thanks for contacting {{business}}! I’m the virtual assistant. How can we help? You can reply here or call us back on this number.',
  },
};
export const complianceSchema = z
  .object({
    quietHours: z.object({ enabled: z.boolean(), start: hhmm, end: hhmm }).partial(),
    formConsentText: z.string().trim().min(10).max(500),
    speedToLead: z
      .object({
        enabled: z.boolean(),
        channels: z.array(z.enum(['sms', 'whatsapp'])).max(2),
        call: z.boolean(),
        message: z.string().trim().min(5).max(320),
      })
      .partial(),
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
      !Array.isArray(def[k])
        ? { ...def[k], ...v }
        : v;
  return out;
};
export const receptionistSettings = (ws) => merge(DEFAULT_RECEPTIONIST, parse(ws).receptionist);
export const complianceSettings = (ws) => merge(DEFAULT_COMPLIANCE, parse(ws).compliance);

export async function saveSection(ws, key, patch) {
  const fresh = await db('workspaces').where({ id: ws.id }).first('settings');
  const all = parse(fresh);
  all[key] = merge(all[key] ?? {}, patch);
  await db('workspaces')
    .where({ id: ws.id })
    .update({ settings: JSON.stringify(all) });
  return merge(key === 'receptionist' ? DEFAULT_RECEPTIONIST : DEFAULT_COMPLIANCE, all[key]);
}

/** Is the business open right now (booking hours = business hours)? */
export function isOpen(ws, now = new Date()) {
  const hours = bookingSettings(ws).hours;
  const p = zonedParts(now, ws.timezone || 'UTC');
  return (hours[p.weekday] ?? []).some(([a, b]) => p.time >= a && p.time < b);
}

export const fill = (t, vars) => String(t ?? '').replace(/\{\{(\w+)\}\}/g, (_, k) => vars[k] ?? '');
