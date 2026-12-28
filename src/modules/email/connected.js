/**
 * Connected mailboxes (D-104): a domain whose mail lives at a mailbox provider (option "mailbox",
 * e.g. Hostinger Email) can still be used here. The owner connects a mailbox with its password; we
 * send through the provider's SMTP server and pick up new mail from its IMAP inbox every couple of
 * minutes (job `email.mailboxes.poll`). No DNS changes, no platform email service needed.
 *
 * Each connection backs one shared address (email_addresses row), so the webmail, the unified inbox,
 * AI replies and the Growth Agent all work as for Business inbox addresses.
 */
import { db } from '../../db/knex.js';
import { AppError } from '../../lib/errors.js';
import { encrypt, decrypt } from '../../lib/crypto.js';
import { logger } from '../../lib/logger.js';
import { newPublicId } from '../../lib/ids.js';
import { assertWithinLimit } from '../../lib/planLimits.js';
import { registerJob } from '../../jobs/registry.js';
import { enqueue } from '../../jobs/queue.js';
import { mailboxConnector } from '../../adapters/mail/connected.js';
import { parseMime } from '../../adapters/mail/inbound.js';
import { getSetting } from '../platform/settings.service.js';
import { notifyWorkspace } from '../notifications/service.js';
import { LOCAL_RE } from './addresses.js';
import { emailLink } from './links.js';

/** Mail servers per mailbox provider (the owner can change them under "Server settings"). */
export const MAILBOX_SERVERS = {
  hostinger: {
    smtpHost: 'smtp.hostinger.com',
    smtpPort: 465,
    imapHost: 'imap.hostinger.com',
    imapPort: 993,
    passwordHelp: 'The password of this mailbox (the one you use for Hostinger webmail).',
  },
  titan: {
    smtpHost: 'smtp.titan.email',
    smtpPort: 465,
    imapHost: 'imap.titan.email',
    imapPort: 993,
    passwordHelp: 'The password of this mailbox (the one you use for Titan webmail).',
  },
  zoho: {
    smtpHost: 'smtp.zoho.com',
    smtpPort: 465,
    imapHost: 'imap.zoho.com',
    imapPort: 993,
    passwordHelp:
      'Your mailbox password, or an app-specific password if two-factor sign-in is on. Turn on IMAP in Zoho Mail → Settings → Mail accounts. If you sign in at zoho.eu or zoho.in, change the servers to smtp.zoho.eu / imap.zoho.eu (or .in).',
  },
  google: {
    smtpHost: 'smtp.gmail.com',
    smtpPort: 465,
    imapHost: 'imap.gmail.com',
    imapPort: 993,
    passwordHelp:
      'Google needs an app password: Google Account → Security → 2-Step Verification → App passwords. Your normal password won’t work.',
  },
  microsoft: {
    smtpHost: 'smtp.office365.com',
    smtpPort: 587,
    imapHost: 'outlook.office365.com',
    imapPort: 993,
    passwordHelp:
      'Microsoft 365 often has password sign-in for SMTP and IMAP switched off. Your admin must allow “Authenticated SMTP” and IMAP for this mailbox, and you may need an app password.',
  },
  namecheap: {
    smtpHost: 'mail.privateemail.com',
    smtpPort: 465,
    imapHost: 'mail.privateemail.com',
    imapPort: 993,
    passwordHelp: 'The password of this mailbox (the one you use at privateemail.com).',
  },
  // cPanel hosts (WhoGoHost, Truehost, Qservers, Namecheap shared hosting…): mail.<domain> by default.
  cpanel: (domain) => ({
    smtpHost: `mail.${domain}`,
    smtpPort: 465,
    imapHost: `mail.${domain}`,
    imapPort: 993,
    passwordHelp:
      'The password of this mailbox (the one you use for webmail). If it won’t connect, cPanel → Email Accounts → Connect Devices shows the exact servers.',
  }),
  other: {
    passwordHelp: 'The password you use to sign in to this mailbox.',
  },
};

