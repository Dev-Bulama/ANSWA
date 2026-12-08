/**
 * "Send to my web person" (D-101): /dns/:token shows a domain's email DNS records, the steps for the
 * company that manages its DNS and a live status, to someone without an account. Read-only: it reveals
 * only what anyone could publish in DNS anyway, and the owner can turn the link off.
 */
import express from 'express';
import { db } from '../../db/knex.js';
import { rateLimit } from '../../middleware/rateLimit.js';
import { brand } from '../commerce/public.js';
import { domainByShareToken, json, rebuildRecords, checkDomain } from './domains.js';
import { fqdn } from './dns.js';
import { zoneHost } from './dnshost.js';
import { REGISTRAR_GUIDES, DNS_TIPS } from './mailboxes.js';

const form = express.urlencoded({ extended: false, limit: '1kb' });

const PURPOSE = {
  ownership: 'Ownership',
  dkim: 'DKIM (signature)',
  return_path: 'Bounce address',
  provider: 'Provider verification',
  mx: 'Receiving (MX)',
  spf: 'SPF (allowed senders)',
  dmarc: 'DMARC (policy)',
};
const STATUS = {
  ok: ['Found', 'ok'],
  propagating: ['Almost there', 'warn'],
  wrong: ['Needs a fix', 'bad'],
  missing: ['Not added yet', 'none'],
};

async function render(req, res, d) {
  const ws = await db('workspaces').where({ id: d.workspace_id }).whereNull('deleted_at').first();
  if (!ws) return false;
  const records = await db('email_dns_records').where({ domain_id: d.id }).orderBy('sort');
  const host = json(d.dns_host);
  const guide = host?.key ? REGISTRAR_GUIDES[host.key] : null;
  const ok = records.filter((r) => r.status === 'ok').length;
  res.set('cache-control', 'no-store');
  res.render('pages/dns-share', {
    ...(await brand(ws)),
    title: `DNS records for ${d.domain} · ${ws.name}`,
    noindex: true,
    business: ws.name,
    domain: d.domain,
    token: d.share_token,
    host,
    guide,
    tips: DNS_TIPS,
    done: Boolean(d.dns_ok_at),
    ok,
    checked: req.query.checked === '1',
    lastChecked: d.last_checked_at
      ? new Date(d.last_checked_at).toUTCString().replace(/:\d\d GMT$/, ' UTC')
      : null,
    records: records.map((r) => ({
      type: r.type,
      purpose: PURPOSE[r.purpose] ?? r.purpose,
      host: zoneHost(r.host, d.domain, host?.zone),
      fqdn: fqdn(r.host, d.domain),
      value: r.value,
      priority: r.priority,
      note: r.note,
      hint: r.hint,
      found: json(r.found) ?? [],
      status: r.status,
      label: STATUS[r.status]?.[0] ?? r.status,
      tone: STATUS[r.status]?.[1] ?? '',
    })),
  });
  return true;
}

export function registerDnsSharePages(router) {
  router.get('/dns/:token', async (req, res, next) => {
    const d = await domainByShareToken(req.params.token);
    if (!d || !(await render(req, res, d))) return next();
  });
  // "Check again" from the shared page: re-reads DNS now (rate limited per link).
  router.post(
    '/dns/:token/check',
    form,
    rateLimit({ name: 'dns-share-check', limit: 6, windowSec: 60, key: (req) => req.params.token }),
    async (req, res, next) => {
      const d = await domainByShareToken(req.params.token);
      if (!d) return next();
      await rebuildRecords(d);
      await checkDomain(d);
      res.redirect(303, `/dns/${d.share_token}?checked=1`);
    },
  );
}
