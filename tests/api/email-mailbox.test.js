/** D-104: connect an existing mailbox (Hostinger etc.) over SMTP/IMAP on a mailbox-provider domain. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeUser, loginAs, db, drainJobs } from '../helpers/index.js';
import { setDnsLookup, RESOLVERS } from '../../src/adapters/dns/index.js';
import { setMailboxConnector } from '../../src/adapters/mail/connected.js';
import { pollConnection, explain, resetMailboxChecks } from '../../src/modules/email/connected.js';

const DOMAIN = 'zatai-like-mailbox.example.org';

/** A fake mail server: one mailbox, a password, an inbox with UIDs. */
const server = {
  password: 'right-pass',
  uidValidity: 7,
  inbox: [],
  sent: [],
  saved: [],
  configs: [],
};
function fakeConnector(cfg) {
  server.configs.push(cfg);
  const login = () => {
    if (cfg.password !== server.password) {
      const e = new Error('535 5.7.8 Authentication failed');
      e.kind = 'auth';
      e.server = 'smtp';
      throw e;
    }
  };
  return {
    async verify() {
      login();
      return { uidValidity: server.uidValidity, uidNext: server.inbox.length + 1 };
    },
    async send(msg) {
      login();
      server.sent.push(msg);
      return { id: msg.headers?.['Message-ID'] ?? 'x', raw: Buffer.from('raw') };
    },
    async appendSent(raw) {
      server.saved.push(raw);
      return true;
    },
    async fetchNew({ uidValidity, lastUid }) {
      if (server.reset) {
        const e = new Error('read ECONNRESET');
        e.kind = 'unreachable';
        e.server = 'imap';
        throw e;
      }
      login();
      if (uidValidity !== server.uidValidity)
        return { uidValidity: server.uidValidity, lastUid: server.inbox.length, messages: [] };
      const messages = server.inbox
        .map((raw, i) => ({ uid: i + 1, raw: Buffer.from(raw) }))
        .filter((m) => m.uid > lastUid);
      return { uidValidity: server.uidValidity, lastUid, messages };
    },
  };
}

const mime = (n, to) =>
  [
    'From: Ada Obi <ada@customer.example.net>',
    `To: ${to}`,
    `Subject: Order question ${n}`,
    `Message-ID: <imap-${n}@customer.example.net>`,
    'Date: Tue, 08 Dec 2026 09:00:00 +0000',
    'Content-Type: text/plain; charset=utf-8',
    '',
    `Hello, question number ${n}.`,
  ].join('\r\n');

