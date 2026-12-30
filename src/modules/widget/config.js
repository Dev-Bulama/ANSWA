/**
 * Widget configuration (stored as JSON in bots.widget). Defaults are merged
 * in on read so new options appear for existing bots without a migration.
 */
import { z } from 'zod';

const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const WEEKDAY = [['09:00', '17:00']];

export const DEFAULT_WIDGET = {
  // Appearance
  color: '#0f766e',
  position: 'right',
  theme: 'light',
  launcherIcon: 'chat',
  launcherText: '',
  title: '',
  subtitle: 'We typically reply in a few seconds',
  avatarUrl: '',
  radius: 16,
  // Behaviour
  quickReplies: [],
  openOnLoad: false,
  openDelaySec: 0,
  preChat: {
    enabled: false,
    name: true,
    email: true,
    phone: false,
    required: false,
    thanks: 'Thanks {name}! We’ve got your details. How can we help you today?',
  },
  allowUploads: true,
  allowVoice: true,
  // The assistant answers with a voice note too (D-219): off | voice (when the customer sent one) | always.
  voiceReplies: 'voice',
  sound: true,
  showHuman: true,
  emailTranscript: true,
  rating: true,
  // Ask "How was this chat?" inside the thread when the chat ends (D-140).
  ratingAuto: true,
  // Proactive popups: a message bubble beside the chat button when a rule matches (D-140).
  popups: [],
  whatsappNumber: '',
  phoneNumber: '',
  language: 'auto',
  businessHours: {
    enabled: false,
    timezone: '',
    days: {
      mon: WEEKDAY,
      tue: WEEKDAY,
      wed: WEEKDAY,
      thu: WEEKDAY,
      fri: WEEKDAY,
      sat: [],
      sun: [],
    },
    offlineMessage: 'We’re away right now. Leave a message and we’ll get back to you first thing.',
  },
  // Install
  allowedDomains: [],
  removeBranding: false,
  customCss: '',
};

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM');
const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Use a hex colour like #0f766e');
const domain = z
  .string()
  .trim()
  .toLowerCase()
  .transform((d) => d.replace(/^https?:\/\//, '').replace(/[/:].*$/, ''))
  .pipe(z.string().regex(/^(\*\.)?([a-z0-9-]+\.)+[a-z]{2,}$|^localhost$/, 'Not a valid domain'));
const phone = z
  .string()
  .trim()
  .regex(/^(\+?[0-9 ()-]{7,20})?$/, 'Use an international number like +234 803 000 0000');

export const MAX_POPUPS = 5;
/**
 * One popup rule. `pages`: comma-separated bits of the page address ("/pricing, /shop"); empty = every
 * page. `trigger`: after N seconds, after scrolling N %, or when the mouse leaves the page (desktop).
 * `repeat`: once per visitor, or once per visit (browser tab session).
 */
export const popupSchema = z.object({
  id: z.string().regex(/^[a-zA-Z0-9_-]{1,24}$/),
  enabled: z.boolean().default(true),
  message: z.string().trim().min(1).max(200),
  trigger: z.enum(['time', 'scroll', 'exit']).default('time'),
  delaySec: z.number().int().min(0).max(600).default(10),
  scrollPct: z.number().int().min(10).max(100).default(50),
  pages: z.string().trim().max(300).default(''),
  repeat: z.enum(['once', 'visit']).default('visit'),
});

export const widgetSchema = z
  .object({
    color: hex,
    position: z.enum(['left', 'right']),
    theme: z.enum(['light', 'dark', 'auto']),
    launcherIcon: z.enum(['chat', 'help', 'sparkle', 'avatar']),
    launcherText: z.string().trim().max(40),
    title: z.string().trim().max(60),
    subtitle: z.string().trim().max(120),
    avatarUrl: z.union([
      z.url({ protocol: /^https?$/ }),
      z.string().regex(/^\/files\/public\/[\w./-]+$/, 'Upload a photo or use an https:// link'),
      z.literal(''),
    ]),
    radius: z.number().int().min(0).max(28),
    quickReplies: z.array(z.string().trim().min(1).max(60)).max(6),
    openOnLoad: z.boolean(),
    openDelaySec: z.number().int().min(0).max(120),
    preChat: z
      .object({
        enabled: z.boolean(),
        name: z.boolean(),
        email: z.boolean(),
        phone: z.boolean(),
        required: z.boolean(),
        thanks: z.string().trim().max(300),
      })
      .partial(),
    allowUploads: z.boolean(),
    allowVoice: z.boolean(),
    voiceReplies: z.enum(['off', 'voice', 'always']),
    sound: z.boolean(),
    showHuman: z.boolean(),
    emailTranscript: z.boolean(),
    rating: z.boolean(),
    ratingAuto: z.boolean(),
    popups: z.array(popupSchema).max(MAX_POPUPS),
    whatsappNumber: phone,
    phoneNumber: phone,
    language: z.enum(['auto', 'en', 'fr', 'pcm', 'yo', 'ha', 'ig', 'es']),
    businessHours: z
      .object({
        enabled: z.boolean(),
        timezone: z.string().max(64),
        days: z.partialRecord(z.enum(DAYS), z.array(z.tuple([hhmm, hhmm])).max(3)),
        offlineMessage: z.string().trim().max(300),
      })
      .partial(),
    allowedDomains: z.array(domain).max(20),
    removeBranding: z.boolean(),
    customCss: z.string().max(10_000),
  })
  .partial();

const parse = (v) => (typeof v === 'string' ? JSON.parse(v) : (v ?? {}));

export function widgetConfig(bot) {
  const w = parse(bot.widget);
  return {
    ...DEFAULT_WIDGET,
    ...w,
    preChat: { ...DEFAULT_WIDGET.preChat, ...w.preChat },
    businessHours: {
      ...DEFAULT_WIDGET.businessHours,
      ...w.businessHours,
      days: { ...DEFAULT_WIDGET.businessHours.days, ...w.businessHours?.days },
    },
  };
}

/** Merge a validated patch into the stored config (nested objects merge, arrays replace). */
export function mergeWidget(bot, patch) {
  const cur = widgetConfig(bot);
  return {
    ...cur,
    ...patch,
    preChat: { ...cur.preChat, ...patch.preChat },
    businessHours: {
      ...cur.businessHours,
      ...patch.businessHours,
      days: { ...cur.businessHours.days, ...patch.businessHours?.days },
    },
  };
}

/** Is the business open now in its timezone? Always open when hours are off. */
export function isOpen(hours, timezone, now = new Date()) {
  if (!hours?.enabled) return true;
  const tz = hours.timezone || timezone || 'UTC';
  let parts;
  try {
    parts = Object.fromEntries(
      new Intl.DateTimeFormat('en-US', {
        timeZone: tz,
        weekday: 'short',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      })
        .formatToParts(now)
        .map((p) => [p.type, p.value]),
    );
  } catch {
    return true;
  }
  const day = parts.weekday.slice(0, 3).toLowerCase();
  const mins = Number(parts.hour) * 60 + Number(parts.minute);
  const toMin = (s) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3));
  return (hours.days?.[day] ?? []).some(([a, b]) => mins >= toMin(a) && mins < toMin(b));
}

/** Does `host` match the allow-list? Entries may be exact or "*.example.com". */
export function hostAllowed(host, allowed) {
  if (!allowed?.length) return true;
  const h = String(host || '').toLowerCase();
  return allowed.some((d) =>
    d.startsWith('*.') ? h === d.slice(2) || h.endsWith(d.slice(1)) : h === d || h === `www.${d}`,
  );
}
