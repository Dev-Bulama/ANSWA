/**
 * What kind of email just arrived (D-132): a bounce (the address doesn't exist), an automatic reply
 * (out of office, "thanks for your email, please write to …"), or a person.
 *
 *   classifyInbound(email) → { kind: 'bounce' | 'auto_reply' | 'human', failed: [], alternates: [] }
 *
 * - `failed`: the addresses a bounce says couldn't be reached (from the delivery-status report or the
 *   bounce text).
 * - `alternates`: other addresses an automatic reply points to ("please email reservations@…").
 *
 * Headers first (Auto-Submitted, X-Autoreply, multipart/report, mailer-daemon senders), then wording.
 * Pure function: no database, easy to test.
 */
import { stripQuoted } from './sanitize.js';

const EMAIL_RE = /[a-z0-9._%+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,24}/gi;
const lc = (s) => String(s ?? '').toLowerCase();

const BOUNCE_FROM =
  /^(mailer-daemon|postmaster|mail-?daemon|mail-?delivery|bounces?|mdaemon)(@|\+|$)/i;
const BOUNCE_NAME = /mail delivery (subsystem|system|service)|mailer-daemon|postmaster/i;
const BOUNCE_SUBJECT =
  /delivery status notification|undeliver(ed|able)|returned to sender|delivery (has )?failed|failure notice|mail delivery failed|could not be delivered|message not delivered|delivery failure|non-?delivery report|address not found/i;

const AUTO_SUBJECT =
  /^(auto(matic)?[ -]?(reply|response|answer)|autoreply|out of (the )?office|away from (the )?office|on (annual )?leave|thank(s| you) for (your )?(e-?mail|message|enquiry|inquiry|contacting|reaching out|interest))/i;
const AUTO_BODY = [
  /this is an? (automated|automatic|auto-?generated) (reply|response|message|email)/i,
  /(please )?do not reply to this (e-?mail|message)/i,
  /this (mailbox|inbox|e-?mail address|address) is (not monitored|unattended|no longer (in use|monitored))/i,
  /i('m| am) (currently )?(out of (the )?office|away|on (annual )?leave)/i,
  /we('ve| have) received your (e-?mail|message|enquiry|inquiry)/i,
  /thank(s| you) for (your )?(e-?mail|message|interest|enquiry|inquiry|contacting us|reaching out)[\s\S]{0,400}?\b(please|kindly)\b[\s\S]{0,40}?\b(e-?mail|contact|write to|reach|send|visit)\b/i,
];

const isNoReply = (e) =>
  /^(no-?reply|do-?not-?reply|noreply|bounce|mailer-daemon|postmaster)/i.test(e);

function bodyText(email) {
  const parts = [email.text ?? ''];
  // The machine-readable part of a bounce (message/delivery-status) is often an attachment.
  for (const a of email.attachments ?? [])
    if (/delivery-status|rfc822-headers|text\/plain/i.test(a.contentType ?? '') && a.content)
      parts.push(Buffer.isBuffer(a.content) ? a.content.toString('utf8') : String(a.content));
  return parts.join('\n');
}

/** Addresses a bounce reports as failed. */
export function failedRecipients(email, ours = []) {
  const text = bodyText(email);
  const out = new Set();
  const add = (e) => {
    const v = lc(e)
      .replace(/[<>.;,]+$/g, '')
      .replace(/^</, '');
    if (v.includes('@') && !ours.includes(v) && !isNoReply(v)) out.add(v);
  };
  for (const m of text.matchAll(/(?:final|original)-recipient:\s*rfc822;\s*<?([^\s>]+)/gi))
    add(m[1]);
  for (const m of text.matchAll(/^\s*<([^>\s]+@[^>\s]+)>\s*:/gm)) add(m[1]);
  for (const m of text.matchAll(
    /(?:delivered to|delivery to|to the following (?:recipients?|addresses?)[^\n]*|could not be delivered to|failed recipient|recipient address(?: rejected)?:?|address couldn'?t be found[^\n]*?)\s*:?\s*<?([a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,24})/gi,
  ))
    add(m[1]);
  // Gmail: "Your message wasn't delivered to x@y because …"
  for (const m of text.matchAll(/wasn'?t delivered to\s+<?([^\s>]+@[^\s>]+?)>?\s/gi)) add(m[1]);
  return [...out].slice(0, 10);
}

/** Other addresses an automatic reply suggests writing to. */
export function suggestedAddresses(email, ours = []) {
  const own = lc(email.from?.address);
  const text = stripQuoted(email.text ?? '');
  const out = [];
  for (const m of text.matchAll(EMAIL_RE)) {
    const e = lc(m[0]).replace(/\.$/, '');
    if (e === own || ours.includes(e) || isNoReply(e) || out.includes(e)) continue;
    if (/\.(png|jpe?g|gif|webp|svg)$/.test(e)) continue;
    out.push(e);
  }
  // Same company first.
  const domainOf = (e) => e.split('@')[1];
  const ownDomain = own.split('@')[1];
  return out.sort((a, b) => (domainOf(b) === ownDomain) - (domainOf(a) === ownDomain)).slice(0, 3);
}

export function isBounce(email) {
  const from = lc(email.from?.address);
  const ct = lc(email.headers?.['content-type']);
  const subject = email.subject ?? '';
  if (/multipart\/report/.test(ct) && /delivery-status/.test(ct)) return true;
  if (BOUNCE_FROM.test(from)) return true;
  return BOUNCE_SUBJECT.test(subject) && BOUNCE_NAME.test(email.from?.name ?? '');
}

export function isAutoReply(email) {
  const h = email.headers ?? {};
  if (
    /auto-replied|auto-generated|auto-notified/i.test(h['auto-submitted'] ?? '') ||
    h['x-autoreply'] ||
    h['x-autorespond'] ||
    h['x-autoresponder'] ||
    /auto_?reply/i.test(h['x-mailer'] ?? '')
  )
    return true;
  if (AUTO_SUBJECT.test(String(email.subject ?? '').replace(/^(re|aw|fw|fwd):\s*/i, '')))
    return true;
  // Wording: only for short messages, so a real, longer reply that thanks us isn't mistaken.
  const text = stripQuoted(email.text ?? '');
  return text.length < 1500 && AUTO_BODY.some((re) => re.test(text));
}

/**
 * @param {{from:{address:string,name?:string}, subject?:string, text?:string, headers?:object,
 *   attachments?:Array}} email
 * @param {string[]} ours our own addresses (never reported as failed or suggested)
 */
export function classifyInbound(email, ours = []) {
  const mine = ours.map(lc);
  if (isBounce(email))
    return { kind: 'bounce', failed: failedRecipients(email, mine), alternates: [] };
  if (isAutoReply(email))
    return { kind: 'auto_reply', failed: [], alternates: suggestedAddresses(email, mine) };
  return { kind: 'human', failed: [], alternates: [] };
}
