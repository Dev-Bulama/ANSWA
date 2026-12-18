/**
 * Contact checks before a prospect is qualified (D-165). Never sends anything to the address (no SMTP
 * probing: it annoys mail servers and gets senders blocked); it checks what can be checked politely:
 * - syntax, disposable or placeholder domains, role addresses (info@, hello@: fine, just less personal);
 * - the domain receives mail (MX, else an A record, RFC 5321) via DNS.
 * Status: `verified` (domain takes mail and the address is on the business's own domain or published by
 * the business), `unverified` (couldn't check or free mail), `invalid` (bad syntax, disposable, or the
 * domain doesn't exist or can't receive mail). Reserved test domains (.example, .test, .invalid,
 * .localhost) are never looked up.
 */
import dns from 'node:dns';
import { env } from '../../config/env.js';
import { normalizePhone } from '../../lib/phone.js';

const SYNTAX =
  /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i;
const DISPOSABLE = new Set(
  'mailinator.com guerrillamail.com 10minutemail.com tempmail.com temp-mail.org yopmail.com trashmail.com getnada.com sharklasers.com dispostable.com maildrop.cc throwawaymail.com fakeinbox.com mintemail.com mohmal.com emailondeck.com'.split(
    ' ',
  ),
);
const PLACEHOLDER =
  /^(test|example|sample|demo|user|email|your(name|email)?|name)@|@(domain|email|yourdomain|company)\.com$/i;
const ROLE =
  /^(info|hello|contact|admin|office|enquir(y|ies)|inquir(y|ies)|sales|support|mail|team|reception|customercare|care|help)\b/i;
const FREE = /@(gmail|yahoo|hotmail|outlook|live|icloud|aol|ymail|proton(mail)?)\./i;
const RESERVED = /\.(example|test|invalid|localhost)$/i;

const dnsLookup = async (domain) => {
  const r = new dns.promises.Resolver({ timeout: 3000, tries: 1 });
  try {
    const mx = await r.resolveMx(domain);
    if (mx.length) return { exists: true, mail: true };
  } catch (err) {
    if (err.code === 'ENOTFOUND') return { exists: false, mail: false };
    if (err.code !== 'ENODATA') throw err;
  }
  try {
    return { exists: true, mail: (await r.resolve4(domain)).length > 0 };
  } catch (err) {
    if (['ENOTFOUND', 'ENODATA'].includes(err.code))
      return { exists: err.code !== 'ENOTFOUND', mail: false };
    throw err;
  }
};
/** Tests: swap the DNS check (domain → { exists, mail }); null restores it. */
// "Doesn't exist" is only believed when DNS works at all: a server whose resolver is down or blocked
// would otherwise mark every address invalid. A well-known domain is asked first (cached 10 minutes).
let canary = { at: 0, ok: false };
async function dnsWorks() {
  if (canary.at > Date.now() - 600_000) return canary.ok;
  const ok = await dnsLookup('gmail.com')
    .then((r) => r.exists && r.mail)
    .catch(() => false);
  canary = { at: Date.now(), ok };
  return ok;
}
const checkedLookup = async (domain) => {
  const r = await dnsLookup(domain);
  if (r.exists && r.mail) return r;
  if (!(await dnsWorks())) throw new Error('DNS unavailable');
  return r;
};
let lookup = checkedLookup;
const cache = new Map();
export function setMxLookup(fn) {
  lookup = fn ?? checkedLookup;
  cache.clear();
}

/** { status, reasons, role, free } for one address. */
export async function checkEmail(email, { siteHost = null } = {}) {
  const e = String(email ?? '')
    .trim()
    .toLowerCase();
  const reasons = [];
  if (!SYNTAX.test(e))
    return { status: 'invalid', reasons: ['Not a valid email address'], role: false, free: false };
  const domain = e.split('@')[1];
  if (DISPOSABLE.has(domain))
    return { status: 'invalid', reasons: ['Disposable email domain'], role: false, free: false };
  if (PLACEHOLDER.test(e))
    return { status: 'invalid', reasons: ['Placeholder address'], role: false, free: false };
  const role = ROLE.test(e);
  const free = FREE.test(e);
  if (role) reasons.push('General business address');
  if (free) reasons.push('Free email provider');
  if (RESERVED.test(domain) || env.DEMO_MODE === 'on')
    return { status: 'unverified', reasons: [...reasons, 'Not checked'], role, free };
  let r = cache.get(domain);
  if (!r || r.at < Date.now() - 3600_000) {
    try {
      r = { ...(await lookup(domain)), at: Date.now() };
    } catch {
      return {
        status: 'unverified',
        reasons: [...reasons, 'Mail server check timed out'],
        role,
        free,
      };
    }
    if (cache.size > 2000) cache.delete(cache.keys().next().value);
    cache.set(domain, r);
  }
  if (!r.exists)
    return { status: 'invalid', reasons: ['The email domain doesn’t exist'], role, free };
  if (!r.mail)
    return { status: 'invalid', reasons: ['The email domain can’t receive mail'], role, free };
  const ownDomain =
    siteHost &&
    (domain === siteHost || domain.endsWith(`.${siteHost}`) || siteHost.endsWith(domain));
  return { status: ownDomain ? 'verified' : 'unverified', reasons, role, free };
}

/** E.164 for a published phone, or null when it isn't a valid number for the country. */
export function checkPhone(raw, country = 'NG') {
  const e164 = normalizePhone(raw, country ?? 'NG');
  if (!e164) return null;
  // Nigerian numbers: +234 then 10 digits.
  if (e164.startsWith('+234') && e164.length !== 14) return null;
  return e164;
}
