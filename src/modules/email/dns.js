/**
 * Email DNS: which records a domain needs, a live checker, SPF merging and the MX guard (Phase 9B).
 *
 * Record statuses (D-093):
 *   ok           every public resolver we ask returns the expected value
 *   propagating  some resolvers already return it, others don't yet
 *   wrong        a record exists at that name but with a different value (or two SPF records)
 *   missing      nothing there yet
 *
 * SPF safety: there's only ever one SPF record at the root. We read the existing one and merge the
 * includes we need into it, keep its policy (~all/-all), and warn when the 10-DNS-lookup limit
 * (RFC 7208 §4.6.4, counted through nested includes) would be exceeded.
 * MX guard: if the domain already receives mail elsewhere, MX records are never auto-added and the
 * wizard asks for an explicit confirmation first.
 */
import { db } from '../../db/knex.js';
import { env } from '../../config/env.js';
import { dnsLookup, withDomainDns } from '../../adapters/dns/index.js';
import { getSetting } from '../platform/settings.service.js';
import { MAILBOX_PROVIDERS } from './mailboxes.js';

export const fqdn = (host, domain) => (host === '@' || !host ? domain : `${host}.${domain}`);
const norm = (s) =>
  String(s ?? '')
    .replace(/["\s]/g, '')
    .toLowerCase();
const cleanHost = (h) =>
  String(h ?? '')
    .toLowerCase()
    .replace(/\.$/, '');

export const CLOUDFLARE_MX = [
  'route1.mx.cloudflare.net',
  'route2.mx.cloudflare.net',
  'route3.mx.cloudflare.net',
];

export async function dmarcAddress() {
  const cfg = await getSetting('businessEmail');
  if (cfg.dmarcReportAddress) return cfg.dmarcReportAddress;
  return `dmarc-reports@${new URL(env.APP_URL).hostname.replace(/^www\./, '')}`;
}

// ---------------------------------------------------------------- SPF

export const spfIncludes = (record) =>
  String(record ?? '')
    .split(/\s+/)
    .filter((t) => /^[+~?-]?include:/i.test(t))
    .map((t) => t.replace(/^[+~?-]?include:/i, '').toLowerCase());

const firstAnswers = async (type, name) => {
  const r = await dnsLookup(type, name);
  return r.find((x) => x.answers.length)?.answers ?? [];
};

/** DNS lookups an SPF record costs, following includes/redirects (max depth 6). */
export async function countSpfLookups(record, depth = 0, seen = new Set()) {
  if (depth > 6) return 0;
  let n = 0;
  for (const raw of String(record).split(/\s+/)) {
    const t = raw.replace(/^[+~?-]/, '').toLowerCase();
    if (/^(a|mx|ptr)([:/]|$)/.test(t) || t.startsWith('exists:')) n += 1;
    const inc = t.match(/^(?:include:|redirect=)(.+)$/)?.[1];
    if (inc) {
      n += 1;
      if (!seen.has(inc)) {
        seen.add(inc);
        const sub = (await firstAnswers('TXT', inc).catch(() => [])).find((x) =>
          /^v=spf1\b/i.test(x),
        );
        if (sub) n += await countSpfLookups(sub, depth + 1, seen);
      }
    }
  }
  return n;
}

/** Merge `includes` into the existing SPF record (or build a new one). */
export function mergeSpf(existing, includes) {
  const have = spfIncludes(existing);
  const add = includes.map((i) => i.toLowerCase()).filter((i) => !have.includes(i));
  if (!existing) return `v=spf1 ${includes.map((i) => `include:${i}`).join(' ')} ~all`;
  if (!add.length) return existing.trim();
  const tokens = existing.trim().split(/\s+/);
  // Insert before the final all / redirect mechanism, after everything else.
  const tail = tokens.findIndex((t) => /^[+~?-]?all$/i.test(t) || /^redirect=/i.test(t));
  const at = tail === -1 ? tokens.length : tail;
  tokens.splice(at, 0, ...add.map((i) => `include:${i}`));
  if (tail === -1 && !tokens.some((t) => /^redirect=/i.test(t))) tokens.push('~all');
  return tokens.join(' ');
}

// ---------------------------------------------------------------- what's there now

export async function currentState(domainName) {
  const [txt, mx] = await Promise.all([
    firstAnswers('TXT', domainName),
    firstAnswers('MX', domainName),
  ]);
  const spf = txt.filter((r) => /^v=spf1\b/i.test(r));
  return {
    spf: spf[0] ?? null,
    spfCount: spf.length,
    mx: mx.map((m) => {
      const [priority, host] = m.split(' ');
      return { priority: Number(priority), host };
    }),
  };
}

// ---------------------------------------------------------------- desired records

/**
 * Build the record list for a domain from the provider registrations.
 * @param {object} d          email_domains row
 * @param {{ ownershipToken?: string|null, sending?: {records: object[], spfInclude?: string}|null,
 *           inbound?: {records: object[]}|null, existingSpf?: string|null }} parts
 */
export async function desiredRecords(d, parts) {
  const out = [];
  const rootIncludes = [];
  if (parts.ownershipToken)
    out.push({
      purpose: 'ownership',
      type: 'TXT',
      host: '@',
      value: `site-verification=${parts.ownershipToken}`,
      note: 'Proves you own the domain. You can delete it after it shows ✅.',
    });

  if (d.option === 'mailbox') {
    const p = MAILBOX_PROVIDERS[d.mailbox_provider];
    // Mail stays at the business's own host: we ask for no DNS changes at all (D-149).
    if (p?.keepDns) return [];
    const values =
      typeof d.mailbox_values === 'string'
        ? JSON.parse(d.mailbox_values)
        : (d.mailbox_values ?? {});
    for (const r of p.records(values, d.domain)) out.push(r);
    const include = typeof p.spfInclude === 'function' ? p.spfInclude(values) : p.spfInclude;
    if (include) rootIncludes.push(include);
  } else {
    for (const r of parts.sending?.records ?? []) {
      if (r.purpose === 'spf' && r.host === '@') rootIncludes.push(...spfIncludes(r.value));
      else out.push(r);
    }
    if (parts.sending?.spfInclude) rootIncludes.push(parts.sending.spfInclude);
    if (d.option === 'forward' && d.forward_mode === 'cloudflare') {
      CLOUDFLARE_MX.forEach((value, i) =>
        out.push({ purpose: 'mx', type: 'MX', host: '@', value, priority: [13, 86, 24][i] }),
      );
      rootIncludes.push('_spf.mx.cloudflare.net');
    } else {
      for (const r of parts.inbound?.records ?? []) out.push(r);
    }
  }

  if (rootIncludes.length) {
    const value = mergeSpf(parts.existingSpf ?? null, [...new Set(rootIncludes)]);
    const lookups = await countSpfLookups(value).catch(() => null);
    out.push({
      purpose: 'spf',
      type: 'TXT',
      host: '@',
      value,
      note: [
        parts.existingSpf
          ? 'Edit your existing SPF record: replace its value with this one. Never add a second SPF record.'
          : 'Allows our servers to send email for your domain.',
        lookups > 10
          ? `Warning: this SPF record needs ${lookups} DNS lookups; receivers stop at 10. Remove includes you no longer use.`
          : null,
      ]
        .filter(Boolean)
        .join(' '),
    });
  }
  out.push({
    purpose: 'dmarc',
    type: 'TXT',
    host: '_dmarc',
    value: `v=DMARC1; p=${d.dmarc_policy || 'none'}; rua=mailto:${await dmarcAddress()}`,
    note: 'Starts in monitoring mode (p=none). If you already have a DMARC record, keep yours.',
  });
  return out.map((r, i) => ({ ...r, sort: i }));
}

/**
 * Store the records the wizard asks for. Records that didn't change keep their row and last check
 * result, so rebuilding before a check never flashes everything back to "not found".
 */
export async function saveRecords(d, records) {
  const key = (r) => [r.purpose, r.type, r.host, r.value, r.priority ?? ''].join('|');
  await db.transaction(async (trx) => {
    const existing = await trx('email_dns_records').where({ domain_id: d.id });
    const byKey = new Map(existing.map((r) => [key(r), r]));
    const keep = new Set();
    for (const r of records) {
      const fields = {
        required: r.required ?? true,
        note: r.note ?? null,
        sort: r.sort ?? 0,
      };
      const old = byKey.get(key(r));
      if (old && !keep.has(old.id)) {
        keep.add(old.id);
        await trx('email_dns_records').where({ id: old.id }).update(fields);
      } else {
        const [id] = await trx('email_dns_records').insert({
          workspace_id: d.workspace_id,
          domain_id: d.id,
          purpose: r.purpose,
          type: r.type,
          host: r.host,
          value: r.value,
          priority: r.priority ?? null,
          ...fields,
        });
        keep.add(id);
      }
    }
    const gone = existing.filter((r) => !keep.has(r.id)).map((r) => r.id);
    if (gone.length) await trx('email_dns_records').whereIn('id', gone).del();
  });
}

// ---------------------------------------------------------------- the checker

/**
 * Does one answer satisfy the record? `accept` (from the mailbox provider) lists other formats per purpose
 * that are also correct, e.g. Microsoft's newer DKIM targets or a Zoho region.
 */
export function matches(rec, answer, accept = null) {
  const target = rec.type === 'MX' ? answer.split(' ').slice(1).join(' ') : answer;
  if (accept?.[rec.purpose]?.test(rec.type === 'TXT' ? answer : cleanHost(target))) return true;
  if (rec.type === 'MX') return cleanHost(target) === cleanHost(rec.value);
  if (rec.type === 'CNAME') return cleanHost(answer) === cleanHost(rec.value);
  if (rec.purpose === 'spf') {
    if (!/^v=spf1\b/i.test(answer)) return false;
    const have = spfIncludes(answer);
    return spfIncludes(rec.value).every((i) => have.includes(i));
  }
  if (rec.purpose === 'dmarc') return /^v=DMARC1/i.test(answer);
  // The provider's code wasn't pasted into the wizard: any record of that kind (e.g. a Google
  // verification the business added while setting up Workspace) proves the provider step is done.
  const pending = /^([\w-]+=)\(paste your code\)$/i.exec(String(rec.value).trim());
  if (pending)
    return (
      answer.toLowerCase().startsWith(pending[1].toLowerCase()) && answer.length > pending[1].length
    );
  return norm(answer) === norm(rec.value);
}

/** Answers that are "the same kind of record" (so a mismatch is wrong, not missing). */
function relevant(rec, answers) {
  if (rec.purpose === 'spf') return answers.filter((a) => /^v=spf1\b/i.test(a));
  if (rec.purpose === 'dmarc') return answers.filter((a) => /^v=DMARC1/i.test(a));
  // DKIM as TXT: only key records count. DKIM as CNAME (Hostinger, Microsoft 365, …): the answer is the
  // target host, so every answer is relevant.
  if (rec.purpose === 'dkim' && rec.type === 'TXT')
    return answers.filter((a) => /^v=DKIM1|k=rsa|p=/i.test(a));
  if (rec.type === 'TXT' && /^[\w-]+=/.test(rec.value))
    return answers.filter(
      (a) => a.split('=')[0].toLowerCase() === String(rec.value).split('=')[0].toLowerCase(),
    );
  return answers;
}

export async function checkRecord(rec, domainName, accept = null) {
  const results = await dnsLookup(rec.type, fqdn(rec.host, domainName));
  const per = results.map((r) => relevant(rec, r.answers));
  const hits = per.filter((answers) => answers.some((a) => matches(rec, a, accept))).length;
  // The domain's own nameserver has it: it's really there, public caches just haven't caught up.
  const authoritative = results.some(
    (r, i) => /^authoritative/.test(r.server ?? '') && per[i].some((a) => matches(rec, a, accept)),
  );
  const found = [...new Set(per.flat())].slice(0, 6);
  let status;
  if (results.length && hits === results.length) status = 'ok';
  else if (hits > 0) status = 'propagating';
  else if (found.length) status = 'wrong';
  else status = 'missing';
  // Two SPF records break delivery even when one of them is right.
  if (rec.purpose === 'spf' && per.some((a) => a.length > 1)) status = 'wrong';
  const hint = status === 'missing' ? await diagnoseMissing(rec, domainName, accept) : null;
  if (hint) status = 'wrong';
  return { status, found, hint, authoritative };
}

const anyAnswer = (results) => results.some((r) => r.answers.length > 0);

/**
 * Why can't we see a record? The two mistakes we meet most: a CNAME left "Proxied" in Cloudflare (the
 * name answers with Cloudflare's own addresses, so the CNAME is invisible), and a host typed with the
 * domain on the end at a DNS host that adds it again (the record lands on host.domain.domain).
 */
async function diagnoseMissing(rec, domainName, accept) {
  const name = fqdn(rec.host, domainName);
  if (rec.host && rec.host !== '@') {
    const doubled = await dnsLookup(rec.type, `${name}.${domainName}`).catch(() => []);
    if (doubled.some((r) => relevant(rec, r.answers).some((a) => matches(rec, a, accept))))
      return `Found at ${name}.${domainName}: your DNS host adds the domain itself. Change the host to just "${rec.host}".`;
  }
  if (rec.type === 'CNAME') {
    const a = await dnsLookup('A', name).catch(() => []);
    if (anyAnswer(a))
      return 'This name answers with IP addresses, not the CNAME. In Cloudflare, switch the record to "DNS only" (grey cloud). Elsewhere, delete any A/AAAA record on this host.';
  }
  return null;
}

/**
 * Check every record of a domain and store the results. Returns { allOk, records, changed }.
 * Seeded demo domains are checked against their simulated DNS.
 */
export async function runDnsCheck(d) {
  return withDomainDns(d, async () => {
    const recs = await db('email_dns_records').where({ domain_id: d.id }).orderBy('sort');
    const accept = d.option === 'mailbox' ? MAILBOX_PROVIDERS[d.mailbox_provider]?.accept : null;
    const now = new Date();
    let changed = false;
    // Look every record up at once (each lookup asks several resolvers): a check takes seconds, not minutes.
    const results = await Promise.all(
      recs.map((rec) =>
        checkRecord(rec, d.domain, accept).catch(() => ({ status: rec.status, found: [] })),
      ),
    );
    for (const [i, rec] of recs.entries()) {
      const r = results[i];
      if (r.status !== rec.status) changed = true;
      await db('email_dns_records')
        .where({ id: rec.id })
        .update({
          status: r.status,
          found: JSON.stringify(r.found),
          hint: r.hint ?? null,
          checked_at: now,
          ok_at: r.status === 'ok' ? (rec.ok_at ?? now) : null,
        });
      Object.assign(rec, r);
    }
    const required = recs.filter((r) => r.required);
    const allOk = required.length > 0 && required.every((r) => r.status === 'ok');
    return { allOk, records: recs, changed };
  });
}
