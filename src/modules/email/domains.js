/**
 * Business email domains and the setup wizard (Phase 9B, D-092).
 *
 *   1 domain   → add the domain; ownership reuses the Website Toolkit verification (D-089)
 *   2 option   → A Business Inbox, B forwarding (Cloudflare Email Routing or built-in), C full mailbox
 *   3 DNS      → records from the providers + SPF merge + DMARC; Cloudflare one-click, Domain Connect
 *                (flag) or the manual table; checked live every few minutes
 *   4 addresses→ mailboxes and aliases (option A/B)
 *   5 test     → send a test both ways; ✅ when SPF, DKIM, DMARC and delivery pass
 */
import crypto from 'node:crypto';
import { db } from '../../db/knex.js';
import { emailLink } from './links.js';
import { env } from '../../config/env.js';
import { AppError, notFound } from '../../lib/errors.js';
import { newPublicId } from '../../lib/ids.js';
import { encrypt, decrypt } from '../../lib/crypto.js';
import { logger } from '../../lib/logger.js';
import { assertWithinLimit } from '../../lib/planLimits.js';
import { getSetting, getSecret } from '../platform/settings.service.js';
import { notifyWorkspace } from '../notifications/service.js';
import { mailDriver, currentProviders, providersReady } from '../../adapters/mail/index.js';
import { cloudflare } from '../../adapters/dns/cloudflare.js';
import { discover, applyUrl } from '../../adapters/dns/domainconnect.js';
import { withDomainDns } from '../../adapters/dns/index.js';
import { normalizeSite, mailDomain } from '../toolkit/sites.js';
import { MAILBOX_PROVIDERS, keepsDns } from './mailboxes.js';
import { serversFor } from './connected.js';
import { detectDnsHost, zoneHost } from './dnshost.js';
import {
  currentState,
  desiredRecords,
  saveRecords,
  runDnsCheck,
  fqdn,
  mergeSpf,
  spfIncludes,
} from './dns.js';

export const json = (v) => (typeof v === 'string' ? JSON.parse(v) : (v ?? null));
const minutes = (n) => new Date(Date.now() + n * 60_000);

export async function domainBy(repo, publicId) {
  const d = await repo.table('email_domains').where({ public_id: publicId }).first();
  if (!d) throw notFound('Email domain');
  return d;
}

/** Inbound webhook URL for this domain's provider (shown in admin docs; used for routes/hooks). */
export function inboundUrl(d, provider = d.inbound_provider) {
  if (provider === 'cloudflare') return `${env.APP_URL}/webhooks/email/cloudflare/${d.public_id}`;
  return `${env.APP_URL}/webhooks/email/${provider}`;
}

// ---------------------------------------------------------------- step 1: the domain

export async function startDomain(ctx, input) {
  const { domain: host } = normalizeSite(input);
  const domain = mailDomain(host);
  const n = Number((await ctx.repo.table('email_domains').count({ n: '*' }).first()).n);
  await assertWithinLimit(ctx.workspace, 'email_domains', n);
  const taken = await db('email_domains').where({ domain }).first('workspace_id');
  if (taken)
    throw new AppError(
      'DOMAIN_TAKEN',
      Number(taken.workspace_id) === Number(ctx.workspace.id)
        ? `${domain} is already set up here.`
        : `${domain} is already connected to another account. If it’s yours, contact support.`,
      409,
    );
  // Ownership: reuse (or start) the Website Toolkit verification for this domain.
  let site = await ctx.repo
    .table('toolkit_sites')
    .whereIn('domain', [domain, `www.${domain}`])
    .orderByRaw('verified_at IS NULL')
    .first();
  if (!site) {
    const id = newPublicId();
    await ctx.repo.insert('toolkit_sites', {
      public_id: id,
      domain,
      home_url: `https://${domain}/`,
      verify_token: `sv-${crypto.randomBytes(12).toString('hex')}`,
    });
    site = await ctx.repo.table('toolkit_sites').where({ public_id: id }).first();
  }
  const public_id = newPublicId();
  await ctx.repo.insert('email_domains', {
    public_id,
    domain,
    site_id: site.id,
    ownership_verified_at: site.verified_at ?? null,
    setup_step: 2,
    inbound_secret: crypto.randomBytes(24).toString('hex'),
    dns_host: JSON.stringify(await detectDnsHost(domain).catch(() => null)),
  });
  return ctx.repo.table('email_domains').where({ public_id }).first();
}

