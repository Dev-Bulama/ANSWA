/**
 * Sign-up protection (D-204): keeps fake and fraud accounts out without bothering real people.
 *
 * - Blocklist (admin setting `security.signup.blocklist`, one rule per line): an email, `@domain.com`,
 *   a name pattern with `*` (`prosperjasper*@gmail.com`), an IP, or a phone number. Emails are compared by
 *   their "family": Gmail dots and +tags removed and trailing digits dropped, so blocking
 *   prosperjasper002@gmail.com also stops prosperjasper001@ and prosper.jasper7@.
 * - Disposable / throwaway email domains are refused.
 * - At most `perIpPerDay` sign-ups from one IP address per 24 h.
 * - A hidden form field (`website2`) that people never fill but bots do.
 * - Email confirmation: unconfirmed accounts can look around and set up for `verifyWithinHours`, then
 *   changes are paused until they confirm (tenant middleware calls `assertVerified`).
 * - Clean-up job `auth.signup.cleanup`: unconfirmed accounts older than `purgeUnverifiedDays` that never
 *   built anything are deleted (soft delete, email freed).
 * - `riskOf()` gives the admin list warning badges (keyboard-mash names, unconfirmed, blocked family…).
 */
import { db } from '../../db/knex.js';
import { AppError } from '../../lib/errors.js';
import { getSetting, setSetting } from '../platform/settings.service.js';
import { normalizePhone } from '../../lib/phone.js';
import { registerJob } from '../../jobs/registry.js';
import { logger } from '../../lib/logger.js';

export const DISPOSABLE = new Set(
  `mailinator.com guerrillamail.com guerrillamail.net guerrillamailblock.com 10minutemail.com 10minutemail.net
  tempmail.com temp-mail.org temp-mail.io tempmail.net tempmailo.com tempr.email yopmail.com yopmail.fr trashmail.com
  trashmail.de getnada.com nada.email sharklasers.com grr.la dispostable.com maildrop.cc throwawaymail.com
  fakeinbox.com mintemail.com mohmal.com emailondeck.com mailnesia.com mailcatch.com moakt.com burnermail.io
  spamgourmet.com mytemp.email tempail.com emailfake.com fakemail.net discard.email mailpoof.com 33mail.com
  getairmail.com inboxkitten.com mail.tm mail.gw linshiyouxiang.net dropmail.me 1secmail.com 1secmail.net
  1secmail.org emailtemporanea.net spambox.us mailsac.com tmail.ws tmpmail.org tmpmail.net zetmail.com
  cs.email minuteinbox.com 20minutemail.com luxusmail.org byom.de harakirimail.com mvrht.com`.split(
    /\s+/,
  ),
);

/** Settings with defaults. */
export async function signupSettings() {
  const s = (await getSetting('security'))?.signup ?? {};
  // Accounts that existed before this protection shipped get their full grace period from today.
  let since = s.since ? new Date(s.since) : null;
  if (!since || Number.isNaN(since.getTime())) {
    since = new Date();
    await setSetting('security', { signup: { since: since.toISOString() } }, null);
  }
  return {
    since,
    blockDisposable: s.blockDisposable !== false,
    perIpPerDay: Number.isFinite(s.perIpPerDay) ? s.perIpPerDay : 3,
    verifyWithinHours: Number.isFinite(s.verifyWithinHours) ? s.verifyWithinHours : 48,
    purgeUnverifiedDays: Number.isFinite(s.purgeUnverifiedDays) ? s.purgeUnverifiedDays : 30,
    blocklist: String(s.blocklist ?? ''),
  };
}

/** prosper.jasper002+x@googlemail.com → { canonical: prosperjasper002@gmail.com, family: prosperjasper@gmail.com } */
export function emailKeys(email) {
  const e = String(email ?? '')
    .trim()
    .toLowerCase();
  let [local = '', domain = ''] = e.split('@');
  if (domain === 'googlemail.com') domain = 'gmail.com';
  local = local.split('+')[0];
  if (domain === 'gmail.com') local = local.replace(/\./g, '');
  const familyLocal = local.replace(/[._-]?\d+$/, '') || local;
  return { canonical: `${local}@${domain}`, family: `${familyLocal}@${domain}`, domain };
}

const digitsOf = (p) => String(p ?? '').replace(/\D/g, '');

/** Parsed blocklist rules. */
export function parseBlocklist(text) {
  const rules = [];
  for (const raw of String(text ?? '').split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, '').trim().toLowerCase();
    if (!line) continue;
    if (/^@[a-z0-9.-]+\.[a-z]{2,}$/.test(line))
      rules.push({ kind: 'domain', value: line.slice(1) });
    else if (line.includes('@') && line.includes('*'))
      rules.push({
        kind: 'pattern',
        value: new RegExp(`^${line.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`),
      });
    else if (line.includes('@')) rules.push({ kind: 'email', value: emailKeys(line).family });
    else if (/^[\d.:a-f]+$/.test(line) && /[.:]/.test(line))
      rules.push({ kind: 'ip', value: line });
    else if (digitsOf(line).length >= 7)
      rules.push({ kind: 'phone', value: digitsOf(line).slice(-10) });
  }
  return rules;
}