/** Suggested servers for a provider on a domain (some, like cPanel, depend on the domain). */
export function serversFor(key, domain) {
  const s = MAILBOX_SERVERS[key];
  return (typeof s === 'function' ? s(domain) : s) ?? null;
}

/** Mail hosts we recognise from a domain's MX records → mailbox provider key. */
const MX_PROVIDERS = [
  [/(^|\.)privateemail\.com$/, 'namecheap'],
  [/(^|\.)titan\.email$/, 'titan'],
  [/(^|\.)hostinger\.com$/, 'hostinger'],
  [/(^|\.)(zoho\.[a-z.]+|zohocloud\.ca)$/, 'zoho'],
  [/(^|\.)(google\.com|googlemail\.com)$/, 'google'],
  [/(^|\.)(outlook\.com|mx\.microsoft)$/, 'microsoft'],
];

/**
 * Where does this domain's mail live today? Reads its MX records and names the provider (with its
 * servers), or for an unknown host suggests mail.<domain>, the usual cPanel name. Never throws.
 * @returns {Promise<{ provider: string|null, mx: string[], servers: object|null }>}
 */
export async function detectMailbox(d) {
  const { withDomainDns } = await import('../../adapters/dns/index.js');
  const { currentState } = await import('./dns.js');
  const state = await withDomainDns(d, () => currentState(d.domain)).catch(() => ({ mx: [] }));
  const mx = (state.mx ?? [])
    .sort((a, b) => a.priority - b.priority)
    .map((m) => lc(m.host).replace(/\.$/, ''))
    .filter(Boolean);
  if (!mx.length) return { provider: null, mx, servers: null };
  for (const [re, key] of MX_PROVIDERS)
    if (mx.some((h) => re.test(h)))
      return { provider: key, mx, servers: serversFor(key, d.domain) };
  return { provider: 'cpanel', mx, servers: serversFor('cpanel', d.domain) };
}

const lc = (s) => String(s ?? '').toLowerCase();

const PROVIDER_NAMES = {
  google: 'Google Workspace (Gmail)',
  microsoft: 'Microsoft 365',
  zoho: 'Zoho Mail',
  titan: 'Titan',
  hostinger: 'Hostinger Email',
  namecheap: 'Namecheap Private Email',
};

/** Connection rows for addresses (by address id), never with the password. */
export async function connectionsFor(addressIds) {
  if (!addressIds.length) return {};
  const rows = await db('email_mailbox_connections').whereIn('address_id', addressIds);
  return Object.fromEntries(rows.map((c) => [c.address_id, serializeConnection(c)]));
}

export function serializeConnection(c) {
  return {
    email: c.email,
    username: c.username,
    smtpHost: c.smtp_host,
    smtpPort: c.smtp_port,
    imapHost: c.imap_host,
    imapPort: c.imap_port,
    status: c.status,
    lastError: c.last_error,
    lastPolledAt: c.last_polled_at,
  };
}

function configOf(c) {
  return {
    email: c.email,
    username: c.username,
    password: decrypt(c.password_enc),
    smtpHost: c.smtp_host,
    smtpPort: c.smtp_port,
    imapHost: c.imap_host,
    imapPort: c.imap_port,
  };
}

const isGoogle = (cfg) =>
  /(^|\.)(gmail|googlemail|google)\.com$/.test(lc(cfg.smtpHost || cfg.imapHost));
const isMicrosoft = (cfg) =>
  /(^|\.)(office365|outlook)\.com$/.test(lc(cfg.smtpHost || cfg.imapHost));
const hostLabel = (cfg) =>
  isGoogle(cfg) ? 'Google' : isMicrosoft(cfg) ? 'Microsoft 365' : 'The mail server';

/**
 * Google and Microsoft refuse the normal sign-in password from other apps even when it's right
 * (it works on the web, not over IMAP/SMTP), so say what they actually need.
 */
