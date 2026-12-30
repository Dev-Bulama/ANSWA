/**
 * Effective limits = the plan's limits + recurring add-ons (extra seats/lines) + this month's
 * credit grants (top-ups, admin grants, retention gifts). Usage is measured live (D-072).
 */
import { db } from '../../db/knex.js';
import { getSetting } from '../platform/settings.service.js';

const json = (v) => (typeof v === 'string' ? JSON.parse(v) : (v ?? {}));
export const monthKey = (d = new Date()) => d.toISOString().slice(0, 7);

/** Metrics that reset monthly (top-ups add to the current month). */
export const MONTHLY = [
  'ai_messages',
  'voice_minutes',
  'voice_minutes_ng',
  'image_credits',
  'sms_messages',
  'google_review_replies',
  'campaign_emails',
];

export const LIMIT_LABELS = {
  bots: ['AI assistant', 'AI assistants'],
  site_pages: ['web page', 'web pages'],
  seats: ['team seat', 'team seats'],
  ai_messages: ['AI message', 'AI messages'],
  kb_pages: ['knowledge page', 'knowledge pages'],
  kb_files: ['uploaded file', 'uploaded files'],
  channels: ['channel', 'channels'],
  phone_numbers: ['phone line', 'phone lines'],
  voice_minutes: ['voice minute', 'voice minutes'],
  voice_minutes_ng: ['Nigerian line minute', 'Nigerian line minutes'],
  image_credits: ['image credit', 'image credits'],
  sms_messages: ['SMS sent through us', 'SMS sent through us'],
  campaign_emails: ['campaign email a month', 'campaign emails a month'],
  ad_campaigns: ['WhatsApp ad running at once', 'WhatsApp ads running at once'],
  google_review_replies: ['Google review reply', 'Google review replies'],
  monitors: ['monitor', 'monitors'],
  email_domains: ['email domain', 'email domains'],
  email_addresses: ['email address', 'email addresses'],
  emails_per_day: ['email a day', 'emails a day'],
  growth_prospects: ['Growth Agent prospect a month', 'Growth Agent prospects a month'],
  growth_daily_emails: ['Growth Agent email a day', 'Growth Agent emails a day'],
  email_storage_mb: ['MB of email storage', 'MB of email storage'],
  client_workspaces: ['client workspace', 'client workspaces'],
  email_templates: ['own email templates', 'own email templates'],
  orders_box: ['orders box on your website', 'orders box on your website'],
  sms_blast_numbers: ['number a month for the SMS agent', 'numbers a month for the SMS agent'],
};

export async function planOf(workspace) {
  const plan = await db('plans')
    .where({ id: workspace.plan_id })
    .first('id', 'code', 'name', 'limits', 'is_agency');
  return { ...plan, limits: json(plan?.limits) };
}

/** Extra allowance from add-ons and grants, by limit key. */
export async function extras(workspaceId, period = monthKey()) {
  const cfg = await getSetting('billing');
  const out = {};
  const add = (k, n) => (out[k] = (out[k] ?? 0) + n);
  const addons = await db('workspace_addons')
    .where({ workspace_id: workspaceId })
    .where('quantity', '>', 0);
  for (const a of addons) {
    const def = cfg.addons?.[a.addon_key];
    if (def?.recurring && def.limit) add(def.limit, a.quantity * (def.amount ?? 1));
  }
  const grants = await db('credit_grants')
    .where({ workspace_id: workspaceId, period })
    .groupBy('metric')
    .select('metric')
    .sum({ n: 'amount' });
  for (const g of grants) add(g.metric, Number(g.n));
  return out;
}

/**
 * Limits an admin can set differently for yearly subscribers (D-123): `<key>_yearly` in the plan's
 * limits replaces `<key>` while the workspace pays yearly. Empty means "same as monthly".
 */
export const YEARLY_KEYS = ['growth_prospects', 'growth_daily_emails', 'sms_blast_numbers'];

/** The plan's limits for a billing interval, with the `_yearly` variants folded in. */
export function limitsForInterval(planLimits, interval) {
  const limits = { ...planLimits };
  for (const k of YEARLY_KEYS) {
    const y = limits[`${k}_yearly`];
    if (interval === 'yearly' && y != null) limits[k] = y;
    delete limits[`${k}_yearly`];
  }
  return limits;
}

