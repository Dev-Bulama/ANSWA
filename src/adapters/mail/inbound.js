/**
 * Inbound email webhooks → one normalised shape (Phase 9B). Every parser first authenticates the
 * request; unauthenticated requests never reach the parser.
 *
 *   Resend      `email.received` (Svix-signed, metadata only) → full content fetched from the API
 *   Mailgun     route `store(notify=…)` (HMAC-SHA256 of timestamp+token) → stored MIME fetched
 *   Postmark    inbound hook JSON (basic auth in the hook URL)
 *   Cloudflare  our Email Worker posts the raw MIME (HMAC-SHA256 of the body, per-domain secret)
 *   mock        the in-app simulator (never over HTTP)
 *
 * @typedef {{address: string, name: string}} Addr
 * @typedef {object} InboundEmail
 * @property {string} provider
 * @property {string|null} providerId
 * @property {string[]} envelopeTo   recipients on our domain(s)
 * @property {Addr} from
 * @property {Addr[]} to
 * @property {Addr[]} cc
 * @property {string|null} replyTo
 * @property {string} subject
 * @property {string|null} messageId
 * @property {string|null} inReplyTo
 * @property {string[]} references
 * @property {Date} date
 * @property {string} text
 * @property {string|null} html
 * @property {Record<string,string>} headers   lower-cased names
 * @property {{filename: string, contentType: string, size: number, content: Buffer, contentId: string|null, inline: boolean}[]} attachments
 * @property {number|null} spamScore
 * @property {{spf: string|null, dkim: string|null, dmarc: string|null}} auth
 */
import crypto from 'node:crypto';
import { simpleParser } from 'mailparser';

const same = (a, b) => {
  const x = Buffer.from(String(a ?? ''));
  const y = Buffer.from(String(b ?? ''));
  return x.length > 0 && x.length === y.length && crypto.timingSafeEqual(x, y);
};

export const bareId = (v) =>
  String(v ?? '')
    .trim()
    .replace(/^<|>$/g, '') || null;

export function parseAddrList(v) {
  if (!v) return [];
  if (Array.isArray(v))
    return v
      .flatMap((x) =>
        typeof x === 'string'
          ? parseAddrList(x)
          : [
              {
                address: String(x.Email ?? x.email ?? x.address ?? '').toLowerCase(),
                name: String(x.Name ?? x.name ?? ''),
              },
            ],
      )
      .filter((a) => a.address.includes('@'));
  return String(v)
    .split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/)
    .map((part) => {
      const m = part.match(/^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/);
      return m
        ? { name: m[1].trim(), address: m[2].trim().toLowerCase() }
        : { name: '', address: part.trim().toLowerCase() };
    })
    .filter((a) => a.address.includes('@'));
}

/** spf=pass dkim=fail dmarc=none from Authentication-Results / Received-SPF headers. */
export function parseAuthResults(headers) {
  const ar = String(
    headers['authentication-results'] ?? headers['arc-authentication-results'] ?? '',
  );
  const pick = (k) => ar.match(new RegExp(`\\b${k}=([a-z]+)`, 'i'))?.[1]?.toLowerCase() ?? null;
  const spf =
    pick('spf') ??
    String(headers['received-spf'] ?? '')
      .match(/^\s*([a-z]+)/i)?.[1]
      ?.toLowerCase() ??
    null;
  return { spf, dkim: pick('dkim'), dmarc: pick('dmarc') };
}

export function spamScoreOf(headers) {
  // SpamAssassin's own line has the real score ("No, score=2.5 required=5.0 …"): trust it first.
  const status = String(headers['x-spam-status'] ?? '');
  const m = status.match(/score=(-?[\d.]+)/i);
  if (m) return Number(m[1]);
  for (const h of ['x-spam-score', 'x-mailgun-sscore', 'x-ses-spam-score']) {
    const raw = String(headers[h] ?? '').trim();
    const n = Number.parseFloat(raw);
    if (!Number.isFinite(n)) continue;
    // cPanel/Exim writes X-Spam-Score as tenths ("25" = 2.5), alongside X-Spam-Bar.
    if (h === 'x-spam-score' && headers['x-spam-bar'] != null && /^-?\d+$/.test(raw)) return n / 10;
    return n;
  }
  return null;
}