// ---------------------------------------------------------------- step 2: the option

/** The "Email" channel that mirrors shared threads into the unified inbox. */
export async function ensureChannel(d) {
  if (d.channel_id) return d.channel_id;
  const existing = await db('channels')
    .where({ workspace_id: d.workspace_id, type: 'email', external_id: d.domain })
    .first('id');
  let id = existing?.id;
  if (id) await db('channels').where({ id }).update({ status: 'active' });
  else
    [id] = await db('channels').insert({
      public_id: newPublicId(),
      workspace_id: d.workspace_id,
      type: 'email',
      provider: 'business_email',
      name: d.domain,
      external_id: d.domain,
      address: d.domain,
      status: 'active',
    });
  await db('email_domains').where({ id: d.id }).update({ channel_id: id });
  return id;
}

/** Rebuild the DNS table from what the providers asked for and what's published now. */
export async function rebuildRecords(d) {
  const site = d.site_id ? await db('toolkit_sites').where({ id: d.site_id }).first() : null;
  const state = await withDomainDns(d, () => currentState(d.domain)).catch(() => ({
    spf: null,
    mx: [],
  }));
  const parts = json(d.provider_records) ?? {};
  const records = await desiredRecords(d, {
    ownershipToken: d.ownership_verified_at ? null : (site?.verify_token ?? null),
    sending: parts.sending ?? null,
    inbound: parts.inbound ?? null,
    existingSpf: state.spf,
  });
  await saveRecords(d, records);
  return state;
}

export async function chooseOption(
  ctx,
  d,
  { option, mailboxProvider, forwardMode, mailboxValues },
) {
  if (option === 'mailbox' && !MAILBOX_PROVIDERS[mailboxProvider])
    throw new AppError('VALIDATION_FAILED', 'Choose your mailbox provider', 422, {
      details: { fields: { mailboxProvider: 'Choose your mailbox provider' } },
    });
  const patch = {
    option,
    mailbox_provider: option === 'mailbox' ? mailboxProvider : null,
    mailbox_values: option === 'mailbox' ? JSON.stringify(mailboxValues ?? {}) : null,
    forward_mode: option === 'forward' ? (forwardMode ?? 'builtin') : null,
    setup_step: Math.max(d.setup_step, 3),
    status: d.status === 'active' ? 'active' : 'verifying',
    next_check_at: new Date(),
  };
  // A different option means a different set of records: start the checks afresh, so the
  // switch doesn't read as "a record broke" (and the done step waits for the new records).
  if (d.option && d.option !== option) {
    Object.assign(patch, {
      status: d.status === 'paused' ? 'paused' : 'verifying',
      dns_ok_at: null,
    });
  }
  if (option !== 'mailbox') {
    const plan = await (await import('../billing/limits.js')).effectiveLimits(ctx.workspace);
    if (!plan.limits.email_addresses)
      throw new AppError(
        'PLAN_LIMIT',
        `The Business Inbox and forwarding aren’t included in your ${plan.name} plan. Upgrade, or connect a full mailbox provider instead.`,
        402,
        { cta: ['upgrade'], details: { limit: 'email_addresses', max: 0, current: 0 } },
      );
    // Cloudflare Email Routing forwards by itself: without a platform email service the domain is
    // forward-only (no sending from the dashboard), instead of being refused (D-126).
    const cloudflareOnly = option === 'forward' && forwardMode === 'cloudflare';
    const ready = d.simulated || (await providersReady());
    if (!ready && !cloudflareOnly)
      throw new AppError(
        'EMAIL_PROVIDER_NOT_CONFIGURED',
        d.option === 'mailbox'
          ? 'The Business inbox needs an email service, and none is connected on this platform yet. Keep using your mailbox provider: connect your mailbox on this domain to read and answer its email here.'
          : option === 'forward'
            ? 'Forwarding through us needs an email service, and none is connected on this platform yet. If your domain’s DNS is on Cloudflare, choose “Cloudflare Email Routing” (free, no email service needed). Or choose “Use my mailbox provider” and connect your mailbox to read and answer email here.'
            : 'The Business inbox needs an email service, and none is connected on this platform yet. You can still read and answer your email here: choose “Use my mailbox provider”, then connect your mailbox (Hostinger, Zoho, Google, Microsoft…) with its password.',
        503,
        { cta: ['use_mailbox'] },
      );
    const providers = await currentProviders();
    const parts = json(d.provider_records) ?? {};
    if (!ready) {
      delete parts.sending;
      patch.sending_provider = null;
      patch.sending_provider_id = null;
      patch.sending_verified_at = null;
    }
    // Register with the sending provider once (DKIM keys are created by the provider).
    else if (!parts.sending || d.sending_provider !== providers.sending) {
      const sender = await mailDriver(providers.sending);
      const reg = await sender.createDomain(d.domain);
      parts.sending = { records: reg.records, spfInclude: reg.spfInclude ?? null };
      patch.sending_provider = providers.sending;
      patch.sending_provider_id = reg.id;
      patch.sending_verified_at = null;
    }
    const inboundName =
      option === 'forward' && forwardMode === 'cloudflare' ? 'cloudflare' : providers.inbound;
    if (inboundName !== 'cloudflare' && (!parts.inbound || d.inbound_provider !== inboundName)) {
      const inbound = await mailDriver(inboundName);
      if (!inbound.inbound)
        throw new AppError(
          'EMAIL_PROVIDER_NOT_CONFIGURED',
          'Receiving email isn’t available on this platform yet.',
          503,
        );
      const r = await inbound.setupInbound({ domain: d.domain, url: inboundUrl(d, inboundName) });
      parts.inbound = { records: r.records };
      patch.inbound_route_id = r.routeId ?? null;
    }
    patch.inbound_provider = inboundName;
    patch.provider_records = JSON.stringify(parts);
  }
  await ctx.repo.table('email_domains').where({ id: d.id }).update(patch);
  const fresh = await ctx.repo.table('email_domains').where({ id: d.id }).first();
  if (option === 'inbox' || option === 'forward') await ensureChannel(fresh);
  await rebuildRecords(fresh);
  await checkDomain(fresh);
  return ctx.repo.table('email_domains').where({ id: d.id }).first();
}

