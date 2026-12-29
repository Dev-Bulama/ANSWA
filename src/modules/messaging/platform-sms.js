/**
 * SMS through the platform's own Termii account (D-127).
 *
 * The admin saves one Termii API key and an approved sender ID (Admin → Messaging → Platform SMS). A
 * business then connects SMS with one click: no Termii account, no key. Messages go out under the
 * platform's sender until the business's own sender name (requested from Termii when it connects) is
 * approved; job `messaging.platformSms.senders` checks the approvals.
 *
 * Each business may send `sms_messages` a month (plan limit; when the plan has none, the admin's
 * `monthlyCap`; 0 = no cap). Usage is the `usage_counters` metric `sms_messages`. Customers can't
 * reply to a sender name, so these channels send only (notifications, campaigns, text-backs, alerts).
 */
import { smsSegments } from '../campaigns/personalize.js';
import crypto from 'node:crypto';
import { db } from '../../db/knex.js';
import { env } from '../../config/env.js';
import { AppError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { newPublicId } from '../../lib/ids.js';
import { assertWithinLimit } from '../../lib/planLimits.js';
import { encrypt } from '../../lib/crypto.js';
import { getSetting, getSecret, brandName } from '../platform/settings.service.js';
import { registerJob } from '../../jobs/registry.js';
import { termiiDriver, termiiSenders } from '../../adapters/channels/sms-africa.js';
import { mockChannelDriver } from '../../adapters/channels/mock.js';
import { counter, monthKey } from '../ai/metering.js';
import { effectiveLimits } from '../billing/limits.js';
import { channelCredentials } from '../../adapters/channels/index.js';

export const PROVIDER = 'platform_sms';
const METRIC = 'sms_messages';
const json = (v) => (typeof v === 'string' ? JSON.parse(v) : (v ?? {}));
/** Sender names: 3–11 letters or digits, at least one letter (networks reject all-digit names). */
export const SENDER_RE = /^(?=.*[A-Za-z])[A-Za-z0-9]{3,11}$/;

const settings = async () => (await getSetting('messaging')).platformSms ?? {};

/** Test mode (Demo Mode only): no Termii calls, sender names are approved by the next check. */
const testing = (cfg) => Boolean(cfg.testMode) && env.DEMO_MODE !== 'off';

/** What the connect dialog needs, or null when businesses can't use it. */
export async function platformSmsOption(cfg) {
  cfg ??= await settings();
  if (!cfg.enabled) return null;
  if (!testing(cfg) && !(cfg.senderId && (await getSecret('messaging.platformSms.apiKey'))))
    return null;
  return {
    test: testing(cfg),
    senderId: cfg.senderId || 'Demo',
    ownSender: cfg.allowOwnSender !== false,
  };
}

/** The business's monthly allowance and what it has used. limit null = no cap, 0 = not included. */
export async function smsUsage(workspace, cfg) {
  cfg ??= await settings();
  const { limits } = await effectiveLimits(workspace);
  const plan = limits[METRIC];
  const fallback = Math.max(0, Number(cfg.monthlyCap ?? 0));
  const limit = plan != null ? Number(plan) : fallback || null;
  const used = await counter(workspace.id, monthKey(), METRIC);
  const { creditBalance } = await import('./sms-credits.js');
  return {
    month: monthKey(),
    used,
    limit,
    left: limit == null ? null : Math.max(0, limit - used),
    // Prepaid credits (D-156), used once the month's allowance is spent.
    credits: await creditBalance(workspace.id),
  };
}

const notIncluded = () =>
  new AppError(
    'PLAN_LIMIT',
    'Sending SMS through us isn’t included in your plan. Upgrade, or connect your own SMS provider.',
    402,
    { cta: ['upgrade'], details: { limit: METRIC, max: 0, current: 0 } },
  );

/** Connect SMS with the platform's account. `senderId` (optional) is requested from Termii. */
export async function connectPlatformSms(ws, { senderId, botId }) {
  const cfg = await settings();
  const option = await platformSmsOption(cfg);
  if (!option)
    throw new AppError('PROVIDER_DISABLED', 'SMS through the platform isn’t available yet.', 422);
  // Not in the plan: still fine when the business can buy prepaid credits (D-156).
  const { creditSettings } = await import('./sms-credits.js');
  if ((await smsUsage(ws, cfg)).limit === 0 && !(await creditSettings()).enabled)
    throw notIncluded();
  const existing = await db('channels')
    .where({ workspace_id: ws.id, provider: PROVIDER })
    .whereNot('status', 'disconnected')
    .first();
  if (existing) throw new AppError('CHANNEL_EXISTS', 'SMS through us is already connected.', 409);
  const used = await db('channels')
    .where({ workspace_id: ws.id })
    .whereNot('status', 'disconnected')
    .whereNotIn('type', ['web', 'voice'])
    .count({ n: '*' })
    .first();
  await assertWithinLimit(ws, 'channels', Number(used.n));

  const publicId = newPublicId();
  await db('channels').insert({
    public_id: publicId,
    workspace_id: ws.id,
    type: 'sms',
    provider: PROVIDER,
    name: `SMS · ${ws.name}`.slice(0, 160),
    bot_id: botId ?? null,
    credentials_enc: encrypt(JSON.stringify({ demo: option.test })),
    external_id: `${PROVIDER}:${ws.public_id}`,
    address: option.senderId,
    webhook_secret: crypto.randomBytes(24).toString('base64url'),
    status: 'active',
    config: JSON.stringify({}),
  });
  const ch = await db('channels').where({ public_id: publicId }).first();
  if (senderId && option.ownSender) return requestSender(ch, ws, senderId);
  return ch;
}

/** Ask Termii to register the business's own sender name; messages keep the platform's until then. */
export async function requestSender(ch, ws, senderId) {
  const cfg = await settings();
  if (cfg.allowOwnSender === false)
    throw new AppError('SENDER_NOT_ALLOWED', 'Own sender names aren’t available.', 422);
  const name = String(senderId ?? '').trim();
  if (!SENDER_RE.test(name))
    throw new AppError('VALIDATION_FAILED', 'Please check the highlighted fields', 422, {
      details: {
        fields: { senderId: '3 to 11 letters or digits, no spaces, at least one letter' },
      },
    });
  const brand = await brandName();
  const usecase =
    `Customer messages from ${ws.name} sent through ${brand}: order and booking updates, ` +
    'reminders, replies to enquiries and opted-in offers.';
  if (!testing(cfg)) {
    try {
      await termiiSenders(
        await getSecret('messaging.platformSms.apiKey'),
        await termiiCfg(),
      ).request({ senderId: name, usecase, company: ws.name });
    } catch (err) {
      throw new AppError(
        'SENDER_REQUEST_FAILED',
        `We couldn’t request that sender name: ${err.message}. Try another name.`,
        422,
      );
    }
  }
  const config = json(ch.config);
  config.sender = { name, status: 'pending', requestedAt: new Date().toISOString() };
  await db('channels')
    .where({ id: ch.id })
    .update({ config: JSON.stringify(config) });
  return db('channels').where({ id: ch.id }).first();
}

async function termiiCfg() {
  const m = await getSetting('messaging');
  return { ...m.termii, channel: m.platformSms?.channel ?? m.termii.channel };
}

/** Driver for a platform_sms channel: the platform's key, the approved sender (own or platform's). */
export async function platformSmsDriver(creds, channel) {
  const cfg = await settings();
  if (creds.demo || testing(cfg)) return mockChannelDriver('sms');
  const apiKey = await getSecret('messaging.platformSms.apiKey');
  if (!apiKey || !cfg.senderId) throw new Error('SMS through the platform is switched off');
  const own = json(channel?.config).sender;
  const senderId = own?.status === 'approved' ? own.name : cfg.senderId;
  const driver = termiiDriver({ apiKey, senderId }, await termiiCfg());
  // "Test connection" checks the platform account without showing its name or balance.
  return {
    ...driver,
    check: async () => (await driver.check(), { address: senderId, name: null }),
  };
}

// Pages as the network bills them (D-214 audit): 160 GSM characters, 153 per page when split, and only 70
// (67) once the text has a character outside GSM such as ₦ or an emoji.
const pagesOf = (text) => smsSegments(text);

/**
 * Before a send: the month's allowance first, then prepaid credits (D-156). Out of both: a permanent
 * failure and one notice a month.
 */
export async function assertSmsQuota(channel, text = '') {
  const ws = await db('workspaces').where({ id: channel.workspace_id }).first();
  const u = await smsUsage(ws);
  if (u.limit == null) return;
  const pages = pagesOf(text);
  if (u.left + u.credits >= pages) return;
  await capNotice(channel, ws, u);
  throw Object.assign(
    new Error(
      u.limit === 0
        ? 'No SMS credits left: buy credits to keep sending.'
        : `This business used its ${u.limit.toLocaleString('en')} SMS for this month and has no SMS credits left.`,
    ),
    { permanent: true },
  );
}

/** Adds `by` to this month's SMS counter and returns the value it had before (locked read). */
async function countLocked(workspaceId, period, by) {
  return db.transaction(async (trx) => {
    await trx.raw(
      'INSERT IGNORE INTO usage_counters (workspace_id, period, metric, value) VALUES (?,?,?,0)',
      [workspaceId, period, METRIC],
    );
    const row = await trx('usage_counters')
      .where({ workspace_id: workspaceId, period, metric: METRIC })
      .forUpdate()
      .first('value');
    await trx('usage_counters')
      .where({ workspace_id: workspaceId, period, metric: METRIC })
      .increment('value', by);
    return Number(row?.value ?? 0);
  });
}

/** After a send: count the SMS (one per 160-character page); pages past the allowance use credits. */
export async function countSmsSend(channel, text = '') {
  return countSmsPages(channel, pagesOf(text));
}

/** Count `pages` SMS pages sent on a platform channel at once (the SMS agent counts a batch, D-214). */
export async function countSmsPages(channel, pages, label = null) {
  if (!pages) return;
  const ws = await db('workspaces').where({ id: channel.workspace_id }).first();
  const u = await smsUsage(ws);
  // Count under a row lock: parallel sends must not all see the same allowance left.
  const before = await countLocked(ws.id, monthKey(), pages);
  const left = u.limit == null ? null : Math.max(0, u.limit - before);
  const over = left == null ? 0 : Math.max(0, pages - left);
  if (over) {
    const { useCredits } = await import('./sms-credits.js');
    if (!(await useCredits(ws.id, over, label ?? `SMS on ${channel.name ?? 'SMS'}`)))
      logger.warn({ workspaceId: ws.id, over }, 'sms credits ran out mid-send');
  }
  const { noteUsage } = await import('../billing/owner-alerts.js');
  await noteUsage(channel.workspace_id);
}

async function capNotice(channel, ws, u) {
  const config = json(channel.config);
  if (config.capNotice === u.month) return;
  config.capNotice = u.month;
  await db('channels')
    .where({ id: channel.id })
    .update({ config: JSON.stringify(config) });
  const { notifyWorkspace } = await import('../notifications/service.js');
  await notifyWorkspace(ws.id, ['owner', 'admin'], {
    type: 'whatsapp_status',
    title: 'Out of SMS',
    body: `${ws.name} has used its ${u.limit.toLocaleString('en')} SMS for this month and has no SMS credits left. Buy SMS credits to keep texting customers, or upgrade your plan.`,
    link: `/app/w/${ws.public_id}/campaigns/bulk-sms`,
  }).catch((err) => logger.warn({ err }, 'sms cap notice failed'));
}

/** Check pending sender names with Termii and switch approved ones on. */
export async function syncSenders() {
  const pending = (
    await db('channels').where({ provider: PROVIDER }).whereNot('status', 'disconnected')
  ).filter((c) => json(c.config).sender?.status === 'pending');
  if (!pending.length) return 0;
  const cfg = await settings();
  let statuses = {};
  if (!testing(cfg)) {
    const apiKey = await getSecret('messaging.platformSms.apiKey');
    if (!apiKey) return 0;
    statuses = await termiiSenders(apiKey, await termiiCfg()).statuses();
  }
  let changed = 0;
  for (const ch of pending) {
    const config = json(ch.config);
    const demo = Boolean(channelCredentials(ch).demo);
    const st = demo || testing(cfg) ? 'approved' : statuses[config.sender.name.toUpperCase()];
    if (!st || st === 'pending') continue;
    config.sender = { ...config.sender, status: st, decidedAt: new Date().toISOString() };
    await db('channels')
      .where({ id: ch.id })
      .update({
        config: JSON.stringify(config),
        ...(st === 'approved' ? { address: config.sender.name } : {}),
      });
    changed++;
    const ws = await db('workspaces').where({ id: ch.workspace_id }).first();
    const { notifyWorkspace } = await import('../notifications/service.js');
    await notifyWorkspace(ws.id, ['owner', 'admin'], {
      type: 'whatsapp_status',
      title:
        st === 'approved'
          ? `Your SMS sender name ${config.sender.name} is approved`
          : `Your SMS sender name ${config.sender.name} wasn’t approved`,
      body:
        st === 'approved'
          ? 'Your texts now show your own name.'
          : 'Texts keep going out under our sender name. You can request a different name on the SMS channel page.',
      link: `/app/w/${ws.public_id}/channels/m/${ch.public_id}`,
    }).catch(() => null);
  }
  return changed;
}

registerJob('messaging.platformSms.senders', async () => {
  await syncSenders();
});

/** Admin "Test" button: the key works and the default sender is known. */
export async function testPlatformSms() {
  const cfg = await settings();
  if (testing(cfg)) return { ok: true, test: true };
  const apiKey = await getSecret('messaging.platformSms.apiKey');
  if (!apiKey) throw new AppError('NOT_CONFIGURED', 'Save the Termii API key first.', 422);
  const tcfg = await termiiCfg();
  const info = await termiiDriver({ apiKey, senderId: cfg.senderId }, tcfg).check();
  const statuses = await termiiSenders(apiKey, tcfg)
    .statuses({ maxPages: 3 })
    .catch(() => ({}));
  return {
    ok: true,
    account: info?.name ?? null,
    senderStatus: cfg.senderId ? (statuses[cfg.senderId.toUpperCase()] ?? 'unknown') : null,
  };
}