describe('connected mailboxes (D-104)', () => {
  let owner;
  let a;
  let domainId;
  const W = (p) => `/api/w/${owner.ws.public_id}${p}`;
  const runJobs = async () => {
    await db('jobs')
      .where({ status: 'pending' })
      .update({ run_at: new Date(Date.now() - 1000) });
    await drainJobs();
  };

  beforeAll(async () => {
    setDnsLookup(async () => RESOLVERS.map((s) => ({ server: s, answers: [] })));
    setMailboxConnector(fakeConnector);
    owner = await makeUser({ name: 'Zatai Like', plan: 'pro' });
    a = await loginAs(owner);
    const created = await a.post(W('/email/domains')).send({ domain: DOMAIN });
    domainId = created.body.domain.id;
    await a
      .post(W(`/email/domains/${domainId}/option`))
      .send({ option: 'mailbox', mailboxProvider: 'hostinger' })
      .expect(200);
  });

  afterAll(() => {
    setDnsLookup();
    setMailboxConnector();
  });

  it('offers the provider’s servers and refuses a wrong password in plain words', async () => {
    const o = await a.get(W('/email'));
    const h = o.body.mailboxProviders.find((p) => p.key === 'hostinger');
    expect(h.servers).toMatchObject({ smtpHost: 'smtp.hostinger.com', imapPort: 993 });
    const bad = await a
      .post(W(`/email/domains/${domainId}/mailboxes`))
      .send({ localPart: 'info', password: 'wrong' });
    expect(bad.status).toBe(422);
    expect(bad.body.error.code).toBe('MAILBOX_LOGIN_FAILED');
    expect(bad.body.error.message).toMatch(/rejected the login for info@/);
    expect(bad.body.error.details.fields.password).toBeTruthy();
    // Nothing half-made.
    const addrs = await db('email_addresses').where({ workspace_id: owner.ws.id });
    expect(addrs).toEqual([]);
  });

  it('connects, then sends through the mailbox’s own server', async () => {
    server.inbox.push(mime(0, `info@${DOMAIN}`)); // already there: not imported
    const r = await a
      .post(W(`/email/domains/${domainId}/mailboxes`))
      .send({ localPart: 'Info', password: 'right-pass', displayName: 'Zatai' });
    expect(r.status).toBe(201);
    expect(r.body.address).toMatchObject({
      address: `info@${DOMAIN}`,
      isDefault: true,
      mailbox: { status: 'active', smtpHost: 'smtp.hostinger.com', imapHost: 'imap.hostinger.com' },
    });
    expect(JSON.stringify(r.body)).not.toContain('right-pass');
    const row = await db('email_mailbox_connections')
      .where({ email: `info@${DOMAIN}` })
      .first();
    expect(row.password_enc.toString()).not.toContain('right-pass');
    expect(server.configs.at(-1)).toMatchObject({ username: `info@${DOMAIN}`, smtpPort: 465 });

    // It shows up as a From address, and sending goes through SMTP (no platform provider involved).
    const s = await a.post(W('/email/send')).send({
      from: r.body.address.id,
      to: [{ address: 'buyer@customer.example.net' }],
      subject: 'Your order',
      html: '<p>On its way.</p>',
    });
    expect(s.status).toBe(201);
    await runJobs();
    expect(server.sent.at(-1)).toMatchObject({
      from: { address: `info@${DOMAIN}`, name: 'Zatai' },
      subject: 'Your order',
    });
    const em = await db('email_messages').where({ public_id: s.body.email.id }).first();
    expect(em.status).toBe('sent');
  });

  it('picks up new mail from IMAP into the inbox, once', async () => {
    server.inbox.push(mime(1, `info@${DOMAIN}`), mime(2, `info@${DOMAIN}`));
    const conn = await db('email_mailbox_connections')
      .where({ email: `info@${DOMAIN}` })
      .first();
    expect(await pollConnection(conn)).toEqual({ received: 2 });
    const again = await db('email_mailbox_connections').where({ id: conn.id }).first();
    expect(Number(again.last_uid)).toBe(3);
    expect(await pollConnection(again)).toEqual({ received: 0 });
    const t = await a.get(W('/email/threads'));
    const subjects = t.body.threads.map((x) => x.subject);
    expect(subjects).toEqual(expect.arrayContaining(['Order question 1', 'Order question 2']));
    expect(subjects).not.toContain('Order question 0');
    const log = await db('email_inbound_log').where({ provider: 'imap' }).orderBy('id', 'desc');
    expect(log[0]).toMatchObject({ result: 'received', sender: 'ada@customer.example.net' });
  });

  it('marks the connection broken when the password changes, and recovers on reconnect', async () => {
    server.password = 'new-pass';
    const conn = await db('email_mailbox_connections')
      .where({ email: `info@${DOMAIN}` })
      .first();
    const r = await pollConnection(conn);
    expect(r.error).toMatch(/rejected the login/);
    const broken = await db('email_mailbox_connections').where({ id: conn.id }).first();
    expect(broken.status).toBe('error');
    const note = await db('notifications')
      .where({ workspace_id: owner.ws.id })
      .where('title', 'like', 'We can’t read%')
      .first();
    expect(note).toBeTruthy();
    const re = await a
      .post(W(`/email/domains/${domainId}/mailboxes`))
      .send({ localPart: 'info', password: 'new-pass' });
    expect(re.status).toBe(201);
    const fixed = await db('email_mailbox_connections').where({ id: conn.id }).first();
    expect(fixed.status).toBe('active');
    expect(Number(fixed.last_uid)).toBe(3); // kept its place
  });

  it('rides out a dropped connection and only reports a lasting one (D-153)', async () => {
    const notes = () =>
      db('notifications')
        .where({ workspace_id: owner.ws.id })
        .where('title', 'like', 'We can’t read%')
        .count({ n: '*' })
        .first()
        .then((r) => Number(r.n));
    const before = await notes();
    const row = () =>
      db('email_mailbox_connections')
        .where({ email: `info@${DOMAIN}` })
        .first();
    server.reset = true;
    const r = await pollConnection(await row());
    expect(r).toMatchObject({ temporary: true, error: expect.stringMatching(/ECONNRESET/) });
    let conn = await row();
    expect(conn.status).toBe('active');
    expect(conn.failing_since).toBeTruthy();
    expect(await notes()).toBe(before);
    // Still failing half an hour later: now it's real.
    await db('email_mailbox_connections')
      .where({ id: conn.id })
      .update({ failing_since: new Date(Date.now() - 31 * 60_000) });
    await pollConnection(await row());
    conn = await row();
    expect(conn.status).toBe('error');
    expect(await notes()).toBe(before + 1);
    server.reset = false;
    expect(await pollConnection(await row())).toEqual({ received: 0 });
    conn = await row();
    expect(conn).toMatchObject({ status: 'active', failing_since: null, last_error: null });
  });

  it('checks for new mail while the inbox is open, and can turn on AI replies', async () => {
    const re = await a
      .post(W(`/email/domains/${domainId}/mailboxes`))
      .send({ localPart: 'info', aiMode: 'auto' });
    expect(re.status).toBe(201);
    expect(re.body.address.aiMode).toBe('auto');
    server.inbox.push(mime(7, `info@${DOMAIN}`));
    resetMailboxChecks();
    await a.get(W('/email/threads')).expect(200);
    await new Promise((r) => setTimeout(r, 50));
    const job = await db('jobs')
      .where({ name: 'email.mailboxes.poll', workspace_id: owner.ws.id })
      .orderBy('id', 'desc')
      .first();
    expect(typeof job.payload === 'string' ? JSON.parse(job.payload) : job.payload).toEqual({
      workspaceId: owner.ws.id,
    });
    // Checked a moment ago: the on-demand job waits 15 s between checks of the same mailbox.
    await db('email_mailbox_connections')
      .where({ email: `info@${DOMAIN}` })
      .update({ last_polled_at: new Date(Date.now() - 20_000) });
    await runJobs();
    const t = await a.get(W('/email/threads'));
    expect(t.body.threads.map((x) => x.subject)).toContain('Order question 7');
    const ai = await db('jobs')
      .where({ name: 'email.ai_reply', workspace_id: owner.ws.id })
      .first();
    expect(ai).toBeTruthy();
    // The AI reply job ran: a reply (sent or waiting for approval) is on the thread.
    const th = await db('email_threads')
      .where({ workspace_id: owner.ws.id, subject: 'Order question 7' })
      .first();
    const draft = await db('email_messages')
      .where({ thread_id: th.id, direction: 'out', ai_generated: true })
      .first();
    expect(draft).toBeTruthy();
    // …and the email shows in the unified inbox on the domain's Email channel.
    expect(th.conversation_id).toBeTruthy();
    const msgs = await db('messages').where({ conversation_id: th.conversation_id });
    expect(msgs.map((m) => m.body).join(' ')).toContain('question number 7');
    const ch = await db('channels').where({ workspace_id: owner.ws.id, type: 'email' }).first();
    expect(ch).toMatchObject({ external_id: DOMAIN, status: 'active' });
    // A second page view right away doesn't queue another check.
    const before = await db('jobs').where({ name: 'email.mailboxes.poll' }).count({ n: '*' });
    await a.get(W('/email/threads')).expect(200);
    const after = await db('jobs').where({ name: 'email.mailboxes.poll' }).count({ n: '*' });
    expect(after[0].n).toBe(before[0].n);
  });

  it('lets the Growth Agent use the connected address', async () => {
    const g = await a.get(W('/growth'));
    expect(g.body.addresses.find((x) => x.address === `info@${DOMAIN}`).ready).toBe(true);
  });

  it('end to end: the Growth Agent writes through the mailbox, and a reply over IMAP stops it', async () => {
    const info = (await a.get(W('/growth'))).body.addresses.find(
      (x) => x.address === `info@${DOMAIN}`,
    );
    const put = await a.put(W('/growth')).send({
      offer: 'An AI assistant that answers your customers on WhatsApp and your website.',
      link: 'https://zatai-like.example/start',
      categories: ['restaurant'],
      places: ['Ikeja, Lagos'],
      senderName: 'Bulama from Zatai',
      addressId: info.id,
      approval: false,
    });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    expect(put.body.agent.missing).toEqual([]);
    expect(put.body.sending).toMatchObject({ timezone: expect.any(String) });

    const add = await a
      .post(W('/growth/prospects'))
      .send({ text: 'Tuja <tuja@friend.example.net>' });
    expect(add.status, JSON.stringify(add.body)).toBe(201);
    await runJobs(); // qualify
    const before = (await a.get(W('/growth'))).body.queue;
    expect(before).toMatchObject({ ready: expect.any(Number), left: expect.any(Number) });
    expect(before.ready).toBeGreaterThanOrEqual(1);
    // Outside business hours too: "Send now" writes to everyone due.
    const sentBefore = server.sent.length;
    // A failed place search earlier is not a sending error.
    await db('growth_agents').where({ workspace_id: owner.ws.id }).update({
      last_error: 'Couldn’t search Texas right now (the free map service is busy (504)).',
    });
    const now = await a.post(W('/growth/send-now'));
    expect(now.status, JSON.stringify(now.body)).toBe(200);
    expect(now.body.error).toBeNull();
    expect(now.body.result.sent).toBeGreaterThanOrEqual(1);
    await runJobs(); // email.send → SMTP of the connected mailbox
    const out = server.sent.slice(sentBefore).find((m) => JSON.stringify(m.to).includes('tuja@'));
    expect(out, JSON.stringify(server.sent.slice(sentBefore))).toBeTruthy();
    expect(out.from).toMatchObject({ address: `info@${DOMAIN}` });
    expect(out.text ?? '').toMatch(/^Hi Tuja,/);
    expect(out.text ?? '').toMatch(/\/g\/[^/\s]+\/unsubscribe/);
    expect(out.headers?.['List-Unsubscribe'] ?? out.listUnsubscribe ?? 'x').toBeTruthy();
    // A copy went to the mailbox's Sent folder.
    expect(server.saved.length).toBeGreaterThan(0);

    const p = await db('growth_prospects')
      .where({ workspace_id: owner.ws.id, email: 'tuja@friend.example.net' })
      .first();
    expect(p).toMatchObject({ status: 'contacting', step: 1 });
    const gm = await db('growth_messages').where({ prospect_id: p.id }).first();
    expect(gm).toMatchObject({ status: 'sent' });
    const em = await db('email_messages').where({ id: gm.email_message_id }).first();
    expect(em.status).toBe('sent');

    // Tuja replies from their own inbox; it arrives over IMAP and the agent stops writing to them.
    server.inbox.push(
      [
        'From: Tuja <tuja@friend.example.net>',
        `To: info@${DOMAIN}`,
        `Subject: Re: ${em.subject}`,
        'Message-ID: <reply-1@friend.example.net>',
        `In-Reply-To: <${em.message_id_header}>`,
        `References: <${em.message_id_header}>`,
        'Date: Tue, 08 Dec 2026 10:00:00 +0000',
        'Content-Type: text/plain; charset=utf-8',
        '',
        'Sounds interesting, tell me more.',
      ].join('\r\n'),
    );
    const conn = await db('email_mailbox_connections')
      .where({ email: `info@${DOMAIN}` })
      .first();
    await pollConnection(conn);
    await runJobs();
    const after = await db('growth_prospects').where({ id: p.id }).first();
    expect(after.status).toBe('replied');
    expect(after.next_send_at).toBeNull();
    expect((await a.get(W('/growth'))).body.stats.responded).toBeGreaterThanOrEqual(1);
    // The series waits for the conversation; the agent (not the mailbox's FAQ bot) handles the answer,
    // and without a usable AI answer it asks the team to reply.
    expect(new Date(after.nurture_next_at).getTime()).toBeGreaterThan(Date.now() + 40 * 3_600_000);
    expect(
      await db('email_messages')
        .where({ thread_id: p.thread_id, direction: 'out', ai_generated: true })
        .whereNot('id', em.id)
        .first(),
    ).toBeUndefined();
    expect(
      await db('notifications')
        .where({ user_id: owner.user.id, type: 'growth_lead' })
        .where('title', 'like', '%replied: answer them%')
        .first(),
    ).toBeTruthy();

    // "No thanks" is respected: no more follow-ups.
    server.inbox.push(
      [
        'From: Tuja <tuja@friend.example.net>',
        `To: info@${DOMAIN}`,
        `Subject: Re: ${em.subject}`,
        'Message-ID: <reply-2@friend.example.net>',
        `In-Reply-To: <${em.message_id_header}>`,
        'Date: Tue, 08 Dec 2026 11:00:00 +0000',
        'Content-Type: text/plain; charset=utf-8',
        '',
        'Actually, no thanks. Not interested right now.',
      ].join('\r\n'),
    );
    await pollConnection(conn);
    await runJobs();
    expect(await db('growth_prospects').where({ id: p.id }).first()).toMatchObject({
      status: 'replied',
      nurture_next_at: null,
      skip_reason: 'Said they are not interested',
    });
  });

  it('follows the mail host’s own spam decision (cPanel scores are tenths)', async () => {
    const withHeaders = (n, extra) =>
      mime(n, `info@${DOMAIN}`).replace('Content-Type:', `${extra.join('\r\n')}\r\nContent-Type:`);
    server.inbox.push(
      // A clean message as cPanel/Exim marks it: X-Spam-Score 25 means 2.5.
      withHeaders(60, ['X-Spam-Status: No, score=2.5', 'X-Spam-Score: 25', 'X-Spam-Bar: ++']),
      // Only the tenths header (no X-Spam-Status): still 2.5, still clean.
      withHeaders(61, ['X-Spam-Score: 42', 'X-Spam-Bar: ++++']),
      // The host flagged it.
      withHeaders(62, ['X-Spam-Flag: YES', 'X-Spam-Status: Yes, score=9.1']),
    );
    const conn = await db('email_mailbox_connections')
      .where({ email: `info@${DOMAIN}` })
      .first();
    expect(await pollConnection(conn)).toEqual({ received: 3 });
    const folder = async (n) =>
      (
        await db('email_threads')
          .where({ subject: `Order question ${n}` })
          .first()
      ).folder;
    expect(await folder(60)).toBe('inbox');
    expect(await folder(61)).toBe('inbox');
    expect(await folder(62)).toBe('spam');
  });

  it('only works on mailbox-provider domains, and removing it stops reading', async () => {
    const other = await a.post(W('/email/domains')).send({ domain: `inbox.${DOMAIN}` });
    const r = await a
      .post(W(`/email/domains/${other.body.domain.id}/mailboxes`))
      .send({ localPart: 'x', password: 'right-pass' });
    expect(r.status).toBe(409);
    const addr = await db('email_addresses')
      .where({ workspace_id: owner.ws.id, local_part: 'info' })
      .first();
    await a.delete(W(`/email/addresses/${addr.public_id}`)).expect(200);
    expect(await db('email_mailbox_connections').where({ address_id: addr.id })).toEqual([]);
  });

  it('any host (cPanel, Namecheap, others): detected from MX, no DNS changes, the login makes it ready', async () => {
    const host = `shop.${DOMAIN}`;
    // Mail for this domain lives at a cPanel host today.
    setDnsLookup(async (type, name) =>
      RESOLVERS.map((srv) => ({
        server: srv,
        answers: type === 'MX' && name === host ? [`0 mail.${host}`] : [],
      })),
    );
    const created = await a.post(W('/email/domains')).send({ domain: host });
    const id = created.body.domain.id;
    const det = await a.get(W(`/email/domains/${id}/mailbox-detect`));
    expect(det.status).toBe(200);
    expect(det.body).toMatchObject({
      provider: 'cpanel',
      mx: [`mail.${host}`],
      servers: { smtpHost: `mail.${host}`, imapHost: `mail.${host}`, smtpPort: 465, imapPort: 993 },
    });
    const o = await a.get(W('/email'));
    for (const key of ['namecheap', 'cpanel', 'other'])
      expect(o.body.mailboxProviders.find((p) => p.key === key)).toMatchObject({ keepDns: true });

    const opt = await a
      .post(W(`/email/domains/${id}/option`))
      .send({ option: 'mailbox', mailboxProvider: 'cpanel' });
    expect(opt.status, JSON.stringify(opt.body)).toBe(200);
    expect(opt.body.domain).toMatchObject({
      keepDns: true,
      mailboxServers: { smtpHost: `mail.${host}` },
    });
    // Nothing to add in DNS: not even the ownership record.
    expect(opt.body.domain.records ?? []).toEqual([]);
    expect(
      await db('email_dns_records').where({
        domain_id: (await db('email_domains').where({ public_id: id }).first()).id,
      }),
    ).toEqual([]);

    // Connecting a mailbox uses mail.<domain> and proves the domain: it's ready straight away.
    server.configs.length = 0;
    const r = await a
      .post(W(`/email/domains/${id}/mailboxes`))
      .send({ localPart: 'sales', password: server.password });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(server.configs.at(-1)).toMatchObject({
      smtpHost: `mail.${host}`,
      imapHost: `mail.${host}`,
      smtpPort: 465,
      imapPort: 993,
    });
    const row = await db('email_domains').where({ public_id: id }).first();
    expect(row.ownership_verified_at).toBeTruthy();
    expect(row.dns_ok_at).toBeTruthy();
    expect(row.status).toBe('active');
    // A later DNS check doesn't undo it.
    await a.post(W(`/email/domains/${id}/check`)).expect(200);
    expect((await db('email_domains').where({ public_id: id }).first()).status).toBe('active');

    // "Check now" brings new mail in straight away, and says what's wrong when it can't.
    server.inbox.push(mime(50, `sales@${host}`));
    const chk = await a.post(W(`/email/addresses/${r.body.address.id}/mailbox/check`));
    expect(chk.status, JSON.stringify(chk.body)).toBe(200);
    expect(chk.body).toEqual({ received: 1, error: null });
    expect(await db('email_threads').where({ subject: 'Order question 50' }).first()).toBeTruthy();
    const pw = server.password;
    server.password = 'changed-at-host';
    const bad = await a.post(W(`/email/addresses/${r.body.address.id}/mailbox/check`));
    expect(bad.body.received).toBe(0);
    expect(bad.body.error).toMatch(/password/i);
    server.password = pw;

    // Namecheap Private Email is recognised from its MX and gets its own servers.
    setDnsLookup(async (type, name) =>
      RESOLVERS.map((srv) => ({
        server: srv,
        answers:
          type === 'MX' && name === host
            ? ['10 mx1.privateemail.com', '10 mx2.privateemail.com']
            : [],
      })),
    );
    const nc = await a.get(W(`/email/domains/${id}/mailbox-detect`));
    expect(nc.body).toMatchObject({
      provider: 'namecheap',
      servers: { smtpHost: 'mail.privateemail.com', imapHost: 'mail.privateemail.com' },
    });
    setDnsLookup(async () => RESOLVERS.map((srv) => ({ server: srv, answers: [] })));
    expect((await a.get(W(`/email/domains/${id}/mailbox-detect`))).body).toMatchObject({
      provider: null,
      mx: [],
    });
    // "Another provider": the owner types the servers.
    const other = await a.post(W('/email/domains')).send({ domain: `other.${DOMAIN}` });
    await a
      .post(W(`/email/domains/${other.body.domain.id}/option`))
      .send({ option: 'mailbox', mailboxProvider: 'other' })
      .expect(200);
    const miss = await a
      .post(W(`/email/domains/${other.body.domain.id}/mailboxes`))
      .send({ localPart: 'hello', password: server.password });
    expect(miss.status).toBe(422);
    expect(miss.body.error.details.fields).toMatchObject({
      smtpHost: expect.any(String),
      imapHost: expect.any(String),
    });
    const ok = await a.post(W(`/email/domains/${other.body.domain.id}/mailboxes`)).send({
      localPart: 'hello',
      password: server.password,
      smtpHost: 'smtp.somehost.example',
      smtpPort: 587,
      imapHost: 'imap.somehost.example',
      imapPort: 993,
    });
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
  });

  it('explains connection problems in plain words', () => {
    const cfg = { username: 'a@b.c', smtpHost: 'smtp.x.com', imapHost: 'imap.x.com' };
    expect(explain({ kind: 'host', server: 'imap' }, cfg)).toMatch(
      /couldn’t find the mail server imap\.x\.com/,
    );
    expect(explain({ kind: 'private', server: 'smtp' }, cfg)).toMatch(/private network/);
    expect(explain({ kind: 'port' }, cfg)).toMatch(/465 or 587/);
    expect(explain({ kind: 'cert', server: 'imap' }, cfg)).toMatch(
      /certificate is for a different name/,
    );
    // Google / Microsoft refuse the normal password over IMAP/SMTP: say what they need.
    const g = { username: 'victoria@x.ca', smtpHost: 'smtp.gmail.com', imapHost: 'imap.gmail.com' };
    expect(explain({ kind: 'auth', server: 'smtp' }, g)).toMatch(/^Google rejected.*app password/);
    const m = {
      username: 'a@x.ca',
      smtpHost: 'smtp.office365.com',
      imapHost: 'outlook.office365.com',
    };
    expect(explain({ kind: 'auth', server: 'imap' }, m)).toMatch(/Authenticated SMTP/);
    expect(explain({ kind: 'auth', server: 'imap' }, cfg)).toMatch(/the one you use for webmail/);
  });
});