export function loginHint(cfg) {
  if (isGoogle(cfg))
    return 'Google doesn’t accept your normal password here, even when it’s correct. Use an app password instead: sign in at myaccount.google.com → Security → turn on 2-Step Verification → App passwords → create one (name it anything) and paste the 16-letter code here. If “App passwords” is missing, your Google Workspace admin must allow it (Admin console → Security → Authentication → 2-Step Verification), and IMAP must be on in Gmail → Settings → Forwarding and POP/IMAP.';
  if (isMicrosoft(cfg))
    return 'Microsoft 365 often switches off password sign-in for other apps. Your admin must turn on “Authenticated SMTP” and IMAP for this mailbox (Microsoft 365 admin centre → Users → this user → Mail → Manage email apps), and you may need an app password if multi-factor sign-in is on.';
  return null;
}

/** Plain words for a failed login or connection. */
export function explain(err, cfg) {
  const host = err.server === 'imap' ? cfg.imapHost : cfg.smtpHost;
  const what = err.server === 'imap' ? 'receiving (IMAP)' : 'sending (SMTP)';
  switch (err.kind) {
    case 'auth': {
      const hint = loginHint(cfg);
      if (hint) return `${hostLabel(cfg)} rejected the login for ${cfg.username}. ${hint}`;
      return `The mail server rejected the login for ${cfg.username}. Check the password (it’s the mailbox’s own password, the one you use for webmail).`;
    }
    case 'host':
      return `We couldn’t find the mail server ${host}. Check the ${what} server name.`;
    case 'private':
      return `${host} points to a private network address, so we can’t connect to it.`;
    case 'port':
      return `Use port 465 or 587 for sending and 993 for receiving.`;
    case 'cert':
      return `${host} answered, but its security certificate is for a different name. Use the server name your host shows in its email settings (on cPanel: Email Accounts → Connect Devices), often something like server123.yourhost.com.`;
    default:
      return `We couldn’t connect to ${host} for ${what}: ${String(err.message || 'no answer').slice(0, 160)}`;
  }
}

/** Has this domain at least one connected mailbox? (mailbox domains can send only through one) */
export async function hasConnection(domainId) {
  const r = await db('email_mailbox_connections as c')
    .join('email_addresses as a', 'a.id', 'c.address_id')
    .where('a.domain_id', domainId)
    .whereNull('a.deleted_at')
    .first('c.id');
  return Boolean(r);
}

/** The connection that sends for this From address, or null. */
export async function connectionForSender(d, fromAddress) {
  const [local, host] = lc(fromAddress).split('@');
  if (!host || host !== lc(d.domain)) return null;
  const row = await db('email_mailbox_connections as c')
    .join('email_addresses as a', 'a.id', 'c.address_id')
    .where({ 'a.domain_id': d.id, 'a.local_part': local })
    .whereNull('a.deleted_at')
    .first('c.*');
  return row ?? null;
}

/** Send through the mailbox's own SMTP server and keep a copy in its Sent folder. */
export async function sendViaConnection(conn, msg) {
  const connector = mailboxConnector(configOf(conn));
  const r = await connector.send(msg);
  if (r.raw)
    connector
      .appendSent?.(r.raw)
      .catch((err) =>
        logger.warn({ err: err.message, mailbox: conn.email }, 'could not save to Sent'),
      );
  return { id: r.id };
}

/**
 * Connect (or reconnect with a new password) a mailbox on a mailbox-provider domain.
 * @returns {Promise<object>} the email_addresses row
 */
