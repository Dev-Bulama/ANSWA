/** Content calendar: plan posts, generate a month in one click, export (CSV / iCalendar). */
import { db } from '../../db/knex.js';
import { newPublicId } from '../../lib/ids.js';
import { generateCopy } from './copy.js';

export const PLATFORMS = {
  instagram: 'Instagram',
  facebook: 'Facebook',
  whatsapp_status: 'WhatsApp Status',
  tiktok: 'TikTok',
  x: 'X',
  linkedin: 'LinkedIn',
};

// A month of varied angles; the business's catalogue and services fill them in.
const THEMES = [
  'Meet the team behind {{business}}',
  'Best-seller spotlight: {{item}}',
  'Customer favourite: {{item}}',
  'Behind the scenes at {{business}}',
  'Tip of the week from {{business}}',
  'Weekend special on {{item}}',
  'Why customers choose {{business}}',
  'New this week: {{item}}',
  'How to order or book with {{business}} in 1 minute',
  'Question of the week for our community',
  'Thank-you post for our customers',
  'Throwback: our favourite moment this month',
];

export function serializePost(p, image = null) {
  return {
    id: p.public_id,
    date: String(p.date instanceof Date ? p.date.toISOString() : p.date).slice(0, 10),
    time: p.time,
    platform: p.platform,
    caption: p.caption,
    hashtags: p.hashtags,
    status: p.status,
    image,
  };
}

/** N posts across the month on the chosen weekdays, captions written by the copy generator. */
export async function generateMonth(
  ws,
  user,
  { month, platforms = ['instagram'], weekdays = [1, 3, 5], language = 'en', time = '10:00' },
) {
  const [y, m] = month.split('-').map(Number);
  const days = [];
  for (let d = 1; d <= 31; d++) {
    const dt = new Date(Date.UTC(y, m - 1, d));
    if (dt.getUTCMonth() !== m - 1) break;
    if (weekdays.includes(dt.getUTCDay())) days.push(dt.toISOString().slice(0, 10));
  }
  const products = await db('products')
    .where({ workspace_id: ws.id, status: 'active' })
    .whereNull('deleted_at')
    .orderBy('id')
    .limit(20)
    .pluck('name');
  const services = await db('services')
    .where({ workspace_id: ws.id, status: 'active' })
    .orderBy('id')
    .limit(10)
    .pluck('name');
  const items = [...products, ...services];
  const created = [];
  for (const [i, date] of days.entries()) {
    const topic = THEMES[i % THEMES.length]
      .replace('{{business}}', ws.name)
      .replace('{{item}}', items[i % Math.max(1, items.length)] ?? 'our favourites');
    const [caption] = await generateCopy(ws, user, { kind: 'caption', language, topic });
    const platform = platforms[i % platforms.length];
    const publicId = newPublicId();
    await db('content_posts').insert({
      public_id: publicId,
      workspace_id: ws.id,
      date,
      time,
      platform,
      caption: caption.body,
      hashtags: null,
      status: 'draft',
    });
    created.push(await db('content_posts').where({ public_id: publicId }).first());
  }
  return created;
}

const csvCell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
export function toCsv(posts) {
  return [
    'date,time,platform,status,caption,hashtags',
    ...posts.map((p) =>
      [p.date, p.time ?? '', PLATFORMS[p.platform], p.status, p.caption ?? '', p.hashtags ?? '']
        .map(csvCell)
        .join(','),
    ),
  ].join('\r\n');
}

const icsText = (s) =>
  String(s ?? '')
    .replace(/\\/g, '\\\\')
    .replace(/\n/g, '\\n')
    .replace(/[,;]/g, (c) => `\\${c}`);
export function toIcs(posts, ws, host) {
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    `PRODID:-//${host}//Content calendar//EN`,
    'CALSCALE:GREGORIAN',
  ];
  for (const p of posts) {
    const d = p.date.replace(/-/g, '');
    lines.push(
      'BEGIN:VEVENT',
      `UID:${p.id}@${host}`,
      `DTSTAMP:${new Date().toISOString().replace(/[-:]/g, '').slice(0, 15)}Z`,
      `DTSTART;VALUE=DATE:${d}`,
      `SUMMARY:${icsText(`${PLATFORMS[p.platform]} post · ${ws.name}`)}`,
      `DESCRIPTION:${icsText(p.caption)}`,
      'END:VEVENT',
    );
  }
  lines.push('END:VCALENDAR');
  return lines.map((l) => (l.length > 74 ? l.match(/.{1,74}/g).join('\r\n ') : l)).join('\r\n');
}
