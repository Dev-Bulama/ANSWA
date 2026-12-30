/**
 * Bulk email (D-215): the email twin of Bulk SMS. Paste or import email addresses (or pick a tag / all
 * contacts), write a subject and message, check, send. It is a normal email campaign underneath, so
 * consent, unsubscribe links, suppression of bounced addresses, open/click tracking, the monthly
 * `campaign_emails` allowance and the report all work as for campaigns.
 *
 * Pasted people are saved to Contacts under a "Bulk email · <name>" tag. The business confirms they
 * agreed to hear from it, which is recorded as their email consent (never overruling an earlier "no").
 */
import { db } from '../../db/knex.js';
import { AppError } from '../../lib/errors.js';
import { newPublicId } from '../../lib/ids.js';
import { scoped } from '../../lib/tenantRepo.js';
import { enqueue } from '../../jobs/queue.js';
import { registerJob } from '../../jobs/registry.js';
import { getSetting } from '../platform/settings.service.js';

export const MAX_EMAILS = 20_000;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/** Valid, unique addresses (with names when given) from pasted text or a CSV. */
export async function emailsFrom(text) {
  const { parseContacts } = await import('../growth/service.js');
  const { entries, invalid } = parseContacts(text);
  const seen = new Map();
  for (const e of entries) {
    const email = e.email && EMAIL_RE.test(e.email) ? e.email.toLowerCase().slice(0, 191) : null;
    if (email && !seen.has(email)) seen.set(email, e.name);
    else if (!email) invalid.push(e.phone ?? '');
  }
  return { people: [...seen].map(([email, name]) => ({ email, name })), invalid };
}

async function ensureTag(ws, tagName) {
  await db.raw('INSERT IGNORE INTO tags (public_id, workspace_id, name, color) VALUES (?,?,?,?)', [
    newPublicId(),
    ws.id,
    tagName,
    'blue',
  ]);
  return scoped(db, ws.id).table('tags').where({ name: tagName }).first('id', 'public_id');
}

/** Save pasted people to Contacts under one tag, with email consent when the business confirmed it. */
export async function importEmailPeople(ws, people, { tagName, consent, userId }) {
  const repo = scoped(db, ws.id);
  const tag = await ensureTag(ws, tagName);
  for (const p of people) {
    let c = await repo.table('contacts').where({ email: p.email }).whereNull('deleted_at').first();
    if (!c) {
      const [id] = await repo.insert('contacts', {
        public_id: newPublicId(),
        name: p.name ? String(p.name).slice(0, 160) : null,
        email: p.email,
        lifecycle: 'lead',
        source: 'bulk_email',
        last_seen_at: new Date(),
      });
      c = { id };
    }
    await db.raw(
      'INSERT IGNORE INTO contact_tags (workspace_id, contact_id, tag_id) VALUES (?,?,?)',
      [ws.id, c.id, tag.id],
    );
    if (consent) {
      const latest = await db('consents')
        .where({ workspace_id: ws.id, contact_id: c.id, purpose: 'marketing' })
        .whereIn('channel', ['email', 'all'])
        .orderBy('id', 'desc')
        .first('status');
      if (!latest)
        await repo.insert('consents', {
          contact_id: c.id,
          channel: 'email',
          purpose: 'marketing',
          status: 'granted',
          source: 'bulk_email_import',
          wording: 'The business confirmed this person agreed to receive emails from it.',
          recorded_by: userId,
        });
    }
  }
  return tag.public_id;
}

/** Pasted addresses that won't get it: bounced/spam-reported before, or said no to emails. */
async function blockedAmong(ws, people) {
  const out = { suppressed: 0, optedOut: 0 };
  for (let i = 0; i < people.length; i += 1000) {
    const emails = people.slice(i, i + 1000).map((p) => p.email);
    const sup = await db('email_suppressions')
      .where({ workspace_id: ws.id })
      .whereIn('address', emails)
      .pluck('address');
    out.suppressed += sup.length;
    const supSet = new Set(sup);
    const ids = await db('contacts')
      .where({ workspace_id: ws.id })
      .whereIn('email', emails)
      .whereNull('deleted_at')
      .select('id', 'email');
    for (const c of ids) {
      if (supSet.has(c.email)) continue;
      const latest = await db('consents')
        .where({ workspace_id: ws.id, contact_id: c.id, purpose: 'marketing' })
        .whereIn('channel', ['email', 'all'])
        .orderBy('id', 'desc')
        .first('status');
      if (latest?.status === 'revoked') out.optedOut++;
    }
  }
  return out;
}

/**
 * Estimate (`dryRun`) or send a bulk email. Returns { recipients, allowance, sender, excluded, invalid,
 * campaign? }.
 */