export async function updateMailboxValues(ctx, d, values) {
  await ctx.repo
    .table('email_domains')
    .where({ id: d.id })
    .update({ mailbox_values: JSON.stringify({ ...json(d.mailbox_values), ...values }) });
  const fresh = await ctx.repo.table('email_domains').where({ id: d.id }).first();
  await rebuildRecords(fresh);
  await checkDomain(fresh);
}

// ---------------------------------------------------------------- step 3: DNS + checker

/** MX records that already point somewhere else (the wizard warns before replacing them). */
export async function mxConflict(d) {
  const recs = await db('email_dns_records').where({ domain_id: d.id, type: 'MX' });
  if (!recs.length) return [];
  const want = new Set(recs.map((r) => r.value.toLowerCase()));
  const state = await withDomainDns(d, () => currentState(d.domain)).catch(() => ({ mx: [] }));
  return state.mx.filter((m) => !want.has(m.host));
}

/** Run the live checker for one domain and move it forward when everything passes. */
// One DNS check per domain at a time: "Check now", the page's 20-second poll, the shared page and the
// scheduled job all join the check that is already running.
const inFlight = new Map();

/** Check the domain's DNS now (or join the check already running). */
export function checkDomain(d) {
  const running = inFlight.get(d.id);
  if (running) return running;
  const p = runCheck(d).finally(() => inFlight.delete(d.id));
  inFlight.set(d.id, p);
  return p;
}

