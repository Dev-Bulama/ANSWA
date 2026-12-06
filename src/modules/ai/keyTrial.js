/**
 * Platform-key trial (D-084).
 *
 * When the admin turns it on (Admin → Settings → Platform keys), a business that isn't on a paid plan can use
 * the platform's own AI keys (chat, knowledge base, Content Studio images, voice AI) for N days. After that
 * it needs its own key (Settings → AI keys), a paid plan whose rules allow platform keys, or the team's help.
 * Own keys always win, so nothing changes for businesses that already use theirs.
 *
 * End date: workspaces.platform_keys_until when the admin set one for this business, otherwise
 * max(workspace created, trial switched on) + days. Changing `days` moves every business without its own date.
 */
import { db } from '../../db/knex.js';
import { getSetting, brandName } from '../platform/settings.service.js';
import { registerJob } from '../../jobs/registry.js';
import { logger } from '../../lib/logger.js';
import { env } from '../../config/env.js';
import { registerOverviewContributor } from '../workspaces/overview.js';

const DAY = 86_400_000;
const PAID = new Set(['active', 'past_due', 'agency']);
const json = (v, d = {}) => (typeof v === 'string' ? JSON.parse(v) : (v ?? d));

/** True when the business pays for a plan (so its plan's platform-key rules apply, as before). */
export async function isPaying(ws) {
  const { subscriptionFor } = await import('../billing/service.js');
  const sub = await subscriptionFor(ws);
  if (!PAID.has(sub.status)) return false;
  const plan = await db('plans').where({ id: sub.plan_id }).first('code');
  return plan?.code !== 'free';
}

/**
 * The workspace's platform-key trial, or null when no trial applies (turned off, or a paying business).
 * @returns {Promise<null | { endsAt: Date, daysLeft: number, ended: boolean, custom: boolean, days: number }>}
 */
export async function keyTrialFor(ws, { now = new Date(), cfg } = {}) {
  const t = (cfg ?? (await getSetting('platformKeys')))?.trial ?? {};
  if (!t.enabled) return null;
  // Callers may pass a partial row: the dates and plan are needed here.
  if (!('created_at' in ws) || !('platform_keys_until' in ws) || !('plan_id' in ws))
    ws = await db('workspaces').where({ id: ws.id }).first();
  if (!ws || (await isPaying(ws))) return null;
  const custom = Boolean(ws.platform_keys_until);
  let endsAt;
  if (custom) endsAt = new Date(ws.platform_keys_until);
  else {
    const start = Math.max(
      new Date(ws.created_at ?? now).getTime(),
      t.startedAt ? new Date(t.startedAt).getTime() : now.getTime(),
    );
    endsAt = new Date(start + Number(t.days ?? 7) * DAY);
  }
  const left = endsAt.getTime() - now.getTime();
  return {
    endsAt,
    daysLeft: Math.max(0, Math.ceil(left / DAY)),
    ended: left <= 0,
    custom,
    days: Number(t.days ?? 7),
  };
}

/** Support contact line for notices ("or contact us at …"), from Branding. */
async function contactLine() {
  const b = await getSetting('branding');
  const ways = [b.supportWhatsapp && `WhatsApp ${b.supportWhatsapp}`, b.supportEmail].filter(
    Boolean,
  );
  return ways.length ? ways.join(' or ') : `${env.APP_URL.replace(/\/$/, '')}/contact`;
}

const fmtDate = (d) =>
  d.toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });

/** Deny message used by globalKeyStatus once the trial is over. */
export async function endedReason(trial) {
  return `Your free trial of the built-in AI ended on ${fmtDate(trial.endsAt)}. Add your own OpenAI or Anthropic key in Settings → AI keys, choose a paid plan, or contact us at ${await contactLine()} and we’ll set it up for you.`;
}

async function hasOwnKey(ws) {
  return Boolean(await db('ai_keys').where({ workspace_id: ws.id }).first('id'));
}

