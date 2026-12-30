/**
 * D-215: consent on contact import, Bulk email, campaign emails from the business's own domain, the
 * monthly campaign email allowance, and real email results (bounces, complaints, opens, auto-pause).
 */
import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { makeUser, loginAs, getApp, db, drainJobs } from '../helpers/index.js';
import { newPublicId } from '../../src/lib/ids.js';
import { monthKey } from '../../src/modules/billing/limits.js';
import {
  campaignSender,
  checkHealth,
  parsePlatformEvents,
  recordCampaignEvent,
} from '../../src/modules/campaigns/email.js';
import { recordDeliveryEvent } from '../../src/modules/email/deliverability.js';
import { platformEventsToken } from '../../src/modules/email/webhooks.js';

const DAY = 86_400_000;

async function runJobs(rounds = 3) {
  for (let i = 0; i < rounds; i++) {
    await db('jobs')
      .where({ status: 'pending' })
      .update({ run_at: new Date(Date.now() - 1000) });
    await drainJobs();
  }
}

const setUsed = async (wsId, value) => {
  await db.raw(
    'INSERT INTO usage_counters (workspace_id, period, metric, value) VALUES (?,?,?,?) ON DUPLICATE KEY UPDATE value = VALUES(value)',
    [wsId, monthKey(), 'campaign_emails', value],
  );
};

describe('platform delivery events parser', () => {
  it('reads Resend, Mailgun, Postmark, Brevo and SES events', () => {
    expect(
      parsePlatformEvents({
        type: 'email.bounced',
        data: { email_id: 'r1', to: ['a@x.example'], bounce: { message: 'No such user' } },
      }),
    ).toEqual([
      { providerId: 'r1', type: 'bounce', recipient: 'a@x.example', detail: 'No such user' },
    ]);
    expect(
      parsePlatformEvents({
        'event-data': {
          event: 'failed',
          severity: 'permanent',
          recipient: 'b@x.example',
          message: { headers: { 'message-id': 'm1@mg' } },
        },
      })[0],
    ).toMatchObject({ providerId: 'm1@mg', type: 'bounce' });
    expect(
      parsePlatformEvents({ 'event-data': { event: 'failed', severity: 'temporary' } }),
    ).toEqual([]);
    expect(
      parsePlatformEvents({ RecordType: 'SpamComplaint', MessageID: 'p1', Email: 'c@x.example' }),
    ).toEqual([{ providerId: 'p1', type: 'complaint', recipient: 'c@x.example' }]);
    expect(
      parsePlatformEvents({ event: 'hard_bounce', 'message-id': '<b1>', email: 'd@x.example' })[0],
    ).toMatchObject({ type: 'bounce', providerId: '<b1>' });
    const ses = parsePlatformEvents({
      Type: 'Notification',
      Message: JSON.stringify({
        notificationType: 'Bounce',
        mail: { messageId: 's1' },
        bounce: { bounceType: 'Permanent', bouncedRecipients: [{ emailAddress: 'e@x.example' }] },
      }),
    });
    expect(ses).toEqual([
      { providerId: 's1', type: 'bounce', recipient: 'e@x.example', detail: null },
    ]);
  });
});