async function runCheck(d) {
  const { allOk, records } = await runDnsCheck(d);
  const patch = { last_checked_at: new Date() };
  // Where the DNS lives (nameservers can move, so re-read it on every check).
  const host = await withDomainDns(d, () => detectDnsHost(d.domain)).catch(() => null);
  if (host) patch.dns_host = JSON.stringify(host);
  const ownership = records.find((r) => r.purpose === 'ownership');
  // Ownership is proven once the domain's own nameserver serves our record: public resolvers can keep
  // the old TXT list cached for hours (TTL), and making the owner wait for that proves nothing more.
  const proven =
    ownership?.status === 'ok' || (ownership?.status === 'propagating' && ownership.authoritative);
  if (!d.ownership_verified_at && proven) {
    patch.ownership_verified_at = new Date();
    if (d.site_id)
      await db('toolkit_sites')
        .where({ id: d.site_id })
        .whereNull('verified_at')
        .update({ verified_at: new Date(), verify_method: 'dns', verify_error: null });
  }
  // Ask the sending provider to verify once its own records (DKIM etc.) are visible.
  const providerRecs = records.filter((r) =>
    ['dkim', 'return_path', 'provider'].includes(r.purpose),
  );
  if (
    d.option !== 'mailbox' &&
    d.sending_provider &&
    !d.sending_verified_at &&
    providerRecs.every((r) => r.status === 'ok' || r.status === 'propagating')
  ) {
    try {
      const st = await (
        await mailDriver(d.sending_provider)
      ).domainStatus(d.sending_provider_id, d.domain);
      if (st.verified) {
        patch.sending_verified_at = new Date();
        patch.warmup_started_at = d.warmup_started_at ?? new Date();
      }
    } catch (err) {
      logger.warn({ err: err.message, domain: d.public_id }, 'email provider verification failed');
    }
  }
  const owned = Boolean(d.ownership_verified_at || patch.ownership_verified_at);
  const sending =
    d.option === 'mailbox' ||
    (d.option === 'forward' && d.forward_mode === 'cloudflare' && !d.sending_provider) ||
    Boolean(d.sending_verified_at || patch.sending_verified_at);
  // Mail kept at the business's own host has no records to check: a connected mailbox proves it (D-149).
  const ready = keepsDns(d) ? owned : allOk && owned && sending;
  if (ready && !d.dns_ok_at) {
    patch.dns_ok_at = new Date();
    if (d.status !== 'paused') patch.status = 'active';
    patch.setup_step = Math.max(d.setup_step, 4);
    await notifyWorkspace(d.workspace_id, ['owner', 'admin'], {
      type: 'email_ready',
      title: `${d.domain} is ready for email`,
      body: 'All DNS records pass: SPF, DKIM and DMARC are set up.',
      link: await emailLink(d.workspace_id, `domains/${d.public_id}`),
    });
  } else if (!ready && d.dns_ok_at && d.status === 'active') {
    // A record broke after setup (someone edited DNS): tell the owner once.
    patch.dns_ok_at = null;
    await notifyWorkspace(d.workspace_id, ['owner', 'admin'], {
      type: 'email_ready',
      title: `Check the DNS records for ${d.domain}`,
      body: 'One of your email records changed or disappeared. Email may stop working until it’s fixed.',
      link: await emailLink(d.workspace_id, `domains/${d.public_id}`),
    });
  }
  const cfg = await getSetting('businessEmail');
  patch.next_check_at = minutes(ready ? 24 * 60 : cfg.checkIntervalMinutes);
  await db('email_domains').where({ id: d.id }).update(patch);
  return { ...d, ...patch, records };
}

// ---------------------------------------------------------------- "send to my web person"

export const shareUrl = (d) => (d.share_token ? `${env.APP_URL}/dns/${d.share_token}` : null);

/** Create (or reuse) the read-only records link for whoever manages the domain's DNS. */
export async function shareDomain(d) {
  if (d.share_token) return shareUrl(d);
  const share_token = crypto.randomBytes(18).toString('base64url');
  await db('email_domains').where({ id: d.id }).update({ share_token });
  return shareUrl({ share_token });
}

export async function unshareDomain(d) {
  await db('email_domains').where({ id: d.id }).update({ share_token: null });
}

export function domainByShareToken(token) {
  if (!/^[\w-]{20,40}$/.test(String(token))) return null;
  return db('email_domains').where({ share_token: token }).first();
}

