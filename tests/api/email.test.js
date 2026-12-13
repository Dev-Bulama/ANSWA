/** Phase 9B: Professional Business Email: wizard, DNS checker, addresses, inbound, webmail, deliverability. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { makeUser, loginAs, getApp, db, drainJobs } from '../helpers/index.js';
import { setDnsLookup, RESOLVERS } from '../../src/adapters/dns/index.js';
import { setProviderFetch } from '../../src/adapters/http.js';
import { setMailDriverFactory } from '../../src/adapters/mail/index.js';
import { mockMailDriver } from '../../src/adapters/mail/providers.js';
import { signWorker, parsePostmark } from '../../src/adapters/mail/inbound.js';
import { mergeSpf, checkRecord, matches } from '../../src/modules/email/dns.js';
import { detectDnsHost, zoneHost } from '../../src/modules/email/dnshost.js';
import { rebuildRecords, checkDomain } from '../../src/modules/email/domains.js';
import { MAILBOX_PROVIDERS, cleanMailboxValues } from '../../src/modules/email/mailboxes.js';
import { sanitizeEmailHtml, stripQuoted } from '../../src/modules/email/sanitize.js';
import { recordDeliveryEvent } from '../../src/modules/email/deliverability.js';
import { receiveEmail } from '../../src/modules/email/receive.js';

const DOMAIN = 'crumbs-mail.example.org';

/** Fake DNS: "TYPE fqdn" → answers; `partial` keys are only visible to the first resolver. */
const zone = {};
const partial = new Set();
const lookup = async (type, fqdn) =>
  RESOLVERS.map((server, i) => {
    const key = `${type} ${fqdn}`;
    return { server, answers: partial.has(key) && i > 0 ? [] : (zone[key] ?? []) };
  });

/** Publish what the wizard asks for (TXT value, MX "prio host", CNAME target). */
function publish(records, { skip = [] } = {}) {
  for (const r of records) {
    if (skip.includes(r.purpose)) continue;
    const key = `${r.type} ${r.fqdn}`;
    const v = r.type === 'MX' ? `${r.priority ?? 10} ${r.value}` : r.value;
    zone[key] = [
      ...new Set([
        ...(zone[key] ?? []).filter((x) => !(r.purpose === 'spf' && /^v=spf1/.test(x))),
        v,
      ]),
    ];
  }
}

const sent = [];
function capturingDriver() {
  const base = mockMailDriver();
  return {
    ...base,
    async send(msg) {
      sent.push(msg);
      return base.send(msg);
    },
  };
}

