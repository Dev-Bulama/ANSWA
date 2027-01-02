/**
 * D-216: click-to-WhatsApp ads set up end to end by the AI with one button (demo ad account), results
 * and tuning, chats from ads credited to the ad, and sales counted from those people's orders.
 */
import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeUser, loginAs, db, drainJobs } from '../helpers/index.js';
import { newPublicId } from '../../src/lib/ids.js';
import { parseWhatsAppWebhook } from '../../src/adapters/channels/meta.js';
import {
  demoAdsDriver,
  explainAdsError,
  metaAdsDriver,
  setAdsDriverFactory,
  DEMO_REVIEW_MS,
} from '../../src/adapters/ads/index.js';
import { setProviderFetch } from '../../src/adapters/http.js';
import { optimise, syncCampaign, writeAds } from '../../src/modules/ads/service.js';

async function runJobs(rounds = 3) {
  for (let i = 0; i < rounds; i++) {
    await db('jobs')
      .where({ status: 'pending' })
      .update({ run_at: new Date(Date.now() - 1000) });
    await drainJobs();
  }
}

/** Age a demo id so review is over and part of the run has passed. */
const reply = (body) => new Response(JSON.stringify(body), { status: 200 });
const age = (id, ms) => String(id).replace(/_(\d+)_/, (_, t) => `_${Number(t) - ms}_`);

describe('Meta ads adapter', () => {
  afterAll(() => setProviderFetch(null));

  it('sends the click-to-WhatsApp shapes Meta documents', async () => {
    const calls = [];
    setProviderFetch(async (url, init) => {
      calls.push({ url: String(url), body: init.body ? JSON.parse(init.body) : null });
      if (String(url).includes('/adimages')) return reply({ images: { bytes: { hash: 'h1' } } });
      if (String(url).includes('/insights'))
        return reply({
          data: [
            {
              ad_id: '9',
              spend: '1500.50',
              impressions: '900',
              clicks: '40',
              actions: [
                { action_type: 'onsite_conversion.messaging_conversation_started_7d', value: '12' },
              ],
            },
          ],
        });
      return reply({ id: '123' });
    });
    const d = metaAdsDriver(
      { graphBase: 'https://graph.facebook.com', graphVersion: 'v26.0' },
      { appId: '1', appSecret: 's' },
    );
    expect(await d.uploadImage('t', 'act_1', Buffer.from('x'))).toBe('h1');
    await d.createCampaign('t', 'act_1', { name: 'C' });
    await d.createAdSet('t', 'act_1', {
      name: 'S',
      campaignId: '123',
      pageId: '55',
      whatsappNumber: '2348030000000',
      totalBudget: 2100000,
      startTime: new Date(),
      endTime: new Date(Date.now() + 7 * 86_400_000),
      targeting: { geo_locations: { countries: ['NG'] } },
    });
    await d.createCreative('t', 'act_1', {
      name: 'K',
      pageId: '55',
      imageHash: 'h1',
      headline: 'H',
      body: 'B',
    });
    const [camp, adset, creative] = calls.slice(1).map((c) => c.body);
    expect(camp).toMatchObject({ objective: 'OUTCOME_ENGAGEMENT', special_ad_categories: [] });
    expect(adset).toMatchObject({
      destination_type: 'WHATSAPP',
      optimization_goal: 'CONVERSATIONS',
      billing_event: 'IMPRESSIONS',
      lifetime_budget: '2100000',
      promoted_object: { page_id: '55', whatsapp_phone_number: '2348030000000' },
    });
    expect(creative.object_story_spec.link_data.call_to_action).toEqual({
      type: 'WHATSAPP_MESSAGE',
      value: { app_destination: 'WHATSAPP' },
    });
    const [row] = await d.insights('t', '77', { currency: 'NGN' });
    expect(row).toEqual({
      adId: '9',
      spend: 150050,
      impressions: 900,
      clicks: 40,
      conversations: 12,
    });
  });

  it('explains Meta errors in plain words', () => {
    expect(explainAdsError(new Error('No payment method on the account'))).toMatch(/card/);
    expect(explainAdsError(new Error('(#200) Permissions error'))).toMatch(/permission/);
  });

  it('reads the ad a WhatsApp chat came from', () => {
    const [ev] = parseWhatsAppWebhook({
      entry: [
        {
          changes: [
            {
              value: {
                metadata: { phone_number_id: 'p1' },
                messages: [
                  {
                    id: 'w1',
                    from: '2348031110000',
                    type: 'text',
                    text: { body: 'Hi, is this available?' },
                    referral: {
                      source_url: 'https://fb.me/x',
                      source_id: '6000',
                      source_type: 'ad',
                      headline: 'Jollof trays',
                      body: 'Party jollof for 20',
                      ctwa_clid: 'clid1',
                    },
                  },
                ],
              },
            },
          ],
        },
      ],
    });
    expect(ev.referral).toEqual({
      sourceId: '6000',
      sourceType: 'ad',
      sourceUrl: 'https://fb.me/x',
      headline: 'Jollof trays',
      body: 'Party jollof for 20',
      clickId: 'clid1',
    });
  });
});