export async function bulkEmail(
  ws,
  { audience, emails, tagId, subject, message, consent, name, dryRun, userId },
) {
  const campaigns = await import('./service.js');
  const { emailAllowance, ownSendingDomain } = await import('./email.js');
  let filters;
  let people = [];
  let invalid = [];
  const excluded = {};
  let recipients = 0;
  if (audience === 'emails') {
    ({ people, invalid } = await emailsFrom(emails));
    if (!people.length)
      throw new AppError('VALIDATION_FAILED', 'Add at least one email address', 422, {
        details: { fields: { emails: 'Add email addresses, one per line, or import a file' } },
      });
    if (people.length > MAX_EMAILS) {
      const msg = `Up to ${MAX_EMAILS.toLocaleString('en')} addresses at a time`;
      throw new AppError('VALIDATION_FAILED', msg, 422, { details: { fields: { emails: msg } } });
    }
    if (!consent && !dryRun)
      throw new AppError(
        'VALIDATION_FAILED',
        'Please confirm these people agreed to get emails from you',
        422,
        { details: { fields: { consent: 'Only email people who agreed to hear from you' } } },
      );
    const b = await blockedAmong(ws, people);
    if (b.suppressed) excluded['Email bounced or was reported as spam before'] = b.suppressed;
    if (b.optedOut) excluded['Unsubscribed from your emails'] = b.optedOut;
    recipients = people.length - b.suppressed - b.optedOut;
  } else {
    if (audience === 'tag') {
      const tag = await scoped(db, ws.id)
        .table('tags')
        .where({ public_id: tagId ?? '' })
        .first('public_id');
      if (!tag)
        throw new AppError('VALIDATION_FAILED', 'Pick a tag', 422, {
          details: { fields: { tagId: 'Pick a tag' } },
        });
      filters = { tags: [tag.public_id], hasEmail: true };
    } else filters = { hasEmail: true };
    const { query } = await campaigns.audienceQuery(ws, { filters });
    const contacts = await query.select('contacts.*').limit(MAX_EMAILS * 5);
    for (const ct of contacts) {
      const e = await campaigns.eligibility(ws, 'email', ct);
      if (e.ok) recipients++;
      else excluded[e.reason] = (excluded[e.reason] ?? 0) + 1;
    }
  }
  const allowance = await emailAllowance(ws);
  const own = await ownSendingDomain(ws);
  const sender = own
    ? { address: own.address, own: true }
    : { address: (await getSetting('email')).fromEmail, own: false };
  const enough = allowance.left == null || recipients <= allowance.left;
  const summary = {
    recipients,
    allowance,
    enough,
    sender,
    excluded,
    invalid: invalid.filter(Boolean).slice(0, 20),
    invalidCount: invalid.filter(Boolean).length,
  };
  if (dryRun) return summary;
  if (!recipients)
    throw new AppError('NO_RECIPIENTS', 'Nobody in this list can get marketing emails yet.', 422, {
      details: { excluded },
    });
  if (!enough)
    throw new AppError(
      'PLAN_LIMIT',
      `This sends ${recipients.toLocaleString('en')} emails but only ${allowance.left.toLocaleString('en')} are left on your plan this month. Upgrade, or send to fewer people.`,
      402,
      { cta: ['upgrade'], details: { limit: 'campaign_emails', max: allowance.limit } },
    );

  const label =
    name?.trim() || `Bulk email ${new Date().toISOString().slice(0, 16).replace('T', ' ')}`;
  const tagName = `Bulk email · ${label}`.slice(0, 64);
  if (audience === 'emails')
    filters = { tags: [(await ensureTag(ws, tagName)).public_id], hasEmail: true };
  const publicId = newPublicId();
  const [id] = await scoped(db, ws.id).insert('campaigns', {
    public_id: publicId,
    name: label.slice(0, 160),
    channel_type: 'email',
    channel_id: null,
    audience: JSON.stringify({ filters }),
    ab_split: 0,
    throttle_per_minute: 120,
    respect_quiet_hours: false,
    attribution_days: 7,
    created_by: userId,
  });
  const c = await db('campaigns').where({ id }).first();
  await campaigns.saveVariants(ws, c, [{ key: 'A', subject, body: message, templateVars: [] }]);
  // Saving thousands of pasted addresses can outlast a web request: a job saves them, then launches.
  if (audience === 'emails') {
    await enqueue(
      'campaigns.bulkEmail.launch',
      { workspaceId: ws.id, campaignId: id, people, tagName, consent, userId },
      { workspaceId: ws.id, timeoutS: 900 },
    );
    return { ...summary, campaign: { id: publicId, name: c.name }, preparing: true };
  }
  await campaigns.launch(ws, c, { userId });
  return { ...summary, campaign: { id: publicId, name: c.name } };
}

registerJob(
  'campaigns.bulkEmail.launch',
  async ({ workspaceId, campaignId, people, tagName, consent, userId }) => {
    const ws = await db('workspaces').where({ id: workspaceId }).first();
    const c = await db('campaigns').where({ id: campaignId, workspace_id: workspaceId }).first();
    if (!ws || !c || c.status !== 'draft') return;
    await importEmailPeople(ws, people, { tagName, consent, userId });
    const campaigns = await import('./service.js');
    await campaigns.launch(ws, c, { userId });
  },
);
