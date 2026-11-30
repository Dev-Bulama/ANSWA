/**
 * Can we contact this person now? Do-not-contact list, STOP opt-outs, consent
 * for marketing, and quiet hours in the recipient's timezone (D-064).
 */
import { db } from '../../db/knex.js';
import { newPublicId } from '../../lib/ids.js';
import { normalizePhone } from '../../lib/phone.js';
import { addDays, zonedParts, zonedToUtc } from '../bookings/time.js';
import { complianceSettings } from './settings.js';

/** Best-guess timezone from a phone number's country code (falls back to the business's). */
const PREFIX_TZ = [
  ['+234', 'Africa/Lagos'],
  ['+233', 'Africa/Accra'],
  ['+254', 'Africa/Nairobi'],
  ['+27', 'Africa/Johannesburg'],
  ['+44', 'Europe/London'],
  ['+353', 'Europe/Dublin'],
  ['+971', 'Asia/Dubai'],
];
/** US/Canada area codes by zone (most populous codes; unknown codes fall back to the business's zone). */
const NANP = {
  'America/New_York':
    '201 202 203 207 212 215 216 220 223 227 229 231 234 239 240 248 252 256 267 269 272 276 301 302 304 305 313 315 321 330 332 336 339 340 347 351 352 386 401 404 407 410 412 413 434 440 443 445 470 475 478 484 502 508 513 516 517 518 540 551 561 567 570 571 585 586 603 607 609 610 614 616 617 631 646 656 667 678 680 681 689 703 704 706 716 717 718 724 727 732 734 740 754 757 762 770 772 774 781 786 802 803 804 810 813 828 838 843 845 848 856 857 859 860 862 863 864 878 904 908 910 914 917 919 929 934 937 941 947 954 959 973 978 980 984 989 416 437 438 450 514 579 581 613 647 705 819 905',
  'America/Chicago':
    '205 210 214 217 218 219 224 225 251 254 262 270 281 309 312 314 316 318 319 320 325 331 334 337 346 361 364 402 405 409 414 417 430 432 469 479 501 504 507 512 515 531 563 573 580 601 605 608 612 615 618 620 630 636 641 651 660 662 682 701 708 712 713 715 726 731 737 763 769 773 779 785 806 815 816 817 830 832 847 870 872 901 903 913 918 920 931 936 940 952 956 972 979 985 204 306 431',
  'America/Denver': '303 307 385 406 435 505 575 719 720 801 915 970 983 403 587 780 825',
  'America/Phoenix': '480 520 602 623 928',
  'America/Los_Angeles':
    '206 209 213 253 279 310 323 341 360 408 415 424 425 442 503 509 510 530 541 559 562 564 619 626 628 650 657 661 669 702 707 714 725 747 760 775 805 818 820 831 858 909 916 925 949 951 971 236 250 604 672 778',
  'America/Anchorage': '907',
  'Pacific/Honolulu': '808',
};
const AREA_TZ = new Map(
  Object.entries(NANP).flatMap(([tz, codes]) => codes.split(' ').map((c) => [c, tz])),
);

export function recipientTimezone(e164, fallback = 'UTC') {
  const n = String(e164 ?? '');
  if (n.startsWith('+1') && n.length === 12) return AREA_TZ.get(n.slice(2, 5)) ?? fallback;
  const hit = PREFIX_TZ.find(([p]) => n.startsWith(p));
  return hit ? hit[1] : fallback;
}

/** Next allowed time if `now` falls in quiet hours (in tz), else null. */
export function quietUntil(now, tz, { start, end }) {
  const p = zonedParts(now, tz);
  const inQuiet = start > end ? p.time >= start || p.time < end : p.time >= start && p.time < end;
  if (!inQuiet) return null;
  const day = start > end && p.time >= start ? addDays(p.date, 1) : p.date;
  return zonedToUtc(day, end, tz);
}

export async function isDnc(workspaceId, { phone, email }) {
  const values = [phone, email?.toLowerCase()].filter(Boolean);
  if (!values.length) return false;
  return Boolean(
    await db('dnc_entries')
      .where({ workspace_id: workspaceId })
      .whereIn('value', values)
      .first('id'),
  );
}

export async function addDnc(
  workspaceId,
  { value, reason = null, source = 'manual' },
  country = 'NG',
) {
  const isEmail = String(value).includes('@');
  const v = isEmail ? String(value).trim().toLowerCase() : normalizePhone(value, country);
  if (!v) return null;
  await db.raw(
    'INSERT IGNORE INTO dnc_entries (public_id, workspace_id, value, kind, reason, source) VALUES (?,?,?,?,?,?)',
    [newPublicId(), workspaceId, v, isEmail ? 'email' : 'phone', reason, source],
  );
  return v;
}

/**
 * @param {'transactional'|'marketing'} purpose transactional = replying to someone who contacted
 *   us (a call, a form, a chat); marketing needs recorded consent.
 * @returns {Promise<{ok: boolean, reason?: string, notBefore?: Date}>}
 */
export async function canContact(
  ws,
  {
    phone = null,
    email = null,
    contactId = null,
    channel = 'sms',
    purpose = 'transactional',
    now = new Date(),
  },
) {
  if (await isDnc(ws.id, { phone, email }))
    return { ok: false, reason: 'On the do-not-contact list' };
  if (phone && ['sms', 'whatsapp', 'call'].includes(channel)) {
    const out = await db('contact_channels')
      .where({ workspace_id: ws.id, address: phone })
      .whereNotNull('opted_out_at')
      .first('id');
    if (out && channel !== 'call') return { ok: false, reason: 'Replied STOP' };
  }
  if (purpose === 'marketing') {
    const latest = contactId
      ? await db('consents')
          .where({ workspace_id: ws.id, contact_id: contactId })
          .whereIn('channel', [channel === 'call' ? 'voice' : channel, 'all'])
          .where('purpose', 'marketing')
          .orderBy('id', 'desc')
          .first('status')
      : null;
    if (latest?.status !== 'granted')
      return { ok: false, reason: 'No marketing consent on record' };
  }
  const c = complianceSettings(ws);
  if (c.quietHours.enabled && phone) {
    const until = quietUntil(now, recipientTimezone(phone, ws.timezone || 'UTC'), c.quietHours);
    if (until) return { ok: false, reason: 'Quiet hours where they are', notBefore: until };
  }
  return { ok: true };
}
