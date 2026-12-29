/**
 * Bulk SMS (D-156): one page to text many people at once. It is a normal SMS campaign underneath, so
 * consent, STOP replies, quiet hours, throttling, link tracking and the report all work as for campaigns.
 *
 * Audiences: pasted or imported numbers (saved to Contacts with a "Bulk SMS" tag; the business confirms
 * these people agreed to get texts, which is recorded as their consent), a tag, or every contact with a
 * phone number. On platform SMS the send needs enough allowance + prepaid credits up front.
 */
import { db } from '../../db/knex.js';
import { AppError } from '../../lib/errors.js';
import { newPublicId } from '../../lib/ids.js';
import { normalizePhone } from '../../lib/phone.js';
import { scoped } from '../../lib/tenantRepo.js';
import { smsUsage } from './platform-sms.js';
import { enqueue } from '../../jobs/queue.js';
import { registerJob } from '../../jobs/registry.js';
import { smsSegments } from '../campaigns/personalize.js';

export const MAX_NUMBERS = 10_000;
// Network pages (₦ or emoji make a page 70 characters, not 160), D-214 audit.
const pagesOf = (text) => smsSegments(text);

/** The SMS channel to send on: the one chosen, else the first active SMS channel. */
async function smsChannel(ws, channelId) {
  const q = db('channels').where({ workspace_id: ws.id, type: 'sms', status: 'active' });
  const ch = channelId
    ? await q.clone().where({ public_id: channelId }).first()
    : await q.clone().orderBy('id').first();
  if (!ch)
    throw new AppError('NO_CHANNEL', 'Connect SMS first (Channels → SMS), then send.', 409, {
      cta: { label: 'Connect SMS', href: 'channels' },
    });
  return ch;
}

/** Valid, unique phone numbers from pasted text or a CSV. */
async function numbersFrom(ws, text) {
  const { parseContacts } = await import('../growth/service.js');
  const { entries, invalid } = parseContacts(text);
  const seen = new Map();
  for (const e of entries) {
    const phone = e.phone ? normalizePhone(e.phone, ws.country || 'NG') : null;
    if (phone && !seen.has(phone)) seen.set(phone, e.name);
    else if (!phone) invalid.push(e.email ?? '');
  }
  return { people: [...seen].map(([phone, name]) => ({ phone, name })), invalid };
}

async function ensureTag(ws, tagName) {
  await db.raw('INSERT IGNORE INTO tags (public_id, workspace_id, name, color) VALUES (?,?,?,?)', [
    newPublicId(),
    ws.id,
    tagName,
    'green',
  ]);
  return scoped(db, ws.id).table('tags').where({ name: tagName }).first('id', 'public_id');
}

/** Save pasted people to Contacts under one tag, with their consent when the business confirmed it. */
async function importPeople(ws, people, { tagName, consent, userId }) {
  const repo = scoped(db, ws.id);
  const tag = await ensureTag(ws, tagName);
  for (const p of people) {
    let c = await repo
      .table('contacts')
      .where({ phone_e164: p.phone })
      .whereNull('deleted_at')
      .first();
    if (!c) {
      const [id] = await repo.insert('contacts', {
        public_id: newPublicId(),
        name: p.name ? String(p.name).slice(0, 200) : null,
        phone_e164: p.phone,
        lifecycle: 'lead',
        source: 'bulk_sms',
        last_seen_at: new Date(),
      });
      c = { id };
    }
    await db.raw(
      'INSERT IGNORE INTO contact_channels (workspace_id, contact_id, type, address) VALUES (?,?,?,?)',
      [ws.id, c.id, 'sms', p.phone],
    );
    await db.raw(
      'INSERT IGNORE INTO contact_tags (workspace_id, contact_id, tag_id) VALUES (?,?,?)',
      [ws.id, c.id, tag.id],
    );
    if (consent) {
      // Never overrule someone who said no (STOP or a revoked consent).
      const latest = await db('consents')
        .where({ workspace_id: ws.id, contact_id: c.id, purpose: 'marketing' })
        .whereIn('channel', ['sms', 'all'])
        .orderBy('id', 'desc')
        .first('status');
      if (!latest)
        await repo.insert('consents', {
          contact_id: c.id,
          channel: 'sms',
          purpose: 'marketing',
          status: 'granted',
          source: 'bulk_sms_import',
          wording: 'The business confirmed this person agreed to receive texts from it.',
          recorded_by: userId,
        });
    }
  }
  return tag.public_id;
}