export async function connectMailbox(ctx, d, body) {
  const cfgAll = await getSetting('businessEmail');
  if (cfgAll.imapConnect?.enabled === false)
    throw new AppError(
      'FEATURE_DISABLED',
      'Connecting mailboxes is switched off on this platform.',
      403,
    );
  if (d.option !== 'mailbox')
    throw new AppError(
      'WRONG_OPTION',
      'Only domains that use a mailbox provider connect mailboxes. Add addresses here instead.',
      409,
    );
  const local = lc(body.localPart).trim();
  if (!LOCAL_RE.test(local))
    throw new AppError('VALIDATION_FAILED', 'Check the email address', 422, {
      details: { fields: { localPart: 'Use the part before the @, like info or sales' } },
    });
  const preset = serversFor(d.mailbox_provider, d.domain) ?? {};
  const email = `${local}@${d.domain}`;
  const existing = await ctx.repo
    .table('email_addresses')
    .where({ domain_id: d.id, local_part: local })
    .first();
  const prior = existing
    ? await db('email_mailbox_connections').where({ address_id: existing.id }).first()
    : null;
  const cfg = {
    email,
    username: String(body.username || email).trim(),
    password: body.password || (prior ? decrypt(prior.password_enc) : ''),
    smtpHost: lc(body.smtpHost || prior?.smtp_host || preset.smtpHost).trim(),
    smtpPort: Number(body.smtpPort || prior?.smtp_port || preset.smtpPort || 465),
    imapHost: lc(body.imapHost || prior?.imap_host || preset.imapHost).trim(),
    imapPort: Number(body.imapPort || prior?.imap_port || preset.imapPort || 993),
  };
  if (!cfg.password)
    throw new AppError('VALIDATION_FAILED', 'Enter the mailbox password', 422, {
      details: { fields: { password: 'Enter the mailbox password' } },
    });
  if (!cfg.smtpHost || !cfg.imapHost)
    throw new AppError('VALIDATION_FAILED', 'Enter the mail servers', 422, {
      details: {
        fields: {
          ...(cfg.smtpHost ? {} : { smtpHost: 'Enter the sending (SMTP) server' }),
          ...(cfg.imapHost ? {} : { imapHost: 'Enter the receiving (IMAP) server' }),
        },
      },
    });
  if (!existing || existing.deleted_at) {
    const n = Number(
      (await ctx.repo.table('email_addresses').whereNull('deleted_at').count({ n: '*' }).first()).n,
    );
    await assertWithinLimit(ctx.workspace, 'email_addresses', n);
  }

  let box;
  try {
    box = await mailboxConnector(cfg).verify();
  } catch (err) {
    let message = explain(err, cfg);
    // Wrong provider picked? Say where the domain's mail really is (its MX records).
    if (err.kind === 'auth' || err.kind === 'host') {
      const found = await detectMailbox(d).catch(() => null);
      const there = found?.servers?.imapHost;
      if (found?.provider && there && lc(there) !== cfg.imapHost && found.provider !== 'cpanel')
        message = `${message} Note: ${d.domain}’s email is hosted at ${PROVIDER_NAMES[found.provider] ?? found.provider}, so use its servers (${found.servers.smtpHost} and ${there}) under “Server settings”.${loginHint(found.servers) ? ` ${loginHint(found.servers)}` : ''}`;
    }
    throw new AppError('MAILBOX_LOGIN_FAILED', message, 422, {
      details: {
        fields:
          err.kind === 'auth' ? { password: 'The mail server didn’t accept this password' } : {},
      },
    });
  }

  const hasDefault = await ctx.repo
    .table('email_addresses')
    .where({ domain_id: d.id, is_default: true })
    .whereNull('deleted_at')
    .first('id');
  const addrRow = {
    kind: 'shared',
    display_name: body.displayName ? String(body.displayName).slice(0, 120) : null,
    user_id: null,
    alias_of_id: null,
    forward_to: null,
    deleted_at: null,
  };
  let addressId;
  if (existing) {
    await ctx.repo
      .table('email_addresses')
      .where({ id: existing.id })
      .update({
        ...addrRow,
        display_name: addrRow.display_name ?? existing.display_name,
        ...(body.aiMode ? { ai_mode: body.aiMode } : {}),
        ...(existing.deleted_at ? { is_default: !hasDefault } : {}),
      });
    addressId = existing.id;
  } else {
    [addressId] = await ctx.repo.insert('email_addresses', {
      public_id: newPublicId(),
      domain_id: d.id,
      local_part: local,
      ai_mode: body.aiMode ?? 'off',
      is_default: !hasDefault,
      ...addrRow,
    });
  }
  const conn = {
    address_id: addressId,
    email,
    username: cfg.username,
    password_enc: encrypt(cfg.password),
    smtp_host: cfg.smtpHost,
    smtp_port: cfg.smtpPort,
    imap_host: cfg.imapHost,
    imap_port: cfg.imapPort,
    status: 'active',
    last_error: null,
  };
  const same = await db('email_mailbox_connections')
    .where({ workspace_id: ctx.workspace.id, email })
    .first();
  if (same) {
    // Reconnecting keeps the read position, unless the mailbox itself was rebuilt.
    await db('email_mailbox_connections')
      .where({ id: same.id })
      .update({
        ...conn,
        ...(same.uid_validity && Number(same.uid_validity) === box.uidValidity
          ? {}
          : { uid_validity: box.uidValidity, last_uid: Math.max(0, box.uidNext - 1) }),
      });
  } else {
    await ctx.repo.insert('email_mailbox_connections', {
      public_id: newPublicId(),
      ...conn,
      uid_validity: box.uidValidity,
      last_uid: Math.max(0, box.uidNext - 1),
    });
  }
  // Mail kept at the business's own host: logging in to a mailbox proves the domain is theirs, and
  // there are no DNS records to wait for, so the domain is ready now (D-149).
  const { keepsDns } = await import('./mailboxes.js');
  const keep = keepsDns(d);
  await ctx.repo
    .table('email_domains')
    .where({ id: d.id })
    .update({
      setup_step: Math.max(d.setup_step, 5),
      ...(keep
        ? {
            ownership_verified_at: d.ownership_verified_at ?? new Date(),
            dns_ok_at: d.dns_ok_at ?? new Date(),
            ...(d.status === 'paused' ? {} : { status: 'active' }),
          }
        : {}),
    });
  // Shared mail from this mailbox also shows in the unified inbox, next to WhatsApp and chat.
  const { ensureChannel } = await import('./domains.js');
  await ensureChannel(d);
  return ctx.repo.table('email_addresses').where({ id: addressId }).first();
}