/** The rule that blocks this person, or null. */
export function blockedBy(rules, { email, ip, phone } = {}) {
  const k = email ? emailKeys(email) : null;
  const tel = phone ? digitsOf(phone).slice(-10) : null;
  for (const r of rules) {
    if (k && r.kind === 'domain' && (k.domain === r.value || k.domain.endsWith(`.${r.value}`)))
      return r;
    if (k && r.kind === 'email' && k.family === r.value) return r;
    if (
      k &&
      r.kind === 'pattern' &&
      (r.value.test(k.canonical) || r.value.test(String(email).toLowerCase()))
    )
      return r;
    if (ip && r.kind === 'ip' && ip.replace(/^::ffff:/, '') === r.value) return r;
    if (tel && r.kind === 'phone' && tel === r.value) return r;
  }
  return null;
}

/** Keyboard-mash names such as "Hdhdnd Jdndndhh" (no vowels, long consonant runs, one letter repeated). */
export function looksLikeMash(name) {
  const words = String(name ?? '')
    .toLowerCase()
    .split(/\s+/)
    .filter((w) => w.length >= 4 && /^[a-z]+$/.test(w));
  if (!words.length) return false;
  const bad = words.filter(
    (w) =>
      !/[aeiouy]/.test(w) || /[^aeiouy]{6,}/.test(w) || new Set(w).size <= Math.ceil(w.length / 3),
  );
  return bad.length >= Math.max(1, Math.ceil(words.length / 2));
}

/** Obvious placeholder phone numbers: 08088888888, 0123456789, 0000000000. */
export function looksFakePhone(phone) {
  const d = digitsOf(phone);
  if (d.length < 7) return true;
  const tail = d.slice(-8);
  if (/^(\d)\1{6,}$/.test(tail) || /(\d)\1{6,}/.test(d)) return true;
  return '0123456789'.includes(tail) || '9876543210'.includes(tail);
}

const refuse = (code, message, fields) =>
  new AppError(code, message, 422, fields ? { details: { fields } } : undefined);

/** Every check before an account is created. Throws a friendly error. */
export async function checkSignup({ email, name, ip, honeypot }) {
  const s = await signupSettings();
  // Bots fill every field; people never see this one. Same answer as a block, no hint.
  if (honeypot)
    throw refuse('SIGNUP_BLOCKED', 'We couldn’t create this account. Please contact support.');
  const k = emailKeys(email);
  if (s.blockDisposable && DISPOSABLE.has(k.domain))
    throw refuse(
      'DISPOSABLE_EMAIL',
      'Please use a permanent email address, not a temporary inbox.',
      {
        email: 'Use a permanent email address',
      },
    );
  const rules = parseBlocklist(s.blocklist);
  if (blockedBy(rules, { email, ip })) {
    logger.warn({ ip, rule: 'blocklist' }, 'signup refused');
    throw refuse('SIGNUP_BLOCKED', 'We couldn’t create this account. Please contact support.');
  }
  // Someone whose earlier account in the same email family was banned.
  const banned = await db('users')
    .where({ status: 'banned' })
    .whereRaw('LOWER(email) LIKE ?', [`%@${k.domain}`])
    .select('email')
    .limit(500);
  if (banned.some((u) => emailKeys(u.email).family === k.family))
    throw refuse('SIGNUP_BLOCKED', 'We couldn’t create this account. Please contact support.');
  const local = !ip || /^(127\.|::1$|::ffff:127\.)/.test(ip);
  if (!local && s.perIpPerDay > 0) {
    const since = new Date(Date.now() - 86_400_000);
    const n = await db('login_history')
      .where({ ip, reason: 'register', success: true })
      .where('created_at', '>=', since)
      .count({ n: '*' })
      .first();
    if (Number(n?.n ?? 0) >= s.perIpPerDay)
      throw new AppError(
        'TOO_MANY_SIGNUPS',
        'Too many new accounts from this network today. Please try again tomorrow or contact support.',
        429,
      );
  }
  void name;
}

/** Unconfirmed accounts may set up for a while; after that, changes wait until they confirm. */
export async function assertVerified(user, { impersonating = false } = {}) {
  if (!user || user.email_verified_at || user.platform_role || impersonating) return;
  const { verifyWithinHours, since } = await signupSettings();
  if (!(verifyWithinHours > 0)) return;
  const start = Math.max(new Date(user.created_at).getTime(), since.getTime());
  if (Date.now() - start < verifyWithinHours * 3_600_000) return;
  throw new AppError(
    'EMAIL_NOT_VERIFIED',
    `Your account’s email address (${user.email}) isn’t confirmed yet, so changes are paused. Open the confirmation email we sent to ${user.email} (check spam too), or click “Resend email” at the top of the page.`,
    403,
  );
}