describe('bulk email and campaign email results (D-215)', () => {
  let owner;
  let a;
  let pub;
  const W = (p) => `/api/w/${owner.ws.public_id}${p}`;

  beforeAll(async () => {
    owner = await makeUser({ name: 'Mail Shop', plan: 'growth' });
    a = await loginAs(owner);
    pub = request(await getApp());
    await a.patch(W('/receptionist/compliance')).send({ quietHours: { enabled: false } });
  });
  afterAll(async () => {
    await db('usage_counters').where({ workspace_id: owner.ws.id }).delete();
  });

  it('records consent on contact import only when the business confirms it', async () => {
    const csv = 'name,email\nImported One,imp1@mail.example\nImported Two,imp2@mail.example\n';
    const mapping = { name: 'name', email: 'email' };
    const plain = await a.post(W('/contacts/import')).send({ csv, mapping });
    expect(plain.status).toBe(200);
    expect(plain.body).toMatchObject({ created: 2, consented: 0 });
    const c1 = (
      await a.post(W('/campaigns')).send({
        name: 'To imports',
        channelType: 'email',
        audience: { filters: { hasEmail: true } },
        variants: [{ key: 'A', subject: 'Hi', body: 'Hi' }],
      })
    ).body.campaign;
    expect((await a.post(W(`/campaigns/${c1.id}/preview`))).body.preview.eligible).toBe(0);
    const yes = await a.post(W('/contacts/import')).send({ csv, mapping, consent: true });
    expect(yes.body).toMatchObject({ updated: 2, consented: 2 });
    expect((await a.post(W(`/campaigns/${c1.id}/preview`))).body.preview.eligible).toBe(2);
    // A later import never overrules an unsubscribe.
    const contact = await db('contacts')
      .where({ workspace_id: owner.ws.id, email: 'imp2@mail.example' })
      .first();
    await db('consents').insert({
      workspace_id: owner.ws.id,
      contact_id: contact.id,
      channel: 'email',
      purpose: 'marketing',
      status: 'revoked',
      source: 'test',
    });
    const again = await a.post(W('/contacts/import')).send({ csv, mapping, consent: true });
    expect(again.body.consented).toBe(0);
    expect((await a.post(W(`/campaigns/${c1.id}/preview`))).body.preview.eligible).toBe(1);
    await a.delete(W(`/campaigns/${c1.id}`));
  });

  let campaignId;
  it('checks and sends a bulk email to pasted addresses, with allowance and sender info', async () => {
    const info = (await a.get(W('/email/bulk/info'))).body;
    expect(info.allowance).toMatchObject({ limit: 10000, used: 0, left: 10000 });
    expect(info.sender.own).toBe(false);
    const emails =
      'email,name\nbulk1@mail.example,Ngozi\nBULK2@mail.example,Tunde\nnot-an-email\nbulk1@mail.example,Dup\nimp2@mail.example,Revoked';
    const body = {
      audience: 'emails',
      emails,
      subject: 'January offers for {{first_name}}',
      message: 'Hello {{first_name}},\n\nSee https://shop.example/jan',
    };
    const dry = await a.post(W('/email/bulk')).send({ ...body, dryRun: true });
    expect(dry.status).toBe(200);
    expect(dry.body).toMatchObject({ recipients: 2, invalidCount: 1, enough: true });
    expect(dry.body.excluded).toEqual({ 'Unsubscribed from your emails': 1 });
    const noConsent = await a.post(W('/email/bulk')).send(body);
    expect(noConsent.status).toBe(422);
    expect(noConsent.body.error.details.fields.consent).toBeTruthy();
    const sent = await a.post(W('/email/bulk')).send({ ...body, consent: true, name: 'Jan' });
    expect(sent.status).toBe(201);
    expect(sent.body.preparing).toBe(true);
    campaignId = sent.body.campaign.id;
    await runJobs(4);
    const c = (await a.get(W(`/campaigns/${campaignId}`))).body.campaign;
    expect(c.status).toBe('sent');
    expect(c.stats).toMatchObject({ recipients: 3, sent: 2, delivered: 2, skipped: 1 });
    expect(c.sentFrom).toBeTruthy();
    const rows = await db('campaign_recipients')
      .join('campaigns', 'campaigns.id', 'campaign_recipients.campaign_id')
      .where('campaigns.public_id', campaignId)
      .whereNotNull('campaign_recipients.sent_at')
      .select('campaign_recipients.*');
    expect(rows.every((r) => r.provider_id && r.status === 'sent')).toBe(true);
    const log = await db('email_logs')
      .where({ template: 'campaign', to_email: 'bulk1@mail.example' })
      .first();
    expect(log.subject).toBe('January offers for Ngozi');
    expect(log.preview_html).toMatch(/\/r\/[A-Za-z0-9_-]{16}\/o\.gif/);
    expect((await a.get(W('/email/bulk/info'))).body.allowance.used).toBe(2);
    // The new contacts are tagged and carry email consent.
    const tagged = await db('contacts')
      .where({ workspace_id: owner.ws.id, source: 'bulk_email' })
      .pluck('email');
    expect(tagged.sort()).toEqual(['bulk1@mail.example', 'bulk2@mail.example']);

    // Open pixel marks the first recipient read.
    const r1 = rows.find((r) => r.address === 'bulk1@mail.example');
    const px = await pub.get(`/r/${r1.token}/o.gif`);
    expect(px.status).toBe(200);
    expect(px.headers['content-type']).toMatch(/image\/gif/);
    let st = (await a.get(W(`/campaigns/${campaignId}`))).body.campaign.stats;
    expect(st.read).toBe(1);
    expect(st.openRate).toBe(50);

    // Bounce through the platform events webhook: recipient bounced, address suppressed.
    const r2 = rows.find((r) => r.address === 'bulk2@mail.example');
    const bad = await pub
      .post('/webhooks/email/events/platform/wrong')
      .set('content-type', 'application/json')
      .send(JSON.stringify({ type: 'email.bounced', data: { email_id: r2.provider_id } }));
    expect(bad.status).toBe(401);
    const hook = await pub
      .post(`/webhooks/email/events/platform/${platformEventsToken()}`)
      .set('content-type', 'application/json')
      .send(
        JSON.stringify({
          type: 'email.bounced',
          data: {
            email_id: r2.provider_id,
            to: ['bulk2@mail.example'],
            bounce: { message: 'gone' },
          },
        }),
      );
    expect(hook.status).toBe(200);
    st = (await a.get(W(`/campaigns/${campaignId}`))).body.campaign.stats;
    expect(st).toMatchObject({ bounced: 1, delivered: 1 });
    expect(
      await db('email_suppressions')
        .where({ workspace_id: owner.ws.id, address: 'bulk2@mail.example' })
        .first(),
    ).toBeTruthy();

    // A spam complaint revokes email consent.
    await recordCampaignEvent({ providerId: r1.provider_id, type: 'complaint' });
    const consent = await db('consents')
      .where({ contact_id: r1.contact_id, channel: 'email' })
      .orderBy('id', 'desc')
      .first();
    expect(consent).toMatchObject({ status: 'revoked', source: 'spam complaint' });

    // Next time both are left out.
    const next = await a.post(W('/email/bulk')).send({
      audience: 'emails',
      emails: 'bulk1@mail.example\nbulk2@mail.example\nfresh@mail.example',
      subject: 'Again',
      message: 'Again',
      dryRun: true,
    });
    expect(next.body.recipients).toBe(1);
    expect(next.body.excluded).toMatchObject({
      'Email bounced or was reported as spam before': 2,
    });
  });

  it('blocks a send over the monthly allowance and pauses when it runs out mid-way', async () => {
    await setUsed(owner.ws.id, 10_000);
    const dry = await a.post(W('/email/bulk')).send({
      audience: 'emails',
      emails: 'p1@mail.example\np2@mail.example',
      subject: 'S',
      message: 'M',
      dryRun: true,
    });
    expect(dry.body).toMatchObject({ enough: false, recipients: 2 });
    const send = await a.post(W('/email/bulk')).send({
      audience: 'emails',
      emails: 'p1@mail.example\np2@mail.example',
      subject: 'S',
      message: 'M',
      consent: true,
    });
    expect(send.status).toBe(402);
    expect(send.body.error.code).toBe('PLAN_LIMIT');
    // One left: the broadcast starts (checked at launch) but the batch pauses after one email.
    await setUsed(owner.ws.id, 9_999);
    const imp = await a.post(W('/contacts/import')).send({
      csv: 'email\nq1@mail.example\nq2@mail.example\n',
      mapping: { email: 'email' },
      consent: true,
    });
    expect(imp.body).toMatchObject({ created: 2, consented: 2 });
    await setUsed(owner.ws.id, 9_999);
    const tag = (await a.post(W('/tags')).send({ name: 'Q list' })).body.tag;
    for (const e of ['q1@mail.example', 'q2@mail.example']) {
      const c = await db('contacts').where({ workspace_id: owner.ws.id, email: e }).first();
      const tr = await a.put(W(`/contacts/${c.public_id}/tags`)).send({ tagIds: [tag.id] });
      expect(tr.status).toBe(200);
    }
    // Launch-time check: 2 needed, 1 left → refused.
    const camp = (
      await a.post(W('/campaigns')).send({
        name: 'Q',
        channelType: 'email',
        audience: { filters: { tags: [tag.id] } },
        variants: [{ key: 'A', subject: 'Q', body: 'Q' }],
      })
    ).body.campaign;
    const refused = await a.post(W(`/campaigns/${camp.id}/send`));
    expect(refused.status).toBe(402);
    // Allowance enough at launch, then used up elsewhere before the batch runs → paused with a reason.
    await setUsed(owner.ws.id, 9_998);
    expect((await a.post(W(`/campaigns/${camp.id}/send`))).status).toBe(200);
    await setUsed(owner.ws.id, 9_999);
    await runJobs(2);
    const c = (await a.get(W(`/campaigns/${camp.id}`))).body.campaign;
    expect(c.status).toBe('paused');
    expect(c.pauseReason).toMatch(/allowance/);
    expect(c.stats.sent).toBe(1);
    await setUsed(owner.ws.id, 0);
    expect((await a.post(W(`/campaigns/${camp.id}/resume`))).status).toBe(200);
    await runJobs(3);
    const done = (await a.get(W(`/campaigns/${camp.id}`))).body.campaign;
    expect(done.status).toBe('sent');
    expect(done.pauseReason).toBeNull();
    expect(done.stats.sent).toBe(2);
  });

  it('sends from the business’s own warmed-up domain and pauses a campaign with many bounces', async () => {
    const [domainId] = await db('email_domains').insert({
      public_id: newPublicId(),
      workspace_id: owner.ws.id,
      domain: 'mailshop-test.example.org',
      status: 'active',
      setup_step: 5,
      sending_provider: 'mock',
      inbound_provider: 'mock',
      inbound_secret: crypto.randomBytes(24).toString('hex'),
      sending_verified_at: new Date(Date.now() - 60 * DAY),
      warmup_started_at: new Date(Date.now() - 60 * DAY),
    });
    await db('email_addresses').insert({
      public_id: newPublicId(),
      workspace_id: owner.ws.id,
      domain_id: domainId,
      local_part: 'hello',
      is_default: true,
    });
    const ws = await db('workspaces').where({ id: owner.ws.id }).first();
    const sender = await campaignSender(ws);
    expect(sender).toMatchObject({ via: 'domain', fromAddress: 'hello@mailshop-test.example.org' });
    expect((await a.get(W('/email/bulk/info'))).body.sender).toMatchObject({
      own: true,
      address: 'hello@mailshop-test.example.org',
    });
    // Still warming up → platform address.
    await db('email_domains').where({ id: domainId }).update({ warmup_started_at: new Date() });
    expect((await campaignSender(ws)).via).toBe('platform');
    await db('email_domains')
      .where({ id: domainId })
      .update({ warmup_started_at: new Date(Date.now() - 60 * DAY) });

    // A fake campaign of 60 sent emails, 6 bounced (10% > 8%) → paused.
    const pid = newPublicId();
    const [cid] = await db('campaigns').insert({
      public_id: pid,
      workspace_id: owner.ws.id,
      name: 'Old list',
      channel_type: 'email',
      status: 'sending',
    });
    const contactId = (await db('contacts').where({ workspace_id: owner.ws.id }).first('id')).id;
    const rows = [];
    for (let i = 0; i < 60; i++) {
      const [c] = await db('contacts').insert({
        public_id: newPublicId(),
        workspace_id: owner.ws.id,
        email: `old${i}@mail.example`,
      });
      rows.push({
        workspace_id: owner.ws.id,
        campaign_id: cid,
        contact_id: i === 0 ? contactId : c,
        token: crypto.randomBytes(12).toString('base64url').slice(0, 16),
        status: 'sent',
        sent_at: new Date(),
        address: `old${i}@mail.example`,
        provider_id: `prov-old-${i}`,
      });
    }
    await db('campaign_recipients').insert(rows);
    for (let i = 0; i < 4; i++)
      await recordDeliveryEvent({ providerId: `prov-old-${i}`, type: 'bounce' });
    expect((await db('campaigns').where({ id: cid }).first()).status).toBe('sending');
    // Own-domain events arrive through the business email webhooks → recordDeliveryEvent fallback.
    expect(
      await recordDeliveryEvent({
        providerId: '<prov-old-4>',
        type: 'bounce',
        recipient: 'old4@mail.example',
      }),
    ).toBe(true);
    const c = await db('campaigns').where({ id: cid }).first();
    expect(c.status).toBe('paused');
    expect(c.pause_reason).toMatch(/bounced/);
    expect(await checkHealth(cid)).toBeNull();
    const note = await db('notifications')
      .where({ workspace_id: owner.ws.id, type: 'campaign' })
      .orderBy('id', 'desc')
      .first();
    expect(note.title).toMatch(/Old list/);
  });
});
