/**
 * Business email providers (Phase 9B). One driver per provider, each with the parts it supports:
 *
 *   createDomain(domain)        register the business domain → { id, records: DnsRecord[] }
 *   domainStatus(id, domain)    ask the provider to (re)verify → { verified, detail }
 *   send(msg)                   send one email (threading headers + attachments) → { id }
 *   setupInbound({ domain, url })  route the domain's mail to our webhook → { routeId, records }
 *   smtpCredentials(domain, providerId)  domain-restricted SMTP login for Gmail "Send mail as"
 *   fetchInbound(id)            (Resend) full content of a received email
 *   verify()                    Test Connection in Admin
 *
 * A DnsRecord is { purpose, type, host, value, priority? } with `host` relative to the domain ('@' = root).
 * Endpoint shapes follow each provider's public API reference; base URLs are admin settings (D-093).
 * The mock driver answers instantly and never touches the network (Demo Mode, tests).
 */
import crypto from 'node:crypto';
import MailComposer from 'nodemailer/lib/mail-composer/index.js';
import { AwsClient } from 'aws4fetch';
import { providerFetch } from '../http.js';

/** "Name" <a@b.c> */
export function fmtAddress(a) {
  if (!a) return '';
  const name = String(a.name ?? '')
    .replace(/["\\\r\n]/g, '')
    .trim();
  return name ? `"${name}" <${a.address}>` : a.address;
}

const list = (v) => (v ?? []).filter(Boolean);

/** Turn an FQDN from a provider into a host relative to `domain` ('@' for the root). */
export function relHost(name, domain) {
  const n = String(name ?? '')
    .toLowerCase()
    .replace(/\.$/, '');
  const d = domain.toLowerCase();
  if (!n || n === d || n === '@') return '@';
  return n.endsWith(`.${d}`) ? n.slice(0, -(d.length + 1)) : n;
}

const purposeOf = (r) => {
  const name = String(r.name ?? r.host ?? '').toLowerCase();
  const kind = String(r.record ?? r.purpose ?? '').toLowerCase();
  if (kind.includes('dkim') || name.includes('_domainkey')) return 'dkim';
  if (kind.includes('spf') || /^v=spf1/i.test(String(r.value ?? ''))) return 'spf';
  if (kind.includes('receiv')) return 'mx';
  if (String(r.type ?? r.record_type).toUpperCase() === 'MX') return 'return_path';
  return 'provider';
};

/** Build the raw MIME message (used by SES and for size accounting). */
export async function buildMime(msg) {
  const mail = new MailComposer({
    from: fmtAddress(msg.from),
    to: list(msg.to).map(fmtAddress).join(', '),
    cc: list(msg.cc).map(fmtAddress).join(', ') || undefined,
    bcc: list(msg.bcc).map(fmtAddress).join(', ') || undefined,
    replyTo: msg.replyTo || undefined,
    subject: msg.subject,
    html: msg.html,
    text: msg.text,
    messageId: msg.headers?.['Message-ID'],
    inReplyTo: msg.headers?.['In-Reply-To'],
    references: msg.headers?.References,
    headers: Object.fromEntries(
      Object.entries(msg.headers ?? {}).filter(
        ([k]) => !['Message-ID', 'In-Reply-To', 'References'].includes(k),
      ),
    ),
    attachments: list(msg.attachments).map((a) => ({
      filename: a.filename,
      content: a.content,
      contentType: a.contentType,
      cid: a.contentId || undefined,
    })),
  });
  // nodemailer would otherwise keep the BCC header in the raw message.
  mail.mail.bcc = msg.bcc?.length ? list(msg.bcc).map(fmtAddress).join(', ') : undefined;
  const node = mail.compile();
  node.keepBcc = false;
  return node.build();
}

// ---------------------------------------------------------------- mock

export function mockMailDriver() {
  const key = (domain) =>
    crypto.createHash('sha256').update(`dkim:${domain}`).digest('base64').slice(0, 40);
  return {
    name: 'mock',
    isMock: true,
    inbound: true,
    async createDomain(domain) {
      return {
        id: `mock_${crypto.createHash('sha1').update(domain).digest('hex').slice(0, 12)}`,
        records: [
          {
            purpose: 'dkim',
            type: 'TXT',
            host: 'mail._domainkey',
            value: `v=DKIM1; k=rsa; p=MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQ${key(domain)}IDAQAB`,
          },
        ],
        spfInclude: '_spf.demo-mail.invalid',
      };
    },
    async domainStatus() {
      return { verified: true, detail: 'Demo Mode: the sending provider accepts the domain.' };
    },
    async send() {
      return { id: `mock_${crypto.randomBytes(9).toString('hex')}` };
    },
    async setupInbound() {
      return {
        routeId: 'mock_route',
        records: [
          {
            purpose: 'mx',
            type: 'MX',
            host: '@',
            value: 'inbound.demo-mail.invalid',
            priority: 10,
          },
        ],
      };
    },
    async smtpCredentials(domain) {
      return {
        host: 'smtp.demo-mail.invalid',
        port: 587,
        username: `send@${domain}`,
        password: crypto.randomBytes(12).toString('base64url'),
      };
    },
    async verify() {
      return { ok: true, detail: 'Demo Mode: nothing is sent or received for real.' };
    },
  };
}

// ---------------------------------------------------------------- Resend

export function resendMailDriver({ apiKey, baseUrl, inboundMx }, fetchImpl) {
  const headers = { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' };
  const call = (path, opts = {}) =>
    providerFetch(`${baseUrl}${path}`, { headers, fetchImpl, ...opts });
  return {
    name: 'resend',
    isMock: false,
    inbound: true,
    async createDomain(domain) {
      const { json } = await call('/domains', {
        method: 'POST',
        body: JSON.stringify({ name: domain }),
      });
      // Copy exactly what Resend returns (record names and values change over time).
      return {
        id: json.id,
        records: list(json.records).map((r) => ({
          purpose: purposeOf(r),
          type: String(r.type).toUpperCase(),
          host: relHost(r.name, domain),
          value: r.value,
          priority: r.priority ?? null,
        })),
      };
    },
    async domainStatus(id) {
      await call(`/domains/${id}/verify`, { method: 'POST' }).catch(() => null);
      const { json } = await call(`/domains/${id}`);
      return { verified: json?.status === 'verified', detail: `Resend: ${json?.status ?? '?'}` };
    },
    async send(msg) {
      const { json } = await call('/emails', {
        method: 'POST',
        body: JSON.stringify({
          from: fmtAddress(msg.from),
          to: list(msg.to).map(fmtAddress),
          cc: list(msg.cc).map(fmtAddress),
          bcc: list(msg.bcc).map(fmtAddress),
          reply_to: msg.replyTo || undefined,
          subject: msg.subject,
          html: msg.html,
          text: msg.text,
          headers: msg.headers,
          attachments: list(msg.attachments).map((a) => ({
            filename: a.filename,
            content: a.content.toString('base64'),
            content_type: a.contentType,
          })),
        }),
      });
      return { id: json?.id };
    },
    async setupInbound() {
      // Receiving is switched on for the domain in Resend; mail arrives as `email.received` webhooks.
      return {
        routeId: null,
        records: [{ purpose: 'mx', type: 'MX', host: '@', value: inboundMx, priority: 10 }],
      };
    },
    async fetchInbound(id) {
      const { json } = await call(`/emails/receiving/${encodeURIComponent(id)}`);
      let attachments = [];
      if (json?.attachments?.length) {
        const r = await call(`/emails/receiving/${encodeURIComponent(id)}/attachments`).catch(
          () => null,
        );
        attachments = list(r?.json?.data ?? r?.json ?? []);
      }
      return { ...json, attachments };
    },
    async smtpCredentials(domain, providerId) {
      // A sending-only API key restricted to this domain is the SMTP password.
      const { json } = await call('/api-keys', {
        method: 'POST',
        body: JSON.stringify({
          name: `send-as ${domain}`,
          permission: 'sending_access',
          domain_id: providerId,
        }),
      });
      return { host: 'smtp.resend.com', port: 587, username: 'resend', password: json.token };
    },
    async verify() {
      await call('/domains');
      return { ok: true, detail: 'Resend API key accepted' };
    },
  };
}

// ---------------------------------------------------------------- Mailgun

export function mailgunMailDriver({ apiKey, baseUrl, inboundMx }, fetchImpl) {
  const authorization = `Basic ${Buffer.from(`api:${apiKey}`).toString('base64')}`;
  const form = (obj) => {
    const f = new URLSearchParams();
    for (const [k, v] of Object.entries(obj))
      for (const x of Array.isArray(v) ? v : [v]) if (x != null) f.append(k, String(x));
    return f.toString();
  };
  const call = (path, { body, ...opts } = {}) =>
    providerFetch(`${baseUrl}${path}`, {
      headers: {
        authorization,
        ...(body ? { 'content-type': 'application/x-www-form-urlencoded' } : {}),
      },
      body,
      fetchImpl,
      ...opts,
    });
  return {
    name: 'mailgun',
    isMock: false,
    inbound: true,
    async createDomain(domain) {
      const { json } = await call('/v4/domains', { method: 'POST', body: form({ name: domain }) });
      const records = [
        ...list(json.sending_dns_records).filter((r) => r.record_type !== 'CNAME'),
      ].map((r) => ({
        purpose: purposeOf({ ...r, type: r.record_type }),
        type: r.record_type,
        host: relHost(r.name, domain),
        value: r.value,
      }));
      return { id: domain, records };
    },
    async domainStatus(id) {
      const { json } = await call(`/v4/domains/${encodeURIComponent(id)}/verify`, {
        method: 'PUT',
      });
      const state = json?.domain?.state;
      return { verified: state === 'active', detail: `Mailgun: ${state ?? '?'}` };
    },
    async send(msg) {
      const fd = new FormData();
      fd.append('from', fmtAddress(msg.from));
      for (const t of list(msg.to)) fd.append('to', fmtAddress(t));
      for (const t of list(msg.cc)) fd.append('cc', fmtAddress(t));
      for (const t of list(msg.bcc)) fd.append('bcc', fmtAddress(t));
      fd.append('subject', msg.subject);
      if (msg.html) fd.append('html', msg.html);
      if (msg.text) fd.append('text', msg.text);
      if (msg.replyTo) fd.append('h:Reply-To', msg.replyTo);
      for (const [k, v] of Object.entries(msg.headers ?? {})) fd.append(`h:${k}`, v);
      for (const a of list(msg.attachments))
        fd.append('attachment', new Blob([a.content], { type: a.contentType }), a.filename);
      const domain = msg.from.address.split('@')[1];
      const { json } = await providerFetch(`${baseUrl}/v3/${encodeURIComponent(domain)}/messages`, {
        method: 'POST',
        headers: { authorization },
        body: fd,
        fetchImpl,
      });
      return { id: json?.id };
    },
    async setupInbound({ domain, url }) {
      const { json } = await call('/v3/routes', {
        method: 'POST',
        body: form({
          priority: 10,
          description: `business email ${domain}`,
          expression: `match_recipient(".*@${domain.replace(/\./g, '\\.')}")`,
          action: [`store(notify="${url}")`, 'stop()'],
        }),
      });
      return {
        routeId: json?.route?.id ?? null,
        records: list(inboundMx).map((value) => ({
          purpose: 'mx',
          type: 'MX',
          host: '@',
          value,
          priority: 10,
        })),
      };
    },
    /** The stored MIME message behind a `store(notify)` webhook. */
    async fetchStored(messageUrl) {
      const res = await (fetchImpl ?? fetch)(messageUrl, {
        headers: { authorization, accept: 'message/rfc822' },
        signal: AbortSignal.timeout(20_000),
      });
      if (!res.ok)
        throw Object.assign(new Error(`${res.status} stored message`), { status: res.status });
      const ct = res.headers.get('content-type') ?? '';
      if (ct.includes('json')) {
        const j = await res.json();
        return Buffer.from(String(j['body-mime'] ?? ''), 'utf8');
      }
      return Buffer.from(await res.arrayBuffer());
    },
    async smtpCredentials(domain) {
      const password = crypto.randomBytes(18).toString('base64url');
      const login = `send-as@${domain}`;
      await call(`/v3/domains/${encodeURIComponent(domain)}/credentials`, {
        method: 'POST',
        body: form({ login, password }),
      });
      return { host: 'smtp.mailgun.org', port: 587, username: login, password };
    },
    async verify() {
      await call('/v4/domains?limit=1');
      return { ok: true, detail: 'Mailgun API key accepted' };
    },
  };
}

// ---------------------------------------------------------------- Postmark

export function postmarkMailDriver({ accountToken, serverToken, baseUrl, inboundMx }, fetchImpl) {
  const acct = {
    'X-Postmark-Account-Token': accountToken,
    accept: 'application/json',
    'content-type': 'application/json',
  };
  const srv = {
    'X-Postmark-Server-Token': serverToken,
    accept: 'application/json',
    'content-type': 'application/json',
  };
  return {
    name: 'postmark',
    isMock: false,
    inbound: true,
    async createDomain(domain) {
      const { json } = await providerFetch(`${baseUrl}/domains`, {
        method: 'POST',
        headers: acct,
        fetchImpl,
        body: JSON.stringify({ Name: domain, ReturnPathDomain: `pm-bounces.${domain}` }),
      });
      return {
        id: String(json.ID),
        records: [
          {
            purpose: 'dkim',
            type: 'TXT',
            host: relHost(json.DKIMPendingHost || json.DKIMHost, domain),
            value: json.DKIMPendingTextValue || json.DKIMTextValue,
          },
          {
            purpose: 'return_path',
            type: 'CNAME',
            host: 'pm-bounces',
            value: json.ReturnPathDomainCNAMEValue || 'pm.mtasv.net',
          },
        ],
      };
    },
    async domainStatus(id) {
      const base = `${baseUrl}/domains/${encodeURIComponent(id)}`;
      await providerFetch(`${base}/verifyDkim`, { method: 'PUT', headers: acct, fetchImpl }).catch(
        () => null,
      );
      await providerFetch(`${base}/verifyReturnPath`, {
        method: 'PUT',
        headers: acct,
        fetchImpl,
      }).catch(() => null);
      const { json } = await providerFetch(base, { headers: acct, fetchImpl });
      return {
        verified: Boolean(json?.DKIMVerified),
        detail: `Postmark: DKIM ${json?.DKIMVerified ? 'verified' : 'pending'}, Return-Path ${json?.ReturnPathDomainVerified ? 'verified' : 'pending'}`,
      };
    },
    async send(msg) {
      const { json } = await providerFetch(`${baseUrl}/email`, {
        method: 'POST',
        headers: srv,
        fetchImpl,
        body: JSON.stringify({
          From: fmtAddress(msg.from),
          To: list(msg.to).map(fmtAddress).join(','),
          Cc: list(msg.cc).map(fmtAddress).join(',') || undefined,
          Bcc: list(msg.bcc).map(fmtAddress).join(',') || undefined,
          ReplyTo: msg.replyTo || undefined,
          Subject: msg.subject,
          HtmlBody: msg.html,
          TextBody: msg.text,
          MessageStream: 'outbound',
          Headers: Object.entries(msg.headers ?? {}).map(([Name, Value]) => ({ Name, Value })),
          Attachments: list(msg.attachments).map((a) => ({
            Name: a.filename,
            Content: a.content.toString('base64'),
            ContentType: a.contentType,
            ...(a.contentId ? { ContentID: `cid:${a.contentId}` } : {}),
          })),
        }),
      });
      return { id: json?.MessageID };
    },
    async setupInbound({ url }) {
      // The Postmark server's inbound hook points at our webhook (basic auth in the URL).
      await providerFetch(`${baseUrl}/server`, {
        method: 'PUT',
        headers: srv,
        fetchImpl,
        body: JSON.stringify({ InboundHookUrl: url }),
      });
      return {
        routeId: null,
        records: [{ purpose: 'mx', type: 'MX', host: '@', value: inboundMx, priority: 10 }],
      };
    },
    async verify() {
      const { json } = await providerFetch(`${baseUrl}/server`, { headers: srv, fetchImpl });
      return { ok: true, detail: `Postmark server "${json?.Name ?? 'OK'}"` };
    },
  };
}

// ---------------------------------------------------------------- Amazon SES (v2)

export function sesMailDriver({ region, accessKeyId, secretAccessKey }, fetchImpl) {
  const aws = new AwsClient({ accessKeyId, secretAccessKey, region, service: 'ses' });
  const base = `https://email.${region}.amazonaws.com/v2/email`;
  const signedFetch = async (url, init) => (fetchImpl ?? fetch)(await aws.sign(url, init));
  const call = (path, opts = {}) =>
    providerFetch(`${base}${path}`, {
      headers: { 'content-type': 'application/json' },
      fetchImpl: signedFetch,
      ...opts,
    });
  return {
    name: 'ses',
    isMock: false,
    inbound: false,
    async createDomain(domain) {
      const { json } = await call('/identities', {
        method: 'POST',
        body: JSON.stringify({ EmailIdentity: domain }),
      });
      return {
        id: domain,
        records: list(json?.DkimAttributes?.Tokens).map((t) => ({
          purpose: 'dkim',
          type: 'CNAME',
          host: `${t}._domainkey`,
          value: `${t}.dkim.amazonses.com`,
        })),
        spfInclude: 'amazonses.com',
      };
    },
    async domainStatus(id) {
      const { json } = await call(`/identities/${encodeURIComponent(id)}`);
      return {
        verified: Boolean(json?.VerifiedForSendingStatus),
        detail: `SES: DKIM ${json?.DkimAttributes?.Status ?? '?'}`,
      };
    },
    async send(msg) {
      const raw = await buildMime(msg);
      const { json } = await call('/outbound-emails', {
        method: 'POST',
        body: JSON.stringify({ Content: { Raw: { Data: raw.toString('base64') } } }),
      });
      return { id: json?.MessageId };
    },
    async verify() {
      const { json } = await call('/account');
      return {
        ok: true,
        detail: `SES sending ${json?.SendingEnabled ? 'enabled' : 'disabled'} in ${region}`,
      };
    },
  };
}

// ---------------------------------------------------------------- Brevo

export function brevoMailDriver({ apiKey, baseUrl }, fetchImpl) {
  const headers = {
    'api-key': apiKey,
    'content-type': 'application/json',
    accept: 'application/json',
  };
  const asRecord = (purpose, r, domain) =>
    r && {
      purpose,
      type: String(r.type ?? 'TXT').toUpperCase(),
      host: relHost(r.host_name ?? r.hostname ?? '@', domain),
      value: r.value,
    };
  return {
    name: 'brevo',
    isMock: false,
    inbound: false,
    async createDomain(domain) {
      const { json } = await providerFetch(`${baseUrl}/senders/domains`, {
        method: 'POST',
        headers,
        fetchImpl,
        body: JSON.stringify({ name: domain }),
      });
      const d = json?.dns_records ?? {};
      return {
        id: domain,
        records: [
          asRecord('provider', d.brevo_code, domain),
          asRecord('dkim', d.dkim_record, domain),
        ].filter(Boolean),
        spfInclude: 'spf.brevo.com',
      };
    },
    async domainStatus(id) {
      await providerFetch(`${baseUrl}/senders/domains/${encodeURIComponent(id)}/authenticate`, {
        method: 'PUT',
        headers,
        fetchImpl,
      }).catch(() => null);
      const { json } = await providerFetch(`${baseUrl}/senders/domains/${encodeURIComponent(id)}`, {
        headers,
        fetchImpl,
      });
      return {
        verified: Boolean(json?.authenticated),
        detail: `Brevo: ${json?.authenticated ? 'authenticated' : 'pending'}`,
      };
    },
    async send(msg) {
      const who = (a) => ({ email: a.address, ...(a.name ? { name: a.name } : {}) });
      const { json } = await providerFetch(`${baseUrl}/smtp/email`, {
        method: 'POST',
        headers,
        fetchImpl,
        body: JSON.stringify({
          sender: who(msg.from),
          to: list(msg.to).map(who),
          cc: msg.cc?.length ? msg.cc.map(who) : undefined,
          bcc: msg.bcc?.length ? msg.bcc.map(who) : undefined,
          replyTo: msg.replyTo ? { email: msg.replyTo } : undefined,
          subject: msg.subject,
          htmlContent: msg.html,
          textContent: msg.text,
          headers: msg.headers,
          attachment: msg.attachments?.length
            ? msg.attachments.map((a) => ({
                name: a.filename,
                content: a.content.toString('base64'),
              }))
            : undefined,
        }),
      });
      return { id: json?.messageId };
    },
    async verify() {
      const { json } = await providerFetch(`${baseUrl}/account`, { headers, fetchImpl });
      return { ok: true, detail: `Brevo account ${json?.email ?? 'OK'}` };
    },
  };
}
