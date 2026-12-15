/**
 * A customer's own mailbox (Hostinger, Zoho, Titan, Gmail…) used over SMTP (send) and IMAP (receive),
 * for domains whose mail lives at a mailbox provider (D-104).
 *
 *   mailboxConnector(cfg) → {
 *     verify()                         log in to SMTP and IMAP → { uidValidity, uidNext }
 *     send(msg)                        same message shape as the provider drivers → { id, raw }
 *     appendSent(raw)                  best effort: keep a copy in the mailbox's Sent folder
 *     fetchNew({ uidValidity, lastUid, max }) → { uidValidity, lastUid, messages: [{ uid, raw }] }
 *   }
 *
 * Hosts are user-supplied, so every connection goes to an address vetted by resolvePublic() (no
 * private networks), with TLS checked against the hostname. Tests swap the whole thing with
 * `setMailboxConnector`.
 */
import nodemailer from 'nodemailer';
import MailComposer from 'nodemailer/lib/mail-composer/index.js';
import { ImapFlow } from 'imapflow';
import dns from 'node:dns/promises';
import { resolvePublic } from '../../lib/ssrf.js';
import { fmtAddress } from './providers.js';

let factory = null;
export function setMailboxConnector(fn) {
  factory = fn ?? null;
}

const SMTP_PORTS = new Set([465, 587, 25, 2525]);
const IMAP_PORTS = new Set([993, 143]);
const TIMEOUT = 20_000;
let RETRY_MS = 2000;
/** Tests: no wait before the second connection attempt. */
export const setMailboxRetryDelay = (ms) => {
  RETRY_MS = ms;
};

/** An error with a `kind` the service turns into plain words. */
function connError(kind, err, server) {
  const e = new Error(err?.message || kind);
  e.kind = kind;
  e.server = server;
  return e;
}

function classify(err, server) {
  if (err?.kind) return err;
  const code = String(err?.code ?? '');
  const msg = `${err?.message ?? ''} ${err?.response ?? ''} ${err?.responseText ?? ''}`;
  // Network problems first: their messages can contain the host name (which may say anything).
  if (code === 'SSRF_BLOCKED') return connError('private', err, server);
  if (code === 'DNS_FAILED' || /^(ENOTFOUND|EAI_AGAIN)$/.test(code))
    return connError('host', err, server);
  // A certificate for another name: common on cPanel hosts when mail.<domain> isn't on the certificate.
  if (
    /^(ERR_TLS_CERT_ALTNAME_INVALID|DEPTH_ZERO_SELF_SIGNED_CERT|SELF_SIGNED_CERT_IN_CHAIN|CERT_HAS_EXPIRED|UNABLE_TO_VERIFY_LEAF_SIGNATURE)$/.test(
      code,
    ) ||
    /altnames|self[- ]signed certificate|certificate has expired/i.test(msg)
  )
    return connError('cert', err, server);
  if (/^(ECONNREFUSED|ETIMEDOUT|ECONNRESET|EHOSTUNREACH|ENETUNREACH|ESOCKET|ETLS|CERT_)/.test(code))
    return connError('unreachable', err, server);
  if (
    err?.authenticationFailed ||
    code === 'EAUTH' ||
    Number(err?.responseCode) === 535 ||
    /authenticat|credentials|password|LOGIN failed|AUTHENTICATIONFAILED/i.test(msg)
  )
    return connError('auth', err, server);
  return connError('unreachable', err, server);
}

async function vetted(host, port, allowed, server) {
  if (!allowed.has(Number(port))) throw connError('port', null, server);
  try {
    // IPv4 first: shared hosting often has no working IPv6 route out (D-147), which shows up as resets.
    const r = await resolvePublic(String(host), (h, o) =>
      dns.lookup(h, o).then((rs) => [...rs].sort((a, b) => a.family - b.family)),
    );
    return r.address;
  } catch (err) {
    throw classify(err, server);
  }
}