export async function effectiveLimits(workspace) {
  const [plan0, sub] = await Promise.all([
    planOf(workspace),
    db('subscriptions').where({ workspace_id: workspace.id }).first('interval', 'status'),
  ]);
  // An unpaid renewal pauses the paid features (Free limits) until it's paid (D-209).
  const paused = sub?.status === 'past_due' && (await unpaidPauses());
  const plan = paused ? await freePlanLike(plan0) : plan0;
  const more = paused ? {} : await extras(workspace.id);
  const limits = limitsForInterval(plan.limits, sub?.interval ?? 'monthly');
  for (const [k, n] of Object.entries(more)) if (limits[k] != null) limits[k] += n;
  // Voice top-ups are minutes usable on any line, Nigerian ones included (D-130).
  if (splitsNg(limits) && more.voice_minutes) limits.voice_minutes_ng += more.voice_minutes;
  return {
    code: plan.code,
    name: plan.name,
    isAgency: Boolean(plan.is_agency),
    limits,
    extras: more,
    paused,
  };
}

async function unpaidPauses() {
  const { getSetting } = await import('../platform/settings.service.js');
  return (await getSetting('billing')).pauseUnpaid !== false;
}

/** The Free plan's limits under the paid plan's name ("Pro, paused"). */
async function freePlanLike(plan) {
  const free = await db('plans').where({ code: 'free' }).first('limits');
  return { ...plan, name: `${plan.name} (renewal unpaid)`, limits: json(free?.limits) ?? {} };
}

/**
 * Nigerian lines have their own monthly allowance when the plan sets `voice_minutes_ng` (D-130):
 * their minutes cost several times more than elsewhere. Empty = they share `voice_minutes`.
 */
export const splitsNg = (limits) =>
  limits?.voice_minutes_ng != null && limits.voice_minutes_ng !== '';
const ngLines = () => db('phone_numbers').where({ country: 'NG', own_account: false }).select('id');

/**
 * Voice minutes used this month (rounded up per call; test calls don't count).
 * `scope`: 'all', 'ng' (platform Nigerian lines only) or 'other' (everything else).
 */
export async function voiceMinutesUsed(workspaceId, period = monthKey(), { scope = 'all' } = {}) {
  const from = new Date(`${period}-01T00:00:00Z`);
  const to = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth() + 1, 1));
  const r = await db('calls')
    .where({ workspace_id: workspaceId })
    .whereNot('engine', 'simulator')
    .whereIn('engine', ['realtime', 'ivr'])
    // Calls on a business's own provider account (D-128) are on their bill.
    .where((q) =>
      q
        .whereNull('phone_number_id')
        .orWhereNotIn(
          'phone_number_id',
          db('phone_numbers').where({ own_account: true }).select('id'),
        ),
    )
    .modify((q) => {
      if (scope === 'ng') q.whereIn('phone_number_id', ngLines());
      if (scope === 'other')
        q.where((w) => w.whereNull('phone_number_id').orWhereNotIn('phone_number_id', ngLines()));
    })
    .where('started_at', '>=', from)
    .where('started_at', '<', to)
    .sum({ s: db.raw('CEIL(duration_s / 60)') })
    .first();
  return Number(r?.s ?? 0);
}

const count = async (q) => Number((await q.count({ n: '*' }).first()).n);