describe('business email', () => {
  let owner;
  let a;
  let agentUser;
  let b;
  let domainId;
  let infoId;
  const W = (p) => `/api/w/${owner.ws.public_id}${p}`;
  const runJobs = async () => {
    await db('jobs')
      .where({ status: 'pending' })
      .update({ run_at: new Date(Date.now() - 1000) });
    await drainJobs();
  };

  beforeAll(async () => {
    setDnsLookup(lookup);
    setMailDriverFactory(() => capturingDriver());
    owner = await makeUser({ name: 'Crumbs Mail', plan: 'growth' });
    agentUser = await makeUser({ name: 'Tola Agent', workspace: false });
    await db('workspace_members').insert({
      workspace_id: owner.ws.id,
      user_id: agentUser.user.id,
      role: 'agent',
    });
    a = await loginAs(owner);
    b = await loginAs(agentUser);
  });

  afterAll(() => {
    setDnsLookup();
    setMailDriverFactory();
  });

  it('merges SPF records and checks records across resolvers', async () => {
    expect(mergeSpf('v=spf1 include:_spf.google.com ~all', ['_spf.demo-mail.invalid'])).toBe(
      'v=spf1 include:_spf.google.com include:_spf.demo-mail.invalid ~all',
    );
    expect(mergeSpf(null, ['a.test'])).toMatch(/^v=spf1 include:a\.test ~all$/);
    zone['TXT x.example.org'] = ['v=spf1 include:a.test ~all'];
    expect(
      (
        await checkRecord(
          { purpose: 'spf', type: 'TXT', host: '@', value: 'v=spf1 include:a.test ~all' },
          'x.example.org',
        )
      ).status,
    ).toBe('ok');
    partial.add('TXT _dmarc.x.example.org');
    zone['TXT _dmarc.x.example.org'] = ['v=DMARC1; p=none'];
    expect(
      (
        await checkRecord(
          { purpose: 'dmarc', type: 'TXT', host: '_dmarc', value: 'v=DMARC1; p=none' },
          'x.example.org',
        )
      ).status,
    ).toBe('propagating');
    zone['TXT x.example.org'].push('v=spf1 include:other ~all');
    expect(
      (
        await checkRecord(
          { purpose: 'spf', type: 'TXT', host: '@', value: 'v=spf1 include:a.test ~all' },
          'x.example.org',
        )
      ).status,
    ).toBe('wrong');
    expect(
      (
        await checkRecord(
          { purpose: 'dkim', type: 'TXT', host: 'mail._domainkey', value: 'v=DKIM1; p=abc' },
          'x.example.org',
        )
      ).status,
    ).toBe('missing');
    // A host typed with the domain on the end lands on host.domain.domain.
    zone['TXT _dmarc.x.example.org.x.example.org'] = ['v=DMARC1; p=none'];
    delete zone['TXT _dmarc.x.example.org'];
    partial.delete('TXT _dmarc.x.example.org');
    const d2 = await checkRecord(
      { purpose: 'dmarc', type: 'TXT', host: '_dmarc', value: 'v=DMARC1; p=none' },
      'x.example.org',
    );
    expect(d2.status).toBe('wrong');
    expect(d2.hint).toMatch(/Change the host to just "_dmarc"/);
    // A Cloudflare-proxied CNAME answers with A records only.
    zone['A s1._domainkey.x.example.org'] = ['104.21.1.1'];
    const proxied = await checkRecord(
      { purpose: 'dkim', type: 'CNAME', host: 's1._domainkey', value: 's1.dkim.mail.test' },
      'x.example.org',
    );
    expect(proxied.status).toBe('wrong');
    expect(proxied.hint).toMatch(/DNS only/);
  });

  it('detects where a domain’s DNS is managed from its nameservers', async () => {
    zone['NS cf.example.org'] = ['kim.ns.cloudflare.com', 'lou.ns.cloudflare.com'];
    expect(await detectDnsHost('cf.example.org')).toMatchObject({
      key: 'cloudflare',
      label: 'Cloudflare',
    });
    // A subdomain walks up to the zone.
    zone['NS hp.example.org'] = ['ns1.dns-parking.com', 'ns2.dns-parking.com'];
    expect((await detectDnsHost('mail.hp.example.org')).key).toBe('hostinger');
    zone['NS odd.example.org'] = ['ns1.smallhost.ng'];
    expect(await detectDnsHost('odd.example.org')).toMatchObject({
      key: null,
      label: 'smallhost.ng',
    });
    expect(await detectDnsHost('nothing.invalid')).toBeNull();
  });

  it('sanitises email HTML and strips quoted text', () => {
    const { html, remoteImages } = sanitizeEmailHtml(
      '<p onclick="x()">Hi<script>alert(1)</script></p><img src="https://track.example.net/p.gif"><a href="https://ok.test">ok</a><form><input></form>',
    );
    expect(html).not.toMatch(/script|onclick|<form|<input/);
    expect(html).toContain('data-remote-src');
    expect(html).toContain('rel="noopener noreferrer nofollow"');
    expect(remoteImages).toBe(true);
    expect(stripQuoted('Thanks!\n\nOn Mon, 1 Dec 2026, Ada wrote:\n> old text')).toBe('Thanks!');
  });

  it('runs the setup wizard: domain → option → DNS → addresses → test', async () => {
    let r = await a.post(W('/email/domains')).send({ domain: `https://www.${DOMAIN}/about` });
    expect(r.status).toBe(201);
    expect(r.body.domain.domain).toBe(DOMAIN);
    expect(r.body.domain.option).toBeNull(); // step 2 not done yet
    domainId = r.body.domain.id;
    // The same domain can't be added twice (here or by anyone else).
    expect((await a.post(W('/email/domains')).send({ domain: DOMAIN })).status).toBe(409);
    // Agents can't run the wizard.
    expect(
      (await b.post(W(`/email/domains/${domainId}/option`)).send({ option: 'inbox' })).status,
    ).toBe(403);

    // Existing SPF and a foreign MX: the wizard merges SPF and warns about MX.
    zone[`TXT ${DOMAIN}`] = ['v=spf1 include:_spf.google.com ~all'];
    zone[`MX ${DOMAIN}`] = ['1 aspmx.l.google.com'];
    r = await a.post(W(`/email/domains/${domainId}/option`)).send({ option: 'inbox' });
    expect(r.status).toBe(200);
    const recs = r.body.domain.records;
    const purposes = recs.map((x) => x.purpose);
    expect(purposes).toEqual(expect.arrayContaining(['ownership', 'dkim', 'mx', 'spf', 'dmarc']));
    const spf = recs.find((x) => x.purpose === 'spf');
    expect(spf.value).toContain('include:_spf.google.com');
    expect(spf.value).toContain('include:_spf.demo-mail.invalid');
    expect(spf.note).toMatch(/Never add a second SPF record/);
    expect(recs.find((x) => x.purpose === 'dkim').status).toBe('missing');
    expect(recs.find((x) => x.purpose === 'mx').status).toBe('wrong');
    expect(r.body.domain.mxConflict).toEqual([
      expect.objectContaining({ host: 'aspmx.l.google.com' }),
    ]);

    // Publish everything but DMARC; DKIM is still propagating.
    publish(recs, { skip: ['dmarc'] });
    zone[`MX ${DOMAIN}`] = ['10 inbound.demo-mail.invalid'];
    partial.add(`TXT mail._domainkey.${DOMAIN}`);
    r = await a.post(W(`/email/domains/${domainId}/check`));
    const by = (p) => r.body.domain.records.find((x) => x.purpose === p);
    expect(r.body.domain.ownershipVerified).toBe(true);
    expect(by('dkim').status).toBe('propagating');
    expect(by('dmarc').status).toBe('missing');
    expect(r.body.domain.dnsOk).toBe(false);

    partial.delete(`TXT mail._domainkey.${DOMAIN}`);
    publish(r.body.domain.records);
    r = await a.post(W(`/email/domains/${domainId}/check`));
    expect(r.body.domain.records.every((x) => x.status === 'ok')).toBe(true);
    expect(r.body.domain.dnsOk).toBe(true);
    expect(r.body.domain.sendingVerified).toBe(true);
    expect(r.body.domain.status).toBe('active');
    const note = await db('notifications')
      .where({ user_id: owner.user.id, type: 'email_ready' })
      .first();
    expect(note.link).toBe(`/app/w/${owner.ws.public_id}/email/domains/${domainId}`);

    // Addresses
    r = await a
      .post(W(`/email/domains/${domainId}/addresses`))
      .send({ localPart: 'Info', displayName: 'Crumbs Bakery' });
    expect(r.status).toBe(201);
    expect(r.body.address).toMatchObject({
      address: `info@${DOMAIN}`,
      kind: 'shared',
      isDefault: true,
    });
    infoId = r.body.address.id;
    expect(
      (await a.post(W(`/email/domains/${domainId}/addresses`)).send({ localPart: 'info' })).status,
    ).toBe(409);
    expect(
      (await a.post(W(`/email/domains/${domainId}/addresses`)).send({ localPart: '-bad' })).status,
    ).toBe(422);
    r = await a.post(W(`/email/domains/${domainId}/addresses`)).send({
      localPart: 'tola',
      kind: 'personal',
      userId: agentUser.user.public_id,
      displayName: 'Tola',
    });
    expect(r.status).toBe(201);
    r = await a
      .post(W(`/email/domains/${domainId}/addresses`))
      .send({ localPart: 'hello', kind: 'alias', aliasOf: infoId });
    expect(r.body.address.aliasOf).toMatchObject({ address: `info@${DOMAIN}` });

    // Test email both ways
    r = await a.post(W(`/email/domains/${domainId}/test`));
    expect(r.body.sentTo).toBe(owner.email);
    expect(sent.at(-1).from.address).toBe(`info@${DOMAIN}`);
    expect(sent.at(-1).headers['Auto-Submitted']).toBe('auto-generated');
  });

  it('passes a Hostinger mailbox domain end to end through the real DNS-over-HTTPS lookups', async () => {
    // The exact zone from a real support case (Hostinger hPanel), answered like Google's DoH JSON API.
    const dohZone = {};
    const DOH_TYPES = { NS: 2, CNAME: 5, MX: 15, TXT: 16, A: 1 };
    setDnsLookup(); // the real lookup code: DoH first
    setProviderFetch(async (url) => {
      const u = new URL(url);
      const name = u.searchParams.get('name');
      const type = u.searchParams.get('type');
      const answers = dohZone[`${type} ${name}`];
      const body = answers
        ? { Status: 0, Answer: answers.map((data) => ({ name, type: DOH_TYPES[type], data })) }
        : { Status: 3 };
      return new Response(JSON.stringify(body), { status: 200 });
    });
    try {
      const owner2 = await makeUser({ name: 'Zatai Like', plan: 'growth' });
      const z = await loginAs(owner2);
      const ZW = (p) => `/api/w/${owner2.ws.public_id}${p}`;
      const ZD = 'zatai-like.example.org';
      const created = await z.post(ZW('/email/domains')).send({ domain: ZD });
      expect(created.status).toBe(201);
      const id = created.body.domain.id;
      const opt = await z
        .post(ZW(`/email/domains/${id}/option`))
        .send({ option: 'mailbox', mailboxProvider: 'hostinger' });
      expect(opt.status).toBe(200);
      const token = opt.body.domain.records.find((r) => r.purpose === 'ownership').value;
      // What hPanel publishes (DoH quotes TXT data and ends hosts with a dot).
      Object.assign(dohZone, {
        [`TXT ${ZD}`]: [`"${token}"`, '"v=spf1 include:_spf.mail.hostinger.com ~all"'],
        [`TXT _dmarc.${ZD}`]: ['"v=DMARC1; p=none"'],
        [`MX ${ZD}`]: ['10 mx2.hostinger.com.', '5 mx1.hostinger.com.'],
        ...Object.fromEntries(
          ['a', 'b', 'c'].map((x) => [
            `CNAME hostingermail-${x}._domainkey.${ZD}`,
            [`hostingermail-${x}.dkim.mail.hostinger.com.`],
          ]),
        ),
      });
      let r = await z.post(ZW(`/email/domains/${id}/check`));
      expect(r.status).toBe(200);
      expect(r.body.domain.ownershipVerified).toBe(true);
      // Once ownership passes the TXT drops off; the next check sees the remaining 7.
      r = await z.post(ZW(`/email/domains/${id}/check`));
      const recs = r.body.domain.records;
      expect(recs).toHaveLength(7);
      expect(recs.filter((x) => x.status !== 'ok')).toEqual([]);
      expect(r.body.domain.dnsOk).toBe(true);
    } finally {
      setProviderFetch();
      setDnsLookup(lookup);
    }
  });

  it('switches a mailbox-provider subdomain to the Business inbox so it can hold addresses', async () => {
    const owner3 = await makeUser({ name: 'Switcher', plan: 'growth' });
    const z = await loginAs(owner3);
    const ZW = (p) => `/api/w/${owner3.ws.public_id}${p}`;
    const created = await z.post(ZW('/email/domains')).send({ domain: 'hello.switch.example.org' });
    const id = created.body.domain.id;
    await z
      .post(ZW(`/email/domains/${id}/option`))
      .send({ option: 'mailbox', mailboxProvider: 'hostinger' })
      .expect(200);
    const refused = await z
      .post(ZW(`/email/domains/${id}/addresses`))
      .send({ localPart: 'team', kind: 'shared' });
    expect(refused.status).toBe(409);
    // As if its Hostinger records all passed (the support case).
    await db('email_domains')
      .where({ public_id: id })
      .update({ status: 'active', dns_ok_at: new Date(), setup_step: 5 });
    const sw = await z.post(ZW(`/email/domains/${id}/option`)).send({ option: 'inbox' });
    expect(sw.status).toBe(200);
    expect(sw.body.domain.option).toBe('inbox');
    expect(sw.body.domain.status).not.toBe('active');
    const scary = await db('notifications')
      .where({ workspace_id: owner3.ws.id })
      .where('title', 'like', 'Check the DNS records%');
    expect(scary).toEqual([]);
    const mx = sw.body.domain.records.filter((r) => r.purpose === 'mx' || r.type === 'MX');
    expect(mx.length).toBeGreaterThan(0);
    expect(mx.some((r) => /hostinger/i.test(r.value))).toBe(false);
    const added = await z
      .post(ZW(`/email/domains/${id}/addresses`))
      .send({ localPart: 'team', kind: 'shared' });
    expect(added.status).toBe(201);
  });

  it('refuses placeholder records for a real domain when no email service is connected', async () => {
    setMailDriverFactory(); // what a live install without a sending provider looks like
    try {
      const created = await a.post(W('/email/domains')).send({ domain: 'noprov.example.org' });
      const id = created.body.domain.id;
      const r = await a.post(W(`/email/domains/${id}/option`)).send({ option: 'inbox' });
      expect(r.status).toBe(503);
      expect(r.body.error.code).toBe('EMAIL_PROVIDER_NOT_CONFIGURED');
      expect(r.body.error.message).toMatch(/Use my mailbox provider/);
      expect(r.body.error.cta).toEqual(['use_mailbox']);
      // Forwarding through us needs a service too…
      const fw = await a
        .post(W(`/email/domains/${id}/option`))
        .send({ option: 'forward', forwardMode: 'builtin' });
      expect(fw.status).toBe(503);
      expect(fw.body.error.message).toMatch(/Cloudflare Email Routing/);
      const recs = await db('email_dns_records')
        .join('email_domains', 'email_domains.id', 'email_dns_records.domain_id')
        .where('email_domains.public_id', id)
        .where('email_dns_records.value', 'like', '%demo-mail.invalid%');
      expect(recs).toEqual([]);
      // A domain that already got stand-in records is flagged so the page hides them.
      await db('email_domains')
        .where({ public_id: id })
        .update({ option: 'inbox', setup_step: 3, sending_provider: 'mock' });
      const got = await a.get(W(`/email/domains/${id}`));
      expect(got.body.domain.placeholder).toBe(true);
      await a.delete(W(`/email/domains/${id}`));

      // …but Cloudflare Email Routing forwards by itself: allowed, forward-only, real records.
      const cf = (await a.post(W('/email/domains')).send({ domain: 'cfonly.example.org' })).body
        .domain.id;
      const ok = await a
        .post(W(`/email/domains/${cf}/option`))
        .send({ option: 'forward', forwardMode: 'cloudflare' });
      expect(ok.status).toBe(200);
      expect(ok.body.domain).toMatchObject({ option: 'forward', forwardMode: 'cloudflare' });
      expect(ok.body.domain.placeholder).toBeFalsy();
      const row = await db('email_domains').where({ public_id: cf }).first();
      expect(row.sending_provider).toBeNull();
      const vals = ok.body.domain.records.map((r) => r.value).join(' ');
      expect(vals).toMatch(/mx\.cloudflare\.net/);
      expect(vals).not.toMatch(/demo-mail\.invalid/);
      await a.delete(W(`/email/domains/${cf}`));
    } finally {
      setMailDriverFactory(() => capturingDriver());
    }
  });

  it('writes subdomain hosts the way the parent zone needs them', () => {
    expect(zoneHost('@', 'hello.zatai.com.ng', 'zatai.com.ng')).toBe('hello');
    expect(zoneHost('_dmarc', 'hello.zatai.com.ng', 'zatai.com.ng')).toBe('_dmarc.hello');
    expect(zoneHost('mail._domainkey', 'hello.zatai.com.ng', 'zatai.com.ng')).toBe(
      'mail._domainkey.hello',
    );
    expect(zoneHost('@', 'zatai.com.ng', 'zatai.com.ng')).toBe('@');
    expect(zoneHost('_dmarc', 'zatai.com.ng', undefined)).toBe('_dmarc');
  });

  it('keeps record results across rebuilds and runs one check per domain at a time', async () => {
    const d = await db('email_domains').where({ public_id: domainId }).first();
    const before = await db('email_dns_records')
      .where({ domain_id: d.id })
      .orderBy('sort')
      .select('id', 'status');
    expect(before.some((r) => r.status === 'ok')).toBe(true);
    await rebuildRecords(d);
    const after = await db('email_dns_records')
      .where({ domain_id: d.id })
      .orderBy('sort')
      .select('id', 'status');
    expect(after).toEqual(before);
    const [x, y] = await Promise.all([checkDomain(d), checkDomain(d)]);
    expect(x).toBe(y);
  });

  it('shares a read-only records page with the owner’s web person', async () => {
    const app = await getApp();
    // Agents can't create the link.
    expect((await b.post(W(`/email/domains/${domainId}/share`))).status).toBe(403);
    const r = await a.post(W(`/email/domains/${domainId}/share`));
    expect(r.status).toBe(200);
    const token = r.body.url.split('/dns/')[1];
    expect(token).toMatch(/^[\w-]{20,40}$/);
    // Same link on the second click, and it's in the domain payload.
    expect((await a.post(W(`/email/domains/${domainId}/share`))).body.url).toBe(r.body.url);
    expect((await a.get(W(`/email/domains/${domainId}`))).body.domain.shareUrl).toBe(r.body.url);
    const page = await request(app).get(`/dns/${token}`);
    expect(page.status).toBe(200);
    expect(page.text).toContain(DOMAIN);
    expect(page.text).toContain('noindex');
    expect(page.text).not.toMatch(/inbound_secret|csrf/i);
    const check = await request(app).post(`/dns/${token}/check`);
    expect(check.status).toBe(303);
    expect(check.headers.location).toBe(`/dns/${token}?checked=1`);
    // "We email it to them": a system email with the link.
    expect(
      (await b.post(W(`/email/domains/${domainId}/share/email`)).send({ email: 'web@dev.test' }))
        .status,
    ).toBe(403);
    expect(
      (await a.post(W(`/email/domains/${domainId}/share/email`)).send({ email: 'not-an-email' }))
        .status,
    ).toBe(422);
    const sent = await a
      .post(W(`/email/domains/${domainId}/share/email`))
      .send({ email: 'web@dev.test', name: 'Tunde' });
    expect(sent.status).toBe(200);
    expect(sent.body.url).toBe(r.body.url);
    const job = await db('jobs').where({ name: 'mail.send' }).orderBy('id', 'desc').first();
    const payload = typeof job.payload === 'string' ? JSON.parse(job.payload) : job.payload;
    expect(payload).toMatchObject({
      template: 'dns_records_request',
      to: 'web@dev.test',
      vars: { domain: DOMAIN, greeting: ' Tunde', buttonUrl: r.body.url },
    });
    // Turned off: the page is gone.
    expect((await a.delete(W(`/email/domains/${domainId}/share`))).status).toBe(200);
    expect((await request(app).get(`/dns/${token}`)).status).toBe(404);
    expect((await request(app).get('/dns/short')).status).toBe(404);
  });

  it('receives email through the signed Cloudflare worker and Postmark webhooks', async () => {
    const d = await db('email_domains').where({ public_id: domainId }).first();
    const app = request(await getApp());
    const mime = Buffer.from(
      [
        'From: Ada Obi <ada@customer.example.net>',
        `To: hello@${DOMAIN}`,
        'Subject: Wedding cake for Saturday',
        'Message-ID: <first-1@customer.example.net>',
        'Date: Mon, 07 Dec 2026 09:00:00 +0000',
        'Content-Type: text/plain; charset=utf-8',
        '',
        'Hi, can you do a three-tier wedding cake for Saturday?',
      ].join('\r\n'),
    );
    const bad = await app
      .post(`/webhooks/email/cloudflare/${domainId}`)
      .set('content-type', 'message/rfc822')
      .set('x-mail-timestamp', '1')
      .set('x-mail-signature', 'nope')
      .send(mime);
    expect(bad.status).toBe(401);
    const sig = signWorker(mime, d.inbound_secret);
    const ok = await app
      .post(`/webhooks/email/cloudflare/${domainId}`)
      .set('content-type', 'message/rfc822')
      .set('x-mail-timestamp', sig.timestamp)
      .set('x-mail-signature', sig.signature)
      .set('x-envelope-to', `hello@${DOMAIN}`)
      .send(mime);
    expect(ok.status).toBe(200);
    // Retried delivery is idempotent.
    await app
      .post(`/webhooks/email/cloudflare/${domainId}`)
      .set('content-type', 'message/rfc822')
      .set('x-mail-timestamp', sig.timestamp)
      .set('x-mail-signature', sig.signature)
      .send(mime);

    // Admin → Business Email shows what happened to each delivery (D-103).
    const log = await db('email_inbound_log').orderBy('id', 'desc').limit(3);
    expect(log.map((x) => x.result)).toEqual(['duplicate', 'received', 'rejected']);
    expect(log[1]).toMatchObject({ provider: 'cloudflare', sender: 'ada@customer.example.net' });
    expect(log[1].recipient).toContain(`hello@${DOMAIN}`);
    expect(log[2].detail).toMatch(/signature/i);

    let r = await a.get(W('/email/threads'));
    const t = r.body.threads.find((x) => x.subject === 'Wedding cake for Saturday');
    expect(t).toMatchObject({
      counterpart: 'ada@customer.example.net',
      unread: 1,
      address: `info@${DOMAIN}`,
    });
    expect(t.conversationId).toBeTruthy();
    r = await a.get(W(`/email/threads/${t.id}`));
    expect(r.body.messages).toHaveLength(1);
    expect(r.body.thread.contact.email).toBe('ada@customer.example.net');
    // Shared threads appear in the unified inbox.
    const conv = await db('conversations').where({ public_id: t.conversationId }).first();
    const msgs = await db('messages').where({ conversation_id: conv.id });
    expect(msgs[0].body).toContain('three-tier');

    // Postmark JSON parser + reply threading by In-Reply-To.
    const inbound = parsePostmark({
      FromFull: { Email: 'ada@customer.example.net', Name: 'Ada Obi' },
      ToFull: [{ Email: `info@${DOMAIN}`, Name: '' }],
      OriginalRecipient: `info@${DOMAIN}`,
      Subject: 'Re: Wedding cake for Saturday',
      MessageID: 'pm-1',
      TextBody: 'Also, chocolate please.',
      Headers: [
        { Name: 'Message-ID', Value: '<second-2@customer.example.net>' },
        { Name: 'In-Reply-To', Value: '<first-1@customer.example.net>' },
      ],
      Attachments: [],
    });
    const res = await receiveEmail(inbound);
    expect(res.status ?? 'stored').toBeTruthy();
    r = await a.get(W(`/email/threads/${t.id}`));
    expect(r.body.messages).toHaveLength(2);
  });

  it('replies with threading headers, from the webmail and from the unified inbox', async () => {
    const t = (await a.get(W('/email/threads'))).body.threads.find(
      (x) => x.subject === 'Wedding cake for Saturday',
    );
    let r = await a
      .post(W('/email/send'))
      .send({ from: infoId, threadId: t.id, mode: 'reply', html: '<p>Yes, we can!</p>' });
    expect(r.status).toBe(201);
    await runJobs();
    const out = sent.at(-1);
    expect(out.to[0].address).toBe('ada@customer.example.net');
    expect(out.subject).toBe('Re: Wedding cake for Saturday');
    expect(out.headers['In-Reply-To']).toBe('<second-2@customer.example.net>');
    expect(out.headers.References).toContain('<first-1@customer.example.net>');
    const em = await db('email_messages').where({ public_id: r.body.email.id }).first();
    expect(em.status).toBe('sent');

    // An agent replying in the unified inbox sends a real email in the same thread.
    const conv = await db('conversations').where({ public_id: t.conversationId }).first();
    r = await b
      .post(W(`/inbox/conversations/${conv.public_id}/messages`))
      .send({ body: 'Delivery is free on Saturday.' });
    expect(r.status).toBe(201);
    await runJobs();
    expect(sent.at(-1).text).toContain('Delivery is free');
    expect(sent.at(-1).headers['In-Reply-To']).toBeTruthy();
    const thread = await a.get(W(`/email/threads/${t.id}`));
    expect(thread.body.messages.filter((m) => m.direction === 'out')).toHaveLength(2);
  });

  it('keeps personal addresses private to their owner', async () => {
    await receiveEmail({
      provider: 'mock',
      providerId: null,
      envelopeTo: [`tola@${DOMAIN}`],
      from: { address: 'friend@personal.example.net', name: 'Friend' },
      to: [{ address: `tola@${DOMAIN}`, name: '' }],
      cc: [],
      replyTo: null,
      subject: 'Private note',
      messageId: 'private-1@personal.example.net',
      inReplyTo: null,
      references: [],
      date: new Date(),
      text: 'Just for you.',
      html: null,
      headers: {},
      attachments: [],
      spamScore: 0,
      auth: { spf: 'pass', dkim: 'pass', dmarc: 'pass' },
    });
    const mine = (await b.get(W('/email/threads'))).body.threads.map((x) => x.subject);
    const owners = (await a.get(W('/email/threads'))).body.threads.map((x) => x.subject);
    expect(mine).toContain('Private note');
    expect(owners).not.toContain('Private note');
    const tola = (await a.get(W('/email'))).body.addresses.find((x) => x.localPart === 'tola');
    expect(
      (
        await a
          .post(W('/email/send'))
          .send({ from: tola.id, to: [{ address: 'x@y.example.net' }], subject: 'x', html: 'x' })
      ).status,
    ).toBe(403);
  });

  it('filters spam, honours block/allow rules and marks not-spam', async () => {
    await a.post(W('/email/rules')).send({ kind: 'block', pattern: 'spammer.example.net' });
    const base = {
      provider: 'mock',
      providerId: null,
      envelopeTo: [`info@${DOMAIN}`],
      to: [{ address: `info@${DOMAIN}`, name: '' }],
      cc: [],
      replyTo: null,
      inReplyTo: null,
      references: [],
      date: new Date(),
      html: null,
      headers: {},
      attachments: [],
      spamScore: 0,
      auth: { spf: 'pass', dkim: 'pass', dmarc: 'pass' },
    };
    expect(
      await receiveEmail({
        ...base,
        from: { address: 'x@spammer.example.net', name: '' },
        subject: 'hi',
        messageId: 's1@x',
        text: 'hi',
      }),
    ).toEqual({ dropped: 'blocked' });
    await receiveEmail({
      ...base,
      from: { address: 'promo@deals.example.net', name: 'Deals' },
      subject: 'You won!',
      messageId: 's2@x',
      text: 'Claim now',
      spamScore: 9,
    });
    let r = await a.get(W('/email/threads?folder=spam'));
    const s = r.body.threads.find((x) => x.subject === 'You won!');
    expect(s.spamReason).toMatch(/Spam score/);
    await a.post(W(`/email/threads/${s.id}/spam`)).send({ spam: false, rule: true });
    r = await a.get(W('/email/threads'));
    expect(r.body.threads.some((x) => x.id === s.id)).toBe(true);
    const rules = (await a.get(W('/email/rules'))).body.rules;
    expect(rules).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'allow', pattern: 'promo@deals.example.net' }),
      ]),
    );
  });

  it('drafts, schedules, labels, search and folders', async () => {
    let r = await a.post(W('/email/drafts')).send({
      from: infoId,
      to: [{ address: 'chef@supplier.example.net' }],
      subject: 'Flour order',
      html: '<p>Draft</p>',
    });
    expect(r.status).toBe(201);
    const draftId = r.body.email.id;
    r = await a.get(W('/email/threads?folder=drafts'));
    expect(r.body.threads.map((x) => x.subject)).toContain('Flour order');
    // Agents don't see the owner's drafts.
    expect(
      (await b.get(W('/email/threads?folder=drafts'))).body.threads.map((x) => x.subject),
    ).not.toContain('Flour order');
    r = await a.post(W('/email/send')).send({
      draftId,
      from: infoId,
      to: [{ address: 'chef@supplier.example.net' }],
      subject: 'Flour order',
      html: '<p>20 bags please</p>',
      scheduledAt: new Date(Date.now() + 3600_000).toISOString(),
    });
    expect(r.status).toBe(201);
    expect(r.body.email.status).toBe('scheduled');
    r = await a.get(W('/email/threads?folder=scheduled'));
    const sch = r.body.threads.find((x) => x.subject === 'Flour order');
    expect(sch).toBeTruthy();
    await a.post(W(`/email/messages/${draftId}/cancel`));
    expect((await db('email_messages').where({ public_id: draftId }).first()).status).toBe('draft');

    const t = (await a.get(W('/email/threads'))).body.threads.find(
      (x) => x.subject === 'Wedding cake for Saturday',
    );
    await a.patch(W(`/email/threads/${t.id}`)).send({ labels: ['Orders'], starred: true });
    expect((await a.get(W('/email/threads?label=Orders'))).body.threads.map((x) => x.id)).toEqual([
      t.id,
    ]);
    expect(
      (await a.get(W('/email/threads?folder=starred'))).body.threads.map((x) => x.id),
    ).toContain(t.id);
    expect((await a.get(W('/email/threads?q=chocolate'))).body.threads.map((x) => x.id)).toContain(
      t.id,
    );
    await a.patch(W(`/email/threads/${t.id}`)).send({ folder: 'archive' });
    expect(
      (await a.get(W('/email/threads?folder=archive'))).body.threads.map((x) => x.id),
    ).toContain(t.id);
    const overview = (await a.get(W('/email'))).body;
    expect(overview.labels).toContain('Orders');
    expect(overview.plan.addresses).toBe(20);
  });

  it('AI drafts wait for approval, then send', async () => {
    const info = await db('email_addresses').where({ public_id: infoId }).first();
    await db('email_addresses').where({ id: info.id }).update({ ai_mode: 'approve' });
    await receiveEmail({
      provider: 'mock',
      providerId: null,
      envelopeTo: [`info@${DOMAIN}`],
      from: { address: 'bola@customer.example.net', name: 'Bola' },
      to: [{ address: `info@${DOMAIN}`, name: '' }],
      cc: [],
      replyTo: null,
      subject: 'Opening hours?',
      messageId: 'ai-1@customer.example.net',
      inReplyTo: null,
      references: [],
      date: new Date(),
      text: 'What time do you open on Sunday?',
      html: null,
      headers: {},
      attachments: [],
      spamScore: 0,
      auth: { spf: 'pass', dkim: 'pass', dmarc: 'pass' },
    });
    await runJobs();
    const r = await a.get(W('/email/threads?folder=approval'));
    const t = r.body.threads.find((x) => x.subject === 'Opening hours?');
    expect(t.needsApproval).toBe(true);
    const detail = await a.get(W(`/email/threads/${t.id}`));
    const draft = detail.body.messages.find((m) => m.status === 'pending_approval');
    expect(draft.aiGenerated).toBe(true);
    const before = sent.length;
    const ap = await a
      .post(W(`/email/messages/${draft.id}/approve`))
      .send({ html: '<p>We open at 10am on Sundays.</p>' });
    expect(ap.status).toBe(200);
    await runJobs();
    expect(sent.length).toBe(before + 1);
    expect(sent.at(-1).html).toContain('10am');
    await db('email_addresses').where({ id: info.id }).update({ ai_mode: 'off' });
  });

  it('suppresses bounced addresses and pauses sending on abuse', async () => {
    // Scope to this workspace: other test files leave sent emails in the shared DB.
    const em = await db('email_messages')
      .where({ workspace_id: owner.ws.id, direction: 'out', status: 'sent' })
      .whereNotNull('provider_id')
      .first();
    await recordDeliveryEvent({
      providerId: em.provider_id,
      type: 'bounce',
      recipient: 'ada@customer.example.net',
      detail: 'Mailbox does not exist',
    });
    expect((await db('email_messages').where({ id: em.id }).first()).status).toBe('bounced');
    const sup = (await a.get(W('/email/suppressions'))).body.suppressions;
    expect(sup.map((x) => x.address)).toContain('ada@customer.example.net');
    let r = await a.post(W('/email/send')).send({
      from: infoId,
      to: [{ address: 'ada@customer.example.net' }],
      subject: 'Hi',
      html: 'Hi',
    });
    expect(r.status).toBe(422);
    expect(r.body.error.code).toBe('EMAIL_SUPPRESSED');

    // Spammy content is held and the domain is paused for review.
    r = await a.post(W('/email/send')).send({
      from: infoId,
      to: [{ address: 'someone@else.example.net' }],
      subject: 'FREE MONEY!!! Act now, limited time, 100% guaranteed winner',
      html: '<p>Click here to claim your prize! Viagra casino bitcoin investment, risk-free, double your money, wire transfer now!!!</p>',
    });
    expect(r.status).toBe(422);
    expect(r.body.error.code).toBe('EMAIL_LOOKS_LIKE_SPAM');
    const d = (await a.get(W(`/email/domains/${domainId}`))).body.domain;
    expect(d.paused).toBe(true);
    expect(d.reviewStatus).toBe('pending');
    r = await a.post(W('/email/send')).send({
      from: infoId,
      to: [{ address: 'ok@else.example.net' }],
      subject: 'Hello',
      html: 'Hello',
    });
    expect(r.status).toBe(423);
  });

  it('accepts each mailbox provider’s other valid formats', () => {
    const ms = MAILBOX_PROVIDERS.microsoft.accept;
    const dkim = {
      purpose: 'dkim',
      type: 'CNAME',
      value: 'selector1-a-com._domainkey.acme.onmicrosoft.com',
    };
    // Microsoft's format for domains added since May 2025.
    expect(matches(dkim, 'selector1-a-com._domainkey.acme.n-v1.dkim.mail.microsoft.', ms)).toBe(
      true,
    );
    expect(matches(dkim, 'selector1-a-com._domainkey.acme.n-v1.dkim.mail.microsoft')).toBe(false);
    expect(matches(dkim, 'something.else.example', ms)).toBe(false);
    const mx = { purpose: 'mx', type: 'MX', value: 'a-com.mail.protection.outlook.com' };
    expect(matches(mx, '0 a-com.l-v1.mx.microsoft.', ms)).toBe(true);
    expect(matches(mx, '10 mx.evil.example', ms)).toBe(false);
    // Older Google Workspace MX set and other Zoho regions.
    const g = { purpose: 'mx', type: 'MX', value: 'smtp.google.com' };
    expect(matches(g, '5 alt1.aspmx.l.google.com.', MAILBOX_PROVIDERS.google.accept)).toBe(true);
    const z = { purpose: 'mx', type: 'MX', value: 'mx.zoho.com' };
    expect(matches(z, '10 mx.zoho.in', MAILBOX_PROVIDERS.zoho.accept)).toBe(true);
    expect(matches(z, '10 mx.zoho.in.evil.example', MAILBOX_PROVIDERS.zoho.accept)).toBe(false);
    // Microsoft values pasted from the admin centre replace the generated ones.
    const { values, errors } = cleanMailboxValues('microsoft', {
      mx: 'a-com.l-v1.mx.microsoft.',
      dkim1: 'selector1-a-com._domainkey.acme.n-v1.dkim.mail.microsoft',
      dkim2: 'not a value',
    });
    expect(errors).toEqual({ dkim2: expect.any(String) });
    const recs = MAILBOX_PROVIDERS.microsoft.records(values, 'a.com');
    expect(recs.find((r) => r.type === 'MX').value).toBe('a-com.l-v1.mx.microsoft');
    expect(recs.find((r) => r.host === 'selector1._domainkey').value).toBe(values.dkim1);
  });

  it('enforces plan limits for addresses and inbox options', async () => {
    const free = await makeUser({ name: 'Free Mail', plan: 'free' });
    const fa = await loginAs(free);
    const FW = (p) => `/api/w/${free.ws.public_id}${p}`;
    const r = await fa.post(FW('/email/domains')).send({ domain: 'free-mail.example.org' });
    expect(r.status).toBe(402);
    expect(r.body.error.code).toBe('PLAN_LIMIT');
    // A full mailbox provider (option C) doesn't use our addresses or sending.
    const d2 = await a.post(W('/email/domains')).send({ domain: 'crumbs-zoho.example.org' });
    expect(d2.status).toBe(201);
    const bad = await a
      .patch(W(`/email/domains/${d2.body.domain.id}`))
      .send({ mailboxValues: { verification: 'x' } });
    expect(bad.status).toBe(409);
    const c = await a.post(W(`/email/domains/${d2.body.domain.id}/option`)).send({
      option: 'mailbox',
      mailboxProvider: 'zoho',
      mailboxValues: { verification: 'zoho-verification=zb123.zmverify.zoho.com' },
    });
    expect(c.status).toBe(200);
    expect(c.body.domain.records.map((x) => x.value)).toEqual(
      expect.arrayContaining(['mx.zoho.com']),
    );
    const wrong = await a
      .patch(W(`/email/domains/${d2.body.domain.id}`))
      .send({ mailboxValues: { verification: 'nope' } });
    expect(wrong.status).toBe(422);
    // Zoho accounts in Europe get zoho.eu mail servers and SPF.
    const eu = await a.post(W(`/email/domains/${d2.body.domain.id}/option`)).send({
      option: 'mailbox',
      mailboxProvider: 'zoho',
      mailboxValues: { region: 'eu', verification: 'zoho-verification=zb1.zmverify.zoho.eu' },
    });
    expect(eu.status).toBe(200);
    const euRecs = eu.body.domain.records;
    expect(euRecs.filter((x) => x.type === 'MX').map((x) => x.value)).toEqual([
      'mx.zoho.eu',
      'mx2.zoho.eu',
      'mx3.zoho.eu',
    ]);
    expect(euRecs.find((x) => x.purpose === 'spf').value).toContain('include:zoho.eu');
    const badRegion = await a.post(W(`/email/domains/${d2.body.domain.id}/option`)).send({
      option: 'mailbox',
      mailboxProvider: 'zoho',
      mailboxValues: { region: 'mars' },
    });
    expect(badRegion.status).toBe(422);
    expect(badRegion.body.error.details.fields.region).toBeTruthy();
    // Hostinger signs with fixed CNAME DKIM records: nothing to paste.
    const h = await a.post(W(`/email/domains/${d2.body.domain.id}/option`)).send({
      option: 'mailbox',
      mailboxProvider: 'hostinger',
    });
    expect(h.status).toBe(200);
    expect(h.body.domain.records.filter((x) => x.purpose === 'dkim')).toEqual(
      ['a', 'b', 'c'].map((s) =>
        expect.objectContaining({
          type: 'CNAME',
          host: `hostingermail-${s}._domainkey`,
          value: `hostingermail-${s}.dkim.mail.hostinger.com`,
        }),
      ),
    );
    // Domain limit (growth: 2).
    expect((await a.post(W('/email/domains')).send({ domain: 'third.example.org' })).status).toBe(
      402,
    );
  });

  it('lets staff review paused domains and see the waitlist', async () => {
    await a.post(W('/email/waitlist')).send({ provider: 'google', note: 'Need 3 Workspace seats' });
    const staff = await makeUser({ platformRole: 'admin', workspace: false, twoFactor: true });
    const s = await loginAs(staff);
    let r = await s.get('/api/admin/email');
    expect(r.status).toBe(200);
    const q = r.body.queue.find((x) => x.id === domainId);
    expect(q.status).toBe('pending');
    expect(q.reason).toMatch(/spam/);
    expect(r.body.waitlist.some((w) => w.note?.includes('3 Workspace seats'))).toBe(true);
    // The Brevo events URL works as given and refuses any other token.
    const brevo = new URL(r.body.brevoEventsUrl).pathname;
    const app = await getApp();
    const ev = { event: 'delivered', 'message-id': 'nope', email: 'x@example.com' };
    expect(
      (await request(app).post(brevo).set('content-type', 'application/json').send(ev)).status,
    ).toBe(200);
    expect(
      (
        await request(app)
          .post(brevo.replace(/[^/]+$/, 'x'.repeat(32)))
          .set('content-type', 'application/json')
          .send(ev)
      ).status,
    ).toBe(401);
    r = await s
      .post(`/api/admin/email/domains/${domainId}/review`)
      .send({ action: 'clear', note: 'False alarm' });
    expect(r.status).toBe(200);
    const d = (await a.get(W(`/email/domains/${domainId}`))).body.domain;
    expect(d.paused).toBe(false);
    expect(d.reviewStatus).toBe('cleared');
    expect((await s.post('/api/admin/email/providers/mock/test')).body.ok).toBe(true);
    expect((await a.get('/api/admin/email')).status).toBe(403);
  });
});