/** The receiving server's own spam decision (X-Spam-Flag / X-Spam-Status), or null if none. */
export function spamFlagOf(headers) {
  const flag = String(headers['x-spam-flag'] ?? '').trim();
  if (flag) return /^yes/i.test(flag);
  const status = String(headers['x-spam-status'] ?? '').trim();
  if (/^yes\b/i.test(status)) return true;
  if (/^no\b/i.test(status)) return false;
  return null;
}

const refsOf = (v) =>
  String(v ?? '')
    .split(/\s+/)
    .map(bareId)
    .filter(Boolean);

/** Parse a raw MIME message (Buffer) with mailparser into the normalised shape. */
export async function parseMime(raw, { provider, providerId = null, envelopeTo = [] } = {}) {
  const m = await simpleParser(raw, { skipImageLinks: true, skipTextToHtml: true });
  const headers = {};
  for (const [k, v] of m.headers)
    headers[k.toLowerCase()] =
      typeof v === 'string' ? v : (v?.text ?? v?.value ?? JSON.stringify(v));
  for (const l of m.headerLines ?? []) {
    const key = l.key.toLowerCase();
    if (!headers[key] || typeof headers[key] !== 'string')
      headers[key] = l.line.slice(l.line.indexOf(':') + 1).trim();
  }
  const addrs = (a) =>
    (a?.value ?? []).map((x) => ({
      address: String(x.address ?? '').toLowerCase(),
      name: x.name ?? '',
    }));
  const to = addrs(m.to);
  return {
    provider,
    providerId,
    envelopeTo: envelopeTo.length
      ? envelopeTo.map((x) => x.toLowerCase())
      : to.map((t) => t.address),
    from: addrs(m.from)[0] ?? { address: '', name: '' },
    to,
    cc: addrs(m.cc),
    replyTo: addrs(m.replyTo)[0]?.address ?? null,
    subject: m.subject ?? '',
    messageId: bareId(m.messageId),
    inReplyTo: bareId(m.inReplyTo),
    references: Array.isArray(m.references)
      ? m.references.map(bareId).filter(Boolean)
      : refsOf(m.references),
    date: m.date ?? new Date(),
    text: m.text ?? '',
    html: m.html || null,
    headers,
    attachments: (m.attachments ?? []).map((a) => ({
      filename: a.filename || 'attachment',
      contentType: a.contentType || 'application/octet-stream',
      size: a.size ?? a.content?.length ?? 0,
      content: a.content,
      contentId: bareId(a.contentId),
      inline: a.contentDisposition === 'inline' && Boolean(a.contentId),
    })),
    spamScore: spamScoreOf(headers),
    spamFlag: spamFlagOf(headers),
    auth: parseAuthResults(headers),
  };
}

// ---------------------------------------------------------------- signatures

/** Svix (Resend webhooks): HMAC-SHA256 over "id.timestamp.body" with the base64 secret after whsec_. */
export function verifySvix(
  rawBody,
  headers,
  secret,
  { toleranceSec = 300, now = Date.now() } = {},
) {
  const id = headers['svix-id'];
  const ts = headers['svix-timestamp'];
  const sigs = String(headers['svix-signature'] ?? '');
  if (!secret || !id || !ts || !sigs) return false;
  if (Math.abs(now / 1000 - Number(ts)) > toleranceSec) return false;
  const key = Buffer.from(String(secret).replace(/^whsec_/, ''), 'base64');
  const expected = crypto
    .createHmac('sha256', key)
    .update(`${id}.${ts}.${rawBody.toString('utf8')}`)
    .digest('base64');
  return sigs.split(' ').some((s) => same(s.split(',')[1], expected));
}

/** Mailgun: HMAC-SHA256(signingKey, timestamp + token) as hex. */
export function verifyMailgun(
  { timestamp, token, signature },
  signingKey,
  { now = Date.now() } = {},
) {
  if (!signingKey || !timestamp || !token || !signature) return false;
  if (Math.abs(now / 1000 - Number(timestamp)) > 900) return false;
  const expected = crypto
    .createHmac('sha256', signingKey)
    .update(`${timestamp}${token}`)
    .digest('hex');
  return same(signature, expected);
}

/** Postmark: basic auth embedded in the inbound hook URL. */
export function verifyBasic(authorization, user, password) {
  if (!password) return false;
  const m = String(authorization ?? '').match(/^Basic\s+(.+)$/i);
  if (!m) return false;
  return same(Buffer.from(m[1], 'base64').toString('utf8'), `${user}:${password}`);
}