/**
 * Estimate (`dryRun`) or send a bulk SMS. Returns { recipients, pages, needed, allowanceLeft, credits,
 * enough, invalid, campaign? }.
 */
export async function bulkSms(
  ws,
  {
    audience,
    numbers,
    tagId,
    message,
    channelId,
    consent,
    name,
    respectQuietHours,
    dryRun,
    userId,
  },
) {
  const campaigns = await import('../campaigns/service.js');
  const ch = await smsChannel(ws, channelId);
  const pages = pagesOf(message);
  let filters;
  let people = [];
  let invalid = [];
  if (audience === 'numbers') {
    ({ people, invalid } = await numbersFrom(ws, numbers));
    if (!people.length)
      throw new AppError('VALIDATION_FAILED', 'Add at least one phone number', 422, {
        details: { fields: { numbers: 'Add phone numbers, one per line, or import a file' } },
      });
    if (people.length > MAX_NUMBERS)
      throw new AppError(
        'VALIDATION_FAILED',
        `Up to ${MAX_NUMBERS.toLocaleString('en')} numbers at a time`,
        422,
        {
          details: {
            fields: { numbers: `Up to ${MAX_NUMBERS.toLocaleString('en')} numbers at a time` },
          },
        },
      );
    if (!consent && !dryRun)
      throw new AppError(
        'VALIDATION_FAILED',
        'Please confirm these people agreed to get texts',
        422,
        {
          details: { fields: { consent: 'Only text people who agreed to hear from you' } },
        },
      );
  } else if (audience === 'tag') {
    const tag = await scoped(db, ws.id)
      .table('tags')
      .where({ public_id: tagId })
      .first('public_id');
    if (!tag)
      throw new AppError('VALIDATION_FAILED', 'Pick a tag', 422, {
        details: { fields: { tagId: 'Pick a tag' } },
      });
    filters = { tags: [tag.public_id], hasPhone: true };
  } else filters = { hasPhone: true };

  // How many will get it: pasted numbers all do (once imported with consent); else the campaign preview.
  let recipients = people.length;
  const excluded = {};
  if (audience !== 'numbers') {
    const { query } = await campaigns.audienceQuery(ws, { filters });
    const contacts = await query.select('contacts.*').limit(MAX_NUMBERS * 5);
    recipients = 0;
    for (const ct of contacts) {
      const e = await campaigns.eligibility(ws, 'sms', ct, { quietHours: respectQuietHours });
      if (e.ok || e.notBefore) recipients++;
      else excluded[e.reason] = (excluded[e.reason] ?? 0) + 1;
    }
  }
  const total = recipients * pages;
  const platform = ch.provider === 'platform_sms';
  const u = platform ? await smsUsage(ws) : null;
  const unlimited = !platform || u.limit == null;
  const allowanceLeft = unlimited ? null : u.left;
  const credits = platform ? u.credits : null;
  const needed = unlimited ? 0 : Math.max(0, total - u.left);
  const enough = unlimited || needed <= u.credits;
  const summary = {
    channel: { id: ch.public_id, name: ch.name, platform },
    recipients,
    pages,
    total,
    allowanceLeft,
    credits,
    needed,
    enough,
    excluded,
    invalid: invalid.filter(Boolean).slice(0, 20),
    invalidCount: invalid.filter(Boolean).length,
  };
  if (dryRun) return summary;
  if (!recipients)
    throw new AppError('NO_RECIPIENTS', 'Nobody in this list can get marketing texts yet.', 422, {
      details: { excluded },
    });
  if (!enough)
    throw new AppError(
      'SMS_CREDITS',
      `This needs ${needed.toLocaleString('en')} more SMS credits than you have. Buy credits, then send.`,
      402,
      { details: { needed, credits } },
    );

  const label =
    name?.trim() || `Bulk SMS ${new Date().toISOString().slice(0, 16).replace('T', ' ')}`;
  const tagName = `Bulk SMS · ${label}`.slice(0, 64);
  if (audience === 'numbers')
    filters = { tags: [(await ensureTag(ws, tagName)).public_id], hasPhone: true };
  const publicId = newPublicId();
  const [id] = await scoped(db, ws.id).insert('campaigns', {
    public_id: publicId,
    name: label.slice(0, 160),
    channel_type: 'sms',
    channel_id: ch.id,
    audience: JSON.stringify({ filters }),
    ab_split: 0,
    throttle_per_minute: 120,
    respect_quiet_hours: respectQuietHours,
    attribution_days: 7,
    created_by: userId,
  });
  const c = await db('campaigns').where({ id }).first();
  await campaigns.saveVariants(ws, c, [{ key: 'A', body: message, templateVars: [] }]);
  // Saving thousands of pasted numbers takes longer than a web request may last (the host cuts it at
  // about a minute): a job saves them, then launches (D-214 audit).
  if (audience === 'numbers') {
    await enqueue(
      'messaging.bulk.launch',
      { workspaceId: ws.id, campaignId: id, people, tagName, consent, userId },
      { workspaceId: ws.id, timeoutS: 900 },
    );
    return { ...summary, campaign: { id: publicId, name: c.name }, preparing: true };
  }
  await campaigns.launch(ws, c, { userId });
  return { ...summary, campaign: { id: publicId, name: c.name } };
}