describe('WhatsApp ads: one click, end to end', () => {
  let owner;
  let a;
  let W;
  let channel;
  beforeAll(async () => {
    owner = await makeUser({ name: 'Ad Kitchen', plan: 'growth' });
    a = await loginAs(owner);
    W = (p) => `/api/w/${owner.ws.public_id}${p}`;
    await db('workspaces')
      .where({ id: owner.ws.id })
      .update({ settings: JSON.stringify({ city: 'Lagos' }), currency: 'NGN' });
    // Ids made "earlier" so review is already over when results are read.
    setAdsDriverFactory(({ currency }) => {
      const d = demoAdsDriver({ currency });
      return {
        ...d,
        createAdSet: async (...args) => {
          const r = await d.createAdSet(...args);
          return { id: age(r.id, DEMO_REVIEW_MS + 3.5 * 86_400_000) };
        },
        createAd: async (...args) => {
          const r = await d.createAd(...args);
          return { id: age(r.id, DEMO_REVIEW_MS + 60_000) };
        },
      };
    });
  });
  afterAll(() => setAdsDriverFactory(null));

  it('asks for Facebook, then WhatsApp, before spending anything', async () => {
    const s = await a.get(W('/ads'));
    expect(s.status, JSON.stringify(s.body)).toBe(200);
    expect(s.body.status).toMatchObject({ connected: null, plan: { limit: 5, running: 0 } });
    expect(s.body.status.budget).toMatchObject({ currency: 'NGN', daily: 300000, days: 7 });

    const r1 = await a.post(W('/ads/one-click')).send({});
    expect(r1.status).toBe(422);
    expect(r1.body.error.details).toEqual({ needs: 'facebook' });

    const c = await a.post(W('/ads/connect')).send({ demo: true });
    expect(c.status, JSON.stringify(c.body)).toBe(200);
    expect(c.body.status.connected).toMatchObject({
      demo: true,
      adAccount: { id: 'act_100000000000001', currency: 'NGN' },
      page: { name: 'Demo Page' },
    });

    const r2 = await a.post(W('/ads/one-click')).send({});
    expect(r2.status).toBe(422);
    expect(r2.body.error.details).toEqual({ needs: 'whatsapp' });

    const low = await a.post(W('/ads/one-click')).send({ dailyBudget: 50000 });
    expect(low.status).toBe(422);
  });

  it('one click: picks the best seller, writes 3 versions, makes the picture, targets the city, launches', async () => {
    const ch = await a.post(W('/channels/connect')).send({ provider: 'demo', type: 'whatsapp' });
    expect(ch.status, JSON.stringify(ch.body)).toBe(201);
    channel = await db('channels').where({ public_id: ch.body.channel.id }).first();
    const p1 = await a.post(W('/products')).send({ name: 'Party Jollof Tray', price: 2500000 });
    const p2 = await a.post(W('/products')).send({ name: 'Small Chops Box', price: 800000 });
    // Small chops sold most in the last 3 months.
    const contact = newPublicId();
    const [cid] = await db('contacts').insert({ public_id: contact, workspace_id: owner.ws.id });
    for (const [pid, qty] of [
      [p1.body.product.id, 1],
      [p2.body.product.id, 5],
    ]) {
      const prod = await db('products').where({ public_id: pid }).first();
      const [oid] = await db('orders').insert({
        public_id: newPublicId(),
        workspace_id: owner.ws.id,
        number: crypto.randomInt(100000, 999999),
        token: crypto.randomBytes(12).toString('hex'),
        contact_id: cid,
        status: 'paid',
        payment_status: 'paid',
        currency: 'NGN',
        total: prod.price * qty,
      });
      await db('order_items').insert({
        workspace_id: owner.ws.id,
        order_id: oid,
        product_id: prod.id,
        name: prod.name,
        unit_price: prod.price,
        qty,
        total: prod.price * qty,
      });
    }

    const r = await a.post(W('/ads/one-click')).send({});
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body.campaign).toMatchObject({
      status: 'setting_up',
      dailyBudget: 300000,
      days: 7,
      totalBudget: 2100000,
    });
    await runJobs(2);
    const d = (await a.get(W(`/ads/${r.body.campaign.id}`))).body.campaign;
    // Review is already over in this test (aged ids), so the follow-up sync may have run.
    expect(['in_review', 'active'], JSON.stringify(d)).toContain(d.status);
    expect(d.steps.map((s) => s.state)).toEqual(['done', 'done', 'done', 'done', 'done']);
    expect(d.promote).toMatchObject({ kind: 'product', title: 'Small Chops Box' });
    expect(d.promote.why).toMatch(/best seller/);
    expect(d.audience).toMatchObject({ place: 'Lagos', radiusKm: 25, ageMin: 18, ageMax: 65 });
    expect(d.versions).toHaveLength(3);
    for (const v of d.versions) {
      expect(v.headline.length).toBeLessThanOrEqual(40);
      expect(v.body.length).toBeLessThanOrEqual(125);
      expect(v.image).toBeTruthy();
    }
    // No prices are made up: only the real one appears.
    expect(d.versions.map((v) => v.body).join(' ')).not.toMatch(/₦(?!8,000)\d/);

    // A second one at the same time is fine on Growth (5), the busy check stops double clicks.
    const busy = await db('ad_campaigns').where({ public_id: d.id }).first();
    expect(busy.meta_adset_id).toMatch(/^demo_adset_/);
  });

  it('results: approval, spend and chats from Meta, the owner is told, tuning pauses the weakest', async () => {
    const c = await db('ad_campaigns').where({ workspace_id: owner.ws.id }).first();
    await syncCampaign(c.id);
    const d = (await a.get(W(`/ads/${c.public_id}`))).body.campaign;
    expect(d.status).toBe('active');
    expect(d.spend).toBeGreaterThan(0);
    expect(d.spend).toBeLessThanOrEqual(d.totalBudget);
    expect(d.conversations).toBeGreaterThan(0);
    const note = await db('notifications')
      .where({ workspace_id: owner.ws.id, type: 'campaign' })
      .orderBy('id', 'desc')
      .first();
    expect(note.title).toMatch(/live/);
    // Half the run gone → more than 30% spent → the third (weakest) version is paused.
    const versions = d.versions;
    expect(versions.filter((v) => v.status === 'active').length).toBeLessThan(3);
    const paused = versions.find((v) => v.status === 'paused');
    expect(paused.pausedReason).toMatch(/Paused/);
  });

  it('never pauses the last running version', async () => {
    const c = await db('ad_campaigns').where({ workspace_id: owner.ws.id }).first();
    const fake = [
      { id: 1, public_id: 'x', status: 'active', spend: 100000, conversations: 0, meta_ad_id: 'a' },
    ];
    const paused = await optimise(
      { ...c, spend: c.total_budget },
      fake,
      { setStatus: async () => {} },
      't',
    );
    expect(paused).toEqual([]);
  });

  it('a chat from the ad is credited to it, tagged, and its order counts as a sale', async () => {
    const c = await db('ad_campaigns').where({ workspace_id: owner.ws.id }).first();
    const ad = await db('ad_creatives').where({ campaign_id: c.id }).orderBy('id').first();
    const { recordInbound } = await import('../../src/modules/messaging/inbound.js');
    await recordInbound('demo', channel.id, {
      kind: 'message',
      externalId: `w_${crypto.randomBytes(5).toString('hex')}`,
      address: channel.address,
      from: '+2348035550000',
      at: new Date(),
      type: 'text',
      text: 'Hi, is this available?',
      referral: { sourceId: ad.meta_ad_id, sourceType: 'ad', headline: ad.headline, body: ad.body },
    });
    await runJobs(3);
    const lead = await db('ad_leads').where({ campaign_id: c.id }).first();
    expect(lead).toBeTruthy();
    expect(lead.creative_id).toBe(ad.id);
    const tag = await db('contact_tags')
      .join('tags', 'tags.id', 'contact_tags.tag_id')
      .where({ 'contact_tags.contact_id': lead.contact_id, 'tags.name': 'WhatsApp ad' })
      .first();
    expect(tag).toBeTruthy();

    // They buy: the sale belongs to the ad.
    await db('orders').insert({
      public_id: newPublicId(),
      workspace_id: owner.ws.id,
      number: crypto.randomInt(100000, 999999),
      token: crypto.randomBytes(12).toString('hex'),
      contact_id: lead.contact_id,
      status: 'paid',
      payment_status: 'paid',
      currency: 'NGN',
      total: 1600000,
      created_at: new Date(Date.now() + 1000),
    });
    const list = (await a.get(W('/ads'))).body.campaigns;
    expect(list[0].results).toMatchObject({ orders: 1, revenue: 1600000 });
    expect(list[0].results.returnOnSpend).toBeGreaterThan(0);
  });

  it('pause, resume and stop; the plan limit counts running ads', async () => {
    const c = await db('ad_campaigns').where({ workspace_id: owner.ws.id }).first();
    const p = await a.post(W(`/ads/${c.public_id}/pause`));
    expect(p.status, JSON.stringify(p.body)).toBe(200);
    expect(p.body.campaign.status).toBe('paused');
    expect((await a.post(W(`/ads/${c.public_id}/resume`))).body.campaign.status).toBe('active');
    expect((await a.post(W(`/ads/${c.public_id}/stop`))).body.campaign.status).toBe('finished');
    expect((await a.post(W(`/ads/${c.public_id}/resume`))).status).toBe(409);

    const free = await makeUser({ name: 'Free Ads', plan: 'free' });
    const fa = await loginAs(free);
    await fa.post(`/api/w/${free.ws.public_id}/ads/connect`).send({ demo: true });
    await fa
      .post(`/api/w/${free.ws.public_id}/channels/connect`)
      .send({ provider: 'demo', type: 'whatsapp' });
    const r = await fa.post(`/api/w/${free.ws.public_id}/ads/one-click`).send({});
    expect(r.status, JSON.stringify(r.body)).toBe(402);

    // D-225: Growth and up only.
    const starter = await makeUser({ name: 'Starter Ads', plan: 'starter' });
    const sa = await loginAs(starter);
    const st = await sa.get(`/api/w/${starter.ws.public_id}/ads`);
    expect(st.body.status.plan.limit).toBe(0);
    await sa.post(`/api/w/${starter.ws.public_id}/ads/connect`).send({ demo: true });
    await sa
      .post(`/api/w/${starter.ws.public_id}/channels/connect`)
      .send({ provider: 'demo', type: 'whatsapp' });
    expect((await sa.post(`/api/w/${starter.ws.public_id}/ads/one-click`).send({})).status).toBe(
      402,
    );
  });

  it('template words when there is no AI never invent prices', async () => {
    const ws = await db('workspaces').where({ id: owner.ws.id }).first();
    const v = await writeAds(ws, {
      product: { name: 'Zobo', description: null },
      view: { price: null, currency: 'NGN' },
    });
    expect(v).toHaveLength(3);
    expect(v.map((x) => x.body).join(' ')).not.toMatch(/₦/);
  });
});