/** How long a connection problem must last before the mailbox shows as broken and the owner is told. */
export const MAILBOX_GRACE_MS = 30 * 60 * 1000;

/** Fetch new mail for one connection and file it like any received email. */
export async function pollConnection(conn) {
  const { receiveEmail } = await import('./receive.js');
  const { logInbound } = await import('./webhooks.js');
  const cfg = configOf(conn);
  let got;
  try {
    got = await mailboxConnector(cfg).fetchNew({
      uidValidity: conn.uid_validity,
      lastUid: Number(conn.last_uid),
      max: 25,
    });
  } catch (err) {
    const message = explain(err, cfg);
    // Network blips (reset, timeout, refused) only count once they've lasted a while (D-153); a wrong
    // password, a bad certificate or an unknown server is reported straight away.
    const now = new Date();
    const since = conn.failing_since ? new Date(conn.failing_since) : now;
    const blip = !err.kind || err.kind === 'unreachable';
    if (blip && now - since < MAILBOX_GRACE_MS) {
      await db('email_mailbox_connections')
        .where({ id: conn.id })
        .update({ failing_since: since, last_polled_at: now });
      logger.info({ mailbox: conn.email, err: message }, 'mailbox check failed, will retry');
      return { error: message, temporary: true };
    }
    await db('email_mailbox_connections')
      .where({ id: conn.id })
      .update({ status: 'error', last_error: message, last_polled_at: now, failing_since: since });
    if (conn.status !== 'error') {
      await logInbound('imap', 'error', { recipient: conn.email, detail: message });
      const a = await db('email_addresses').where({ id: conn.address_id }).first('domain_id');
      const dom = a
        ? await db('email_domains').where({ id: a.domain_id }).first('public_id')
        : null;
      await notifyWorkspace(conn.workspace_id, ['owner', 'admin'], {
        type: 'email_ready',
        title: `We can’t read ${conn.email}`,
        body: message,
        link: await emailLink(conn.workspace_id, dom ? `domains/${dom.public_id}` : 'domains'),
      }).catch(() => null);
    }
    return { error: message };
  }
  let lastUid = Number(got.lastUid);
  let received = 0;
  for (const m of got.messages) {
    try {
      const email = await parseMime(m.raw, { provider: 'imap', envelopeTo: [conn.email] });
      const out = await receiveEmail(email);
      await logInbound(
        'imap',
        out.dropped
          ? `dropped_${out.dropped}`
          : out.duplicate
            ? 'duplicate'
            : (out.status ?? 'received'),
        { recipient: conn.email, sender: email.from?.address },
      );
      received++;
    } catch (err) {
      logger.warn({ err: err.message, mailbox: conn.email, uid: m.uid }, 'mailbox message failed');
      await logInbound('imap', 'error', { recipient: conn.email, detail: err.message });
    }
    lastUid = Math.max(lastUid, m.uid);
  }
  await db('email_mailbox_connections')
    .where({ id: conn.id })
    .update({
      last_uid: lastUid,
      uid_validity: got.uidValidity ?? conn.uid_validity,
      status: 'active',
      last_error: null,
      failing_since: null,
      last_polled_at: new Date(),
    });
  return { received };
}