/**
 * Hourly: tell owners and admins (in-app, email, and WhatsApp/SMS when the owner's phone is verified)
 * a few days before the trial ends and when it ends. Each notice goes once per end date, so an extension
 * re-arms them. Businesses with their own key are skipped: nothing changes for them.
 */
export async function sendTrialNotices({ now = new Date() } = {}) {
  const cfg = await getSetting('platformKeys');
  if (!cfg?.trial?.enabled) return { sent: 0 };
  const before = Number(cfg.trial.noticeDaysBefore ?? 2);
  const brand = await brandName();
  const contact = await contactLine();
  let sent = 0;
  let lastId = 0;
  for (;;) {
    const batch = await db('workspaces')
      .whereNull('deleted_at')
      .where('id', '>', lastId)
      .orderBy('id')
      .limit(200);
    if (!batch.length) break;
    lastId = batch.at(-1).id;
    for (const ws of batch) {
      try {
        const t = await keyTrialFor(ws, { now, cfg });
        if (!t) continue;
        const left = t.endsAt.getTime() - now.getTime();
        const stage = t.ended
          ? left > -7 * DAY
            ? 'ended'
            : null
          : left <= before * DAY
            ? 'soon'
            : null;
        if (!stage) continue;
        const settings = json(ws.settings);
        const key = t.endsAt.toISOString();
        if (settings.keyTrial?.[stage] === key) continue;
        if (await hasOwnKey(ws)) continue;
        await notifyTrial(ws, stage, t, { brand, contact });
        settings.keyTrial = { ...(settings.keyTrial ?? {}), [stage]: key };
        await db('workspaces')
          .where({ id: ws.id })
          .update({ settings: JSON.stringify(settings) });
        sent++;
      } catch (err) {
        logger.error({ err, workspaceId: ws.id }, 'platform key trial notice failed');
      }
    }
  }
  return { sent };
}

async function notifyTrial(ws, stage, t, { brand, contact }) {
  const { notifyWorkspace } = await import('../notifications/service.js');
  const date = fmtDate(t.endsAt);
  const link = `/app/w/${ws.public_id}/settings/ai`;
  const title =
    stage === 'soon'
      ? `Your free AI trial ends ${t.daysLeft <= 1 ? 'tomorrow' : `in ${t.daysLeft} days`}`
      : 'Your free AI trial has ended';
  const body =
    stage === 'soon'
      ? `${ws.name} is using ${brand}'s built-in AI until ${date}. To keep your assistant answering after that, add your own OpenAI or Anthropic key (Settings → AI keys) or choose a paid plan. Need help? Contact us at ${contact} and we’ll set it up.`
      : `${ws.name}'s free trial of ${brand}'s built-in AI ended on ${date}, so AI replies, images and AI calls are paused. Add your own OpenAI or Anthropic key (Settings → AI keys) or choose a paid plan to turn them back on. Need help? Contact us at ${contact}.`;
  await notifyWorkspace(ws.id, ['owner', 'admin'], { type: 'keys_trial', title, body, link });
  const { sendAlert } = await import('../billing/outreach.js');
  await sendAlert(
    ws,
    stage === 'soon' ? 'keys_trial_ending' : 'keys_trial_ended',
    {
      workspace: ws.name,
      date,
      contact,
      url: `${env.APP_URL.replace(/\/$/, '')}${link}`,
    },
    { issueKey: `keys:${ws.id}:${t.endsAt.toISOString().slice(0, 10)}` },
  ).catch((err) => logger.warn({ err }, 'platform key trial text failed'));
}

/** Dashboard home: a banner while the trial runs or after it ended (not for businesses with their own key). */
registerOverviewContributor(async (ctx, result) => {
  const t = await keyTrialFor(ctx.workspace);
  if (!t || (await hasOwnKey(ctx.workspace))) return;
  result.keyTrial = {
    endsAt: t.endsAt,
    daysLeft: t.daysLeft,
    ended: t.ended,
    contact: await contactLine(),
  };
});

registerJob('platformKeys.notices', async () => {
  await sendTrialNotices();
});