/** Use the customer's Cloudflare token to add every record that isn't there yet. */
export async function connectCloudflare(ctx, d, token) {
  const cfg = await getSetting('businessEmail');
  const cf = cloudflare({ token, baseUrl: cfg.providers.cloudflare.baseUrl });
  await cf.verifyToken();
  const zone = await cf.zone(d.domain);
  if (!zone)
    throw new AppError(
      'CLOUDFLARE_ZONE_NOT_FOUND',
      `That token can’t see ${d.domain}. Make sure the domain is in this Cloudflare account and the token includes Zone → DNS → Edit for it.`,
      422,
    );
  await ctx.repo
    .table('email_domains')
    .where({ id: d.id })
    .update({
      dns_mode: 'cloudflare',
      cloudflare_token_enc: encrypt(token),
      cloudflare_zone_id: zone.id,
      cloudflare_account_id: zone.account?.id ?? null,
    });
  return addCloudflareRecords(await ctx.repo.table('email_domains').where({ id: d.id }).first());
}

function cfClient(d, cfg) {
  return cloudflare({
    token: decrypt(d.cloudflare_token_enc),
    baseUrl: cfg.providers.cloudflare.baseUrl,
  });
}

export async function addCloudflareRecords(d) {
  const cfg = await getSetting('businessEmail');
  const cf = cfClient(d, cfg);
  const zoneId = d.cloudflare_zone_id;
  const recs = await db('email_dns_records').where({ domain_id: d.id }).orderBy('sort');
  const result = { added: [], updated: [], skipped: [] };
  if (d.option === 'forward' && d.forward_mode === 'cloudflare')
    await cf.enableRouting(zoneId).catch(() => null);
  for (const r of recs) {
    if (r.status === 'ok') continue;
    const name = fqdn(r.host, d.domain);
    if (r.type === 'MX' && d.forward_mode === 'cloudflare') continue; // routing adds its own MX
    const existing = await cf.listRecords(zoneId, { type: r.type, name });
    if (r.type === 'MX') {
      const foreign = existing.filter((x) => x.content.toLowerCase() !== r.value.toLowerCase());
      if (foreign.length && !d.mx_confirmed) {
        result.skipped.push({ host: r.host, type: r.type, reason: 'mx_guard' });
        continue;
      }
    }
    if (r.purpose === 'spf') {
      const spf = existing.find((x) => /^"?v=spf1/i.test(x.content));
      if (spf) {
        const merged = mergeSpf(spf.content.replace(/^"|"$/g, ''), spfIncludes(r.value));
        await cf.updateRecord(zoneId, spf.id, { content: merged });
        result.updated.push({ host: r.host, type: r.type });
        await db('email_dns_records').where({ id: r.id }).update({ auto_added: true });
        continue;
      }
    }
    if (r.purpose === 'dmarc' && existing.some((x) => /v=DMARC1/i.test(x.content))) continue;
    if (r.type === 'CNAME' && existing.length) {
      result.skipped.push({ host: r.host, type: r.type, reason: 'exists' });
      continue;
    }
    if (existing.some((x) => x.content.replace(/^"|"$/g, '') === r.value)) continue;
    await cf.createRecord(zoneId, { type: r.type, name, content: r.value, priority: r.priority });
    await db('email_dns_records').where({ id: r.id }).update({ auto_added: true });
    result.added.push({ host: r.host, type: r.type });
  }
  await db('email_domains').where({ id: d.id }).update({ next_check_at: new Date() });
  return result;
}

/** Option B with Cloudflare: one forward rule per address (destination must be verified by email). */
export async function syncCloudflareForwards(d) {
  if (!(d.option === 'forward' && d.forward_mode === 'cloudflare' && d.cloudflare_token_enc))
    return null;
  const cfg = await getSetting('businessEmail');
  const cf = cfClient(d, cfg);
  const addrs = await db('email_addresses')
    .where({ domain_id: d.id })
    .whereNull('deleted_at')
    .whereNotNull('forward_to');
  const dests =
    (d.cloudflare_account_id ? await cf.listDestinations(d.cloudflare_account_id) : []) ?? [];
  const rules = (await cf.listRules(d.cloudflare_zone_id)) ?? [];
  const out = [];
  for (const a of addrs) {
    const from = `${a.local_part}@${d.domain}`;
    let dest = dests.find((x) => x.email?.toLowerCase() === a.forward_to.toLowerCase());
    if (!dest && d.cloudflare_account_id)
      dest = await cf.addDestination(d.cloudflare_account_id, a.forward_to);
    if (!rules.some((r) => r.matchers?.some((m) => m.value === from)))
      await cf.addForwardRule(d.cloudflare_zone_id, from, a.forward_to);
    out.push({ address: from, to: a.forward_to, verified: Boolean(dest?.verified) });
  }
  return out;
}

/** Domain Connect: a provider-hosted "apply these records" link (flagged, D-094). */
export async function domainConnectLink(d, returnUrl) {
  const cfg = (await getSetting('businessEmail')).domainConnect;
  if (!cfg.enabled || !cfg.providerId || !cfg.serviceId) return null;
  const settings = await withDomainDns(d, () => discover(d.domain));
  if (!settings?.urlSyncUX) return null;
  const recs = await db('email_dns_records').where({ domain_id: d.id });
  const dkim = recs.find((r) => r.purpose === 'dkim');
  const privateKey = await getSecret('businessEmail.domainConnect.privateKey');
  return {
    providerName: settings.providerName,
    url: applyUrl(settings, {
      providerId: cfg.providerId,
      serviceId: cfg.serviceId,
      domain: d.domain,
      vars: { dkimhost: dkim?.host ?? '', dkimvalue: dkim?.value ?? '' },
      redirectUri: returnUrl,
      state: d.public_id,
      privateKey,
      keyHost: cfg.keyHost,
    }),
  };
}

// ---------------------------------------------------------------- serialisation

export async function serializeDomain(d, { full = false } = {}) {
  const out = {
    id: d.public_id,
    domain: d.domain,
    // The column defaults to 'inbox'; until step 2 is saved nothing has been chosen yet.
    option: d.setup_step >= 3 ? d.option : null,
    mailboxProvider: d.mailbox_provider,
    mailboxValues: json(d.mailbox_values) ?? {},
    keepDns: keepsDns(d),
    // The mail servers to suggest when connecting a mailbox (some depend on the domain).
    mailboxServers: d.mailbox_provider ? serversFor(d.mailbox_provider, d.domain) : null,
    forwardMode: d.forward_mode,
    status: d.status,
    step: d.setup_step,
    ownershipVerified: Boolean(d.ownership_verified_at),
    sendingVerified: Boolean(d.sending_verified_at),
    dnsOk: Boolean(d.dns_ok_at),
    dnsMode: d.dns_mode,
    dnsHost: json(d.dns_host),
    shareUrl: shareUrl(d),
    catchAll: Boolean(d.catch_all),
    mxConfirmed: Boolean(d.mx_confirmed),
    dmarcPolicy: d.dmarc_policy,
    lastCheckedAt: d.last_checked_at,
    paused: Boolean(d.sending_paused_at),
    pauseReason: d.pause_reason,
    reviewStatus: d.review_status,
    testSentAt: d.test_sent_at,
    testReceivedAt: d.test_received_at,
    simulated: Boolean(d.simulated),
    // Records made with the stand-in provider on a real domain: never to be published.
    placeholder:
      !d.simulated &&
      env.DEMO_MODE !== 'on' &&
      d.option !== 'mailbox' &&
      d.setup_step >= 3 &&
      (d.sending_provider === 'mock' || d.inbound_provider === 'mock'),
    createdAt: d.created_at,
  };
  if (!full) return out;
  const records = await db('email_dns_records').where({ domain_id: d.id }).orderBy('sort');
  out.records = records.map((r) => ({
    purpose: r.purpose,
    type: r.type,
    host: zoneHost(r.host, d.domain, json(d.dns_host)?.zone),
    fqdn: fqdn(r.host, d.domain),
    value: r.value,
    priority: r.priority,
    status: r.status,
    found: json(r.found) ?? [],
    hint: r.hint ?? null,
    note: r.note,
    autoAdded: Boolean(r.auto_added),
    checkedAt: r.checked_at,
  }));
  out.mxConflict =
    d.option === 'mailbox' || d.forward_mode === 'cloudflare' || d.mx_confirmed
      ? []
      : await mxConflict(d);
  out.cloudflare = Boolean(d.cloudflare_token_enc);
  out.inboundWorkerUrl = d.inbound_provider === 'cloudflare' ? inboundUrl(d) : null;
  return out;
}
