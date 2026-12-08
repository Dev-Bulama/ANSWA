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

  it('explains connection problems in plain words', () => {
    const cfg = { username: 'a@b.c', smtpHost: 'smtp.x.com', imapHost: 'imap.x.com' };
    expect(explain({ kind: 'host', server: 'imap' }, cfg)).toMatch(
      /couldn’t find the mail server imap\.x\.com/,
    );
    expect(explain({ kind: 'private', server: 'smtp' }, cfg)).toMatch(/private network/);
    expect(explain({ kind: 'port' }, cfg)).toMatch(/465 or 587/);
  });
});