function realConnector(cfg) {
  const smtpPort = Number(cfg.smtpPort);
  const imapPort = Number(cfg.imapPort);
  const auth = { user: cfg.username, pass: cfg.password };

  async function smtp() {
    const ip = await vetted(cfg.smtpHost, smtpPort, SMTP_PORTS, 'smtp');
    return nodemailer.createTransport({
      host: ip,
      port: smtpPort,
      secure: smtpPort === 465,
      requireTLS: smtpPort !== 465,
      auth,
      tls: { servername: cfg.smtpHost },
      connectionTimeout: TIMEOUT,
      greetingTimeout: TIMEOUT,
      socketTimeout: 60_000,
    });
  }

  async function imap(fn, retried = false) {
    const ip = await vetted(cfg.imapHost, imapPort, IMAP_PORTS, 'imap');
    const client = new ImapFlow({
      host: ip,
      port: imapPort,
      secure: imapPort === 993,
      auth,
      tls: { servername: cfg.imapHost },
      servername: cfg.imapHost,
      logger: false,
      connectionTimeout: TIMEOUT,
      greetingTimeout: TIMEOUT,
      socketTimeout: 60_000,
    });
    client.on('error', () => {}); // surfaced through the awaited calls
    try {
      await client.connect();
    } catch (err) {
      const e = classify(err, 'imap');
      // A reset or timeout is usually a passing blip: try once more before giving up.
      if (e.kind !== 'unreachable' || retried) throw e;
      client.close();
      await new Promise((r) => setTimeout(r, RETRY_MS));
      return imap(fn, true);
    }
    try {
      return await fn(client);
    } finally {
      await client.logout().catch(() => client.close());
    }
  }

  return {
    async verify() {
      const t = await smtp();
      try {
        await t.verify();
      } catch (err) {
        throw classify(err, 'smtp');
      } finally {
        t.close();
      }
      return imap(async (c) => {
        const st = await c.status('INBOX', { uidNext: true, uidValidity: true });
        return { uidValidity: Number(st.uidValidity), uidNext: Number(st.uidNext) };
      });
    },

    async send(msg) {
      const all = [...(msg.to ?? []), ...(msg.cc ?? []), ...(msg.bcc ?? [])].map((a) => a.address);
      const raw = await new MailComposer({
        from: fmtAddress(msg.from),
        to: (msg.to ?? []).map(fmtAddress),
        cc: (msg.cc ?? []).map(fmtAddress),
        replyTo: msg.replyTo || undefined,
        subject: msg.subject,
        html: msg.html,
        text: msg.text,
        headers: msg.headers,
        messageId: msg.headers?.['Message-ID'],
        attachments: (msg.attachments ?? []).map((a) => ({
          filename: a.filename,
          contentType: a.contentType,
          content: a.content,
          cid: a.contentId || undefined,
        })),
      })
        .compile()
        .build();
      const t = await smtp();
      try {
        const info = await t.sendMail({
          envelope: { from: msg.from.address, to: all },
          raw,
        });
        return { id: info.messageId ?? msg.headers?.['Message-ID'] ?? null, raw };
      } catch (err) {
        const e = classify(err, 'smtp');
        // 5xx from the server: retrying won't help.
        e.permanent = Number(err?.responseCode) >= 500 || e.kind === 'auth';
        throw e;
      } finally {
        t.close();
      }
    },

    async appendSent(raw) {
      return imap(async (c) => {
        const boxes = await c.list();
        const sent =
          boxes.find((b) => b.specialUse === '\\Sent') ??
          boxes.find((b) => /^(inbox[./])?sent( (items|messages|mail))?$/i.test(b.path));
        if (sent) await c.append(sent.path, raw, ['\\Seen']);
        return Boolean(sent);
      });
    },

    async fetchNew({ uidValidity, lastUid, max = 25 }) {
      return imap(async (c) => {
        const lock = await c.getMailboxLock('INBOX');
        try {
          const box = c.mailbox;
          const validity = Number(box.uidValidity);
          const next = Number(box.uidNext);
          // New connection or a rebuilt mailbox: start from now, don't import the whole history.
          // (Connecting stores uidValidity; lastUid can be 0 when the inbox was empty, so it
          // mustn't count as "new" or the first email ever received would be skipped.)
          if (!uidValidity || Number(uidValidity) !== validity)
            return { uidValidity: validity, lastUid: Math.max(0, next - 1), messages: [] };
          if (next <= lastUid + 1) return { uidValidity: validity, lastUid, messages: [] };
          // A bounded UID range (never "n:*", which always returns the newest message).
          const range = `${lastUid + 1}:${Math.min(next - 1, lastUid + max)}`;
          const messages = (await c.fetchAll(range, { uid: true, source: true }, { uid: true }))
            .filter((m) => m.uid > lastUid && m.source)
            .map((m) => ({ uid: m.uid, raw: m.source }))
            .sort((a, b) => a.uid - b.uid);
          if (!messages.length)
            return { uidValidity: validity, lastUid: Math.min(next - 1, lastUid + max), messages };
          return { uidValidity: validity, lastUid, messages };
        } finally {
          lock.release();
        }
      });
    },
  };
}

/** @param {{ email:string, username:string, password:string, smtpHost:string, smtpPort:number, imapHost:string, imapPort:number }} cfg */
export function mailboxConnector(cfg) {
  return factory ? factory(cfg) : realConnector(cfg);
}