/** Live usage for every limit the billing page shows. */
export async function usage(workspace) {
  const ws = workspace.id;
  const period = monthKey();
  const [
    bots,
    members,
    pending,
    channels,
    numbers,
    files,
    pages,
    ai,
    images,
    voice,
    sms,
    clients,
    monitors,
    emailDomains,
    emailAddresses,
    emailBytes,
    emailsToday,
    reviewReplies,
    campaignEmails,
  ] = await Promise.all([
    count(db('bots').where({ workspace_id: ws }).whereNull('deleted_at')),
    count(db('workspace_members').where({ workspace_id: ws, via_agency: false })),
    count(
      db('invitations')
        .where({ workspace_id: ws })
        .whereNull('accepted_at')
        .where('expires_at', '>', new Date()),
    ),
    count(
      db('channels')
        .where({ workspace_id: ws })
        .whereNot('status', 'disconnected')
        .whereNotIn('type', ['web', 'voice', 'email']),
    ),
    // Lines on the business's own provider account don't count (D-128).
    // WhatsApp calling lines (D-178) are the business's WhatsApp number, not a line we provide.
    count(
      db('phone_numbers').where({
        workspace_id: ws,
        status: 'active',
        own_account: false,
        line_kind: 'phone',
      }),
    ),
    count(
      db('kb_sources')
        .where({ workspace_id: ws })
        .whereIn('type', ['file', 'catalog'])
        .whereNotNull('file_id')
        .whereNull('deleted_at'),
    ),
    count(
      db('kb_documents as d')
        .join('kb_sources as s', 's.id', 'd.source_id')
        .where('d.workspace_id', ws)
        .whereIn('s.type', ['url', 'sitemap', 'crawl'])
        .whereNull('s.deleted_at'),
    ),
    db('usage_counters')
      .where({ workspace_id: ws, period, metric: 'global_messages' })
      .first('value'),
    db('usage_counters')
      .where({ workspace_id: ws, period, metric: 'image_credits' })
      .first('value'),
    voiceSplit(workspace, period),
    db('usage_counters').where({ workspace_id: ws, period, metric: 'sms_messages' }).first('value'),
    clientCount(workspace),
    count(db('monitors').where({ workspace_id: ws }).whereNot('type', 'widget')),
    count(db('email_domains').where({ workspace_id: ws })),
    count(db('email_addresses').where({ workspace_id: ws }).whereNull('deleted_at')),
    db('files').where({ workspace_id: ws, purpose: 'email' }).sum({ n: 'size' }).first(),
    count(
      db('email_messages')
        .where({ workspace_id: ws, direction: 'out' })
        .whereIn('status', ['queued', 'sent', 'delivered', 'bounced', 'complained'])
        .where('sent_at', '>=', new Date(Date.now() - 86_400_000)),
    ),
    db('usage_counters')
      .where({ workspace_id: ws, period, metric: 'google_review_replies' })
      .first('value'),
    db('usage_counters')
      .where({ workspace_id: ws, period, metric: 'campaign_emails' })
      .first('value'),
  ]);
  const adCampaigns = await count(
    db('ad_campaigns')
      .where({ workspace_id: ws })
      .whereIn('status', ['setting_up', 'in_review', 'active', 'paused']),
  );
  return {
    bots,
    seats: members + pending,
    channels,
    phone_numbers: numbers,
    kb_files: files,
    kb_pages: pages,
    ai_messages: Number(ai?.value ?? 0),
    image_credits: Number(images?.value ?? 0),
    voice_minutes: voice.voice_minutes,
    voice_minutes_ng: voice.voice_minutes_ng,
    sms_messages: Number(sms?.value ?? 0),
    client_workspaces: clients,
    monitors,
    email_domains: emailDomains,
    email_addresses: emailAddresses,
    email_storage_mb: Math.ceil(Number(emailBytes?.n ?? 0) / 1_048_576),
    emails_per_day: emailsToday,
    google_review_replies: Number(reviewReplies?.value ?? 0),
    campaign_emails: Number(campaignEmails?.value ?? 0),
    ad_campaigns: adCampaigns,
  };
}

/** Minutes per allowance: with a Nigerian allowance, Nigerian lines leave `voice_minutes` alone. */
export async function voiceSplit(workspace, period = monthKey()) {
  const { limits } = await planOf(workspace);
  const [all, ng] = await Promise.all([
    voiceMinutesUsed(workspace.id, period),
    voiceMinutesUsed(workspace.id, period, { scope: 'ng' }),
  ]);
  return splitsNg(limits)
    ? { voice_minutes: all - ng, voice_minutes_ng: ng }
    : { voice_minutes: all, voice_minutes_ng: ng };
}

async function clientCount(workspace) {
  const agency = await db('agencies').where({ billing_workspace_id: workspace.id }).first('id');
  if (!agency) return 0;
  return count(
    db('workspaces')
      .where({ agency_id: agency.id })
      .whereNull('deleted_at')
      .whereNot('id', workspace.id),
  );
}

/**
 * Can the AI answer another call? Out of minutes → voicemail, unless pay-as-you-go is on.
 * Pass the `number` so a Nigerian line checks the Nigerian allowance when the plan has one.
 */
export async function voiceAllowance(workspace, { number = null } = {}) {
  const { limits } = await effectiveLimits(workspace);
  const ng = splitsNg(limits) && number?.country === 'NG' && !number.own_account;
  const used = splitsNg(limits)
    ? await voiceMinutesUsed(workspace.id, monthKey(), { scope: ng ? 'ng' : 'other' })
    : await voiceMinutesUsed(workspace.id);
  const limit = (ng ? limits.voice_minutes_ng : limits.voice_minutes) ?? null;
  const sub = await db('subscriptions')
    .where({ workspace_id: workspace.id })
    .first('allow_overage');
  const overage = Boolean(sub?.allow_overage);
  return { ok: limit == null || used < limit || overage, used, limit, overage };
}