registerJob(
  'messaging.bulk.launch',
  async ({ workspaceId, campaignId, people, tagName, consent, userId }) => {
    const ws = await db('workspaces').where({ id: workspaceId }).first();
    const c = await db('campaigns').where({ id: campaignId, workspace_id: workspaceId }).first();
    if (!ws || !c || c.status !== 'draft') return;
    await importPeople(ws, people, { tagName, consent, userId });
    const campaigns = await import('../campaigns/service.js');
    await campaigns.launch(ws, c, { userId });
  },
);

/** Growth Agent statuses that mean the business showed interest (replied, clicked, bought). */
export const INTERESTED = ['replied', 'clicked', 'signed_up', 'converted'];
const NEVER = ['unsubscribed', 'bounced'];

/**
 * Phone numbers the Growth Agent found, ready for the Bulk SMS numbers box (D-157): one "phone, name" line
 * each, de-duplicated, without unsubscribed/bounced prospects or numbers on the do-not-contact list.
 * `which`: 'interested' (replied, clicked or bought) or 'all'. Optional `category`.
 */
export async function growthNumbers(ws, { which = 'interested', category = null } = {}) {
  const repo = scoped(db, ws.id);
  let q = repo
    .table('growth_prospects')
    .whereNotNull('phone')
    .whereNot('phone', '')
    .whereNotIn('status', NEVER);
  if (which === 'interested') q = q.whereIn('status', INTERESTED);
  if (category) q = q.where('category', category);
  const rows = await q.orderBy('id', 'desc').limit(MAX_NUMBERS).select('phone', 'name', 'category');
  const dnc = new Set(await db('dnc_entries').where({ workspace_id: ws.id }).pluck('value'));
  const seen = new Map();
  for (const r of rows) {
    const phone = normalizePhone(r.phone, ws.country || 'NG');
    if (phone && !dnc.has(phone) && !seen.has(phone))
      seen.set(
        phone,
        String(r.name ?? '')
          .replace(/[,\n\r]+/g, ' ')
          .trim()
          .slice(0, 80),
      );
  }
  const counts = await repo
    .table('growth_prospects')
    .whereNotNull('phone')
    .whereNot('phone', '')
    .whereNotIn('status', NEVER)
    .select(
      db.raw(`SUM(status IN (${INTERESTED.map(() => '?').join(',')})) AS interested`, INTERESTED),
    )
    .count({ all: '*' })
    .first();
  const categories = await repo
    .table('growth_prospects')
    .whereNotNull('phone')
    .whereNot('phone', '')
    .whereNotNull('category')
    .distinct('category')
    .orderBy('category')
    .pluck('category');
  return {
    count: seen.size,
    text: [...seen].map(([p, n]) => (n ? `${p}, ${n}` : p)).join('\n'),
    totals: { interested: Number(counts?.interested ?? 0), all: Number(counts?.all ?? 0) },
    categories,
  };
}