/** Warning badges for the admin users list/detail. */
export async function riskOf(u, { rules, extra = {} } = {}) {
  const list = rules ?? parseBlocklist((await signupSettings()).blocklist);
  const out = [];
  if (blockedBy(list, { email: u.email })) out.push('Matches blocklist');
  if (!u.email_verified_at) out.push('Email not confirmed');
  if (looksLikeMash(u.name)) out.push('Name looks made up');
  if (DISPOSABLE.has(emailKeys(u.email).domain)) out.push('Temporary email');
  if (extra.sameIp > 0)
    out.push(`${extra.sameIp} other sign-up${extra.sameIp === 1 ? '' : 's'} from the same IP`);
  if (extra.noAssistant) out.push('No assistant set up');
  if (extra.fakePhone) out.push('Fake-looking phone');
  return out;
}

/** Admin "Block": ban the account and add its email family, sign-up IP and phone to the blocklist. */
export async function blockUser(userId, { reason, actorId } = {}) {
  const u = await db('users').where({ id: userId }).first();
  if (!u) return null;
  const reg = await db('login_history')
    .where({ user_id: u.id })
    .whereNotNull('ip')
    .orderBy('created_at', 'asc')
    .first('ip');
  const phones = await db('workspaces as w')
    .join('workspace_members as m', 'm.workspace_id', 'w.id')
    .where({ 'm.user_id': u.id, 'm.role': 'owner' })
    .select('w.settings');
  const lines = [
    `${emailKeys(u.email).family}  # ${u.name}, blocked ${new Date().toISOString().slice(0, 10)}`,
  ];
  if (reg?.ip && !/^(127\.|::1|::ffff:127\.)/.test(reg.ip))
    lines.push(reg.ip.replace(/^::ffff:/, ''));
  for (const w of phones) {
    const s = typeof w.settings === 'string' ? JSON.parse(w.settings || '{}') : (w.settings ?? {});
    const p = s?.profile?.phone || s?.contactPhone;
    if (p && !looksFakePhone(p)) lines.push(normalizePhone(p) || p);
  }
  const s = await signupSettings();
  const existing = parseBlocklist(s.blocklist);
  const add = lines.filter((l) => {
    const one = parseBlocklist(l)[0];
    return (
      one && !existing.some((r) => r.kind === one.kind && String(r.value) === String(one.value))
    );
  });
  if (add.length)
    await setSetting(
      'security',
      { signup: { blocklist: [s.blocklist.trim(), ...add].filter(Boolean).join('\n') } },
      actorId ?? null,
    );
  await db('users')
    .where({ id: u.id })
    .update({ status: 'banned', suspension_reason: reason || 'Fraud or fake account' });
  const sids = await db('user_sessions')
    .where({ user_id: u.id })
    .whereNull('revoked_at')
    .pluck('sid');
  await db('user_sessions').where({ user_id: u.id }).update({ revoked_at: new Date() });
  if (sids.length) await db('sessions').whereIn('sid', sids).delete();
  // Their workspaces stop serving the public too.
  await db('workspaces')
    .whereIn(
      'id',
      db('workspace_members').where({ user_id: u.id, role: 'owner' }).select('workspace_id'),
    )
    .where({ status: 'active' })
    .update({ status: 'suspended', suspension_reason: reason || 'Fraud or fake account' });
  return { added: add };
}

/** Delete unconfirmed accounts that never built anything. */
export async function cleanupUnverified(now = new Date()) {
  const { purgeUnverifiedDays, since } = await signupSettings();
  if (!(purgeUnverifiedDays > 0)) return 0;
  const cutoff = new Date(now.getTime() - purgeUnverifiedDays * 86_400_000);
  if (since > cutoff) return 0;
  const users = await db('users')
    .whereNull('email_verified_at')
    .whereNull('deleted_at')
    .whereNull('platform_role')
    .where('created_at', '<', cutoff)
    .limit(200);
  const { deleteAccount } = await import('./service.js');
  let n = 0;
  for (const u of users) {
    const wsIds = await db('workspace_members').where({ user_id: u.id }).pluck('workspace_id');
    const built = wsIds.length
      ? await Promise.all([
          db('bots').whereIn('workspace_id', wsIds).first('id'),
          db('products').whereIn('workspace_id', wsIds).first('id'),
          db('conversations').whereIn('workspace_id', wsIds).first('id'),
          db('invoices').whereIn('workspace_id', wsIds).where({ status: 'paid' }).first('id'),
        ])
      : [];
    if (built.some(Boolean)) continue;
    await deleteAccount(u);
    n++;
  }
  if (n) logger.info({ n }, 'removed unconfirmed sign-ups');
  return n;
}

registerJob('auth.signup.cleanup', async () => cleanupUnverified());