/** Our Cloudflare Email Worker: hex HMAC-SHA256 of "timestamp.body" with the domain's secret. */
export function signWorker(rawBody, secret, timestamp = Math.floor(Date.now() / 1000)) {
  return {
    timestamp: String(timestamp),
    signature: crypto
      .createHmac('sha256', secret)
      .update(`${timestamp}.`)
      .update(rawBody)
      .digest('hex'),
  };
}
export function verifyWorker(rawBody, headers, secret, { now = Date.now() } = {}) {
  const ts = headers['x-mail-timestamp'];
  if (!secret || !ts || Math.abs(now / 1000 - Number(ts)) > 300) return false;
  return same(headers['x-mail-signature'], signWorker(rawBody, secret, ts).signature);
}

// ---------------------------------------------------------------- provider payloads

/** Postmark inbound JSON → normalised. */
export function parsePostmark(j) {
  const headers = {};
  for (const h of j.Headers ?? []) headers[String(h.Name).toLowerCase()] = String(h.Value);
  const to = parseAddrList(j.ToFull ?? j.To);
  return {
    provider: 'postmark',
    providerId: j.MessageID ?? null,
    envelopeTo: [
      ...new Set(
        [String(j.OriginalRecipient ?? '').toLowerCase(), ...to.map((t) => t.address)].filter(
          Boolean,
        ),
      ),
    ],
    from: parseAddrList(j.FromFull ? [j.FromFull] : j.From)[0] ?? { address: '', name: '' },
    to,
    cc: parseAddrList(j.CcFull ?? j.Cc),
    replyTo: parseAddrList(j.ReplyTo)[0]?.address ?? null,
    subject: j.Subject ?? '',
    messageId: bareId(headers['message-id']) ?? (j.MessageID ? `${j.MessageID}@postmark` : null),
    inReplyTo: bareId(headers['in-reply-to']),
    references: refsOf(headers.references),
    date: j.Date ? new Date(j.Date) : new Date(),
    text: j.TextBody ?? '',
    html: j.HtmlBody || null,
    headers,
    attachments: (j.Attachments ?? []).map((a) => {
      const content = Buffer.from(String(a.Content ?? ''), 'base64');
      return {
        filename: a.Name || 'attachment',
        contentType: a.ContentType || 'application/octet-stream',
        size: a.ContentLength ?? content.length,
        content,
        contentId: bareId(String(a.ContentID ?? '').replace(/^cid:/, '')),
        inline: Boolean(a.ContentID),
      };
    }),
    spamScore: spamScoreOf(headers),
    auth: parseAuthResults(headers),
  };
}

/** Resend `GET /emails/receiving/:id` → normalised (attachments downloaded by the caller). */
export function parseResendEmail(j, attachments = []) {
  const headers = {};
  if (Array.isArray(j.headers))
    for (const h of j.headers) headers[String(h.name).toLowerCase()] = String(h.value);
  else for (const [k, v] of Object.entries(j.headers ?? {})) headers[k.toLowerCase()] = String(v);
  const to = parseAddrList(j.to);
  return {
    provider: 'resend',
    providerId: j.id ?? null,
    envelopeTo: to.map((t) => t.address),
    from: parseAddrList(j.from)[0] ?? { address: '', name: '' },
    to,
    cc: parseAddrList(j.cc),
    replyTo: parseAddrList(j.reply_to)[0]?.address ?? null,
    subject: j.subject ?? '',
    messageId: bareId(j.message_id ?? headers['message-id']),
    inReplyTo: bareId(headers['in-reply-to']),
    references: refsOf(headers.references),
    date: j.created_at ? new Date(j.created_at) : new Date(),
    text: j.text ?? '',
    html: j.html || null,
    headers,
    attachments,
    spamScore: spamScoreOf(headers),
    auth: parseAuthResults(headers),
  };
}

/** Parse a provider webhook body that may be JSON, urlencoded or multipart. */
export async function readBody(rawBody, contentType = '') {
  const ct = String(contentType).toLowerCase();
  if (ct.includes('json')) return JSON.parse(rawBody.toString('utf8') || '{}');
  if (ct.includes('multipart/form-data') || ct.includes('application/x-www-form-urlencoded')) {
    const fd = await new Response(rawBody, { headers: { 'content-type': contentType } }).formData();
    const out = {};
    for (const [k, v] of fd) if (typeof v === 'string') out[k] = v;
    return out;
  }
  return {};
}