const lastAsked = new Map();
/** Tests: forget the 20 s throttle. */
export const resetMailboxChecks = () => lastAsked.clear();

/**
 * Check a workspace's connected mailboxes now (at most every 20 s), e.g. while someone has the
 * inbox open. Shared hosting can put the process to sleep between requests, so the timer alone
 * may lag; a page view wakes it and gets new mail in within seconds.
 */
export async function checkMailboxesSoon(workspaceId) {
  const now = Date.now();
  if (now - (lastAsked.get(workspaceId) ?? 0) < 20_000) return false;
  lastAsked.set(workspaceId, now);
  if (lastAsked.size > 5000) lastAsked.clear();
  const has = await db('email_mailbox_connections')
    .where({ workspace_id: workspaceId })
    .whereNot('status', 'paused')
    .first('id');
  if (!has) return false;
  await enqueue('email.mailboxes.poll', { workspaceId }, { workspaceId, maxAttempts: 1 });
  return true;
}

/** Every minute: poll the connections that are due (pollMinutes), within a time budget. */
registerJob('email.mailboxes.poll', async (payload = {}) => {
  const cfg = await getSetting('businessEmail');
  if (cfg.imapConnect?.enabled === false) return;
  const every = Math.max(1, Number(cfg.imapConnect?.pollMinutes ?? 1));
  // On demand (someone has the inbox open): one workspace, anything not checked in the last 15 s.
  const due = payload.workspaceId
    ? new Date(Date.now() - 15_000)
    : new Date(Date.now() - every * 60_000 + 5_000);
  const rows = await db('email_mailbox_connections as c')
    .modify((q) => payload.workspaceId && q.where('c.workspace_id', payload.workspaceId))
    .join('email_addresses as a', 'a.id', 'c.address_id')
    .join('workspaces as w', 'w.id', 'c.workspace_id')
    .whereNull('a.deleted_at')
    .whereNull('w.deleted_at')
    .whereNot('c.status', 'paused')
    .where((q) => q.whereNull('c.last_polled_at').orWhere('c.last_polled_at', '<', due))
    .orderBy('c.last_polled_at')
    .limit(50)
    .select('c.*');
  const stop = Date.now() + 50_000;
  for (const conn of rows) {
    if (Date.now() > stop) break;
    await pollConnection(conn).catch((err) =>
      logger.warn({ err: err.message, mailbox: conn.email }, 'mailbox poll failed'),
    );
  }
});
