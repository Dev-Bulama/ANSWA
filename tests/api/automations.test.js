/**
 * Ready-made automations (D-182): listing with built-ins and readiness, settings validation,
 * thank-you / reorder / VIP after a paid order, win-back scans with consent and a coupon,
 * new-lead tasks, and switching off dropping waiting runs.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { makeUser, loginAs, db } from '../helpers/index.js';
import { newPublicId } from '../../src/lib/ids.js';
import { emit } from '../../src/lib/events.js';
import { runDue, runScans } from '../../src/modules/automations/service.js';

describe('ready-made automations', () => {
  let owner;
  let a;
  let n = 0;
  const W = (p) => `/api/w/${owner.ws.public_id}${p}`;

  async function contact(fields = {}) {
    const [id] = await db('contacts').insert({
      public_id: newPublicId(),
      workspace_id: owner.ws.id,
      lifecycle: 'customer',
      ...fields,
    });
    return db('contacts').where({ id }).first();
  }
  async function paidOrder(contactId, total, paidAt = new Date()) {
    n += 1;
    const [id] = await db('orders').insert({
      public_id: newPublicId(),
      workspace_id: owner.ws.id,
      number: 9000 + n,
      token: `auto-order-${n}-${Date.now()}`,
      contact_id: contactId,
      status: 'paid',
      payment_status: 'paid',
      subtotal: total,
      total,
      currency: 'NGN',
      paid_at: paidAt,
    });
    await db('order_items').insert({
      workspace_id: owner.ws.id,
      order_id: id,
      name: 'Shea Butter Cream',
      unit_price: total,
      qty: 1,
      total,
    });
    return id;
  }
  const runsOf = async (recipe) => {
    const auto = await db('automations').where({ workspace_id: owner.ws.id, recipe }).first('id');
    return db('automation_runs').where({ automation_id: auto.id }).orderBy('id');
  };
  const sentTo = (contactId) =>
    db('messages')
      .join('conversations', 'conversations.id', 'messages.conversation_id')
      .where({ 'conversations.contact_id': contactId, 'messages.direction': 'out' })
      .select('messages.body');

  beforeAll(async () => {
    owner = await makeUser({ name: 'Automation Owner', plan: 'pro' });
    a = await loginAs(owner);
    // Tests may run at night in Lagos: quiet hours off.
    await db('workspaces')
      .where({ id: owner.ws.id })
      .update({
        settings: JSON.stringify({ compliance: { quietHours: { enabled: false } } }),
      });
  });

  it('lists every recipe, what it still needs, and the built-in automations', async () => {
    const r = await a.get(W('/automations'));
    expect(r.status).toBe(200);
    expect(r.body.automations.map((x) => x.key)).toEqual([
      'thank_you',
      'reorder',
      'win_back',
      'rebook',
      'no_show',
      'quote_nudge',
      'vip_tag',
      'lead_task',
    ]);
    const thanks = r.body.automations.find((x) => x.key === 'thank_you');
    expect(thanks).toMatchObject({ enabled: false, settings: { delayHours: 2 } });
    expect(thanks.needs).toMatch(/Connect WhatsApp, SMS/);
    expect(r.body.automations.find((x) => x.key === 'lead_task').needs).toBeNull();
    expect(r.body.builtIns.map((b) => b.key)).toContain('text_back');

    const bad = await a.put(W('/automations/win_back')).send({ settings: { days: 2 } });
    expect(bad.status).toBe(422);
    expect((await a.put(W('/automations/nope')).send({ enabled: true })).status).toBe(422);
  });

  it('thanks the customer, skips the reorder reminder after a new order, and tags VIPs', async () => {
    await db('channels').insert({
      public_id: newPublicId(),
      workspace_id: owner.ws.id,
      type: 'sms',
      provider: 'demo',
      name: 'SMS',
      status: 'active',
    });
    const r0 = await a.post(W('/products')).send({ name: 'Shea Butter Cream', price: 500000 });
    expect(r0.status, JSON.stringify(r0.body)).toBe(201);
    for (const [key, settings] of [
      ['thank_you', { delayHours: 0 }],
      ['reorder', { days: 3 }],
      ['vip_tag', { amount: 8000, tag: 'VIP' }],
    ]) {
      const r = await a.put(W(`/automations/${key}`)).send({ enabled: true, settings });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      expect(r.body.automation).toMatchObject({ enabled: true, settings });
    }

    const c = await contact({ name: 'Chioma Obi', phone_e164: '+2348031234567' });
    const first = await paidOrder(c.id, 500000);
    await emit('order.paid', { workspaceId: owner.ws.id, orderId: first, contactId: c.id });
    // ₦5,000 so far: under the ₦8,000 VIP line.
    expect(
      await db('automation_runs')
        .where({ workspace_id: owner.ws.id, dedupe_key: `vip:${c.id}` })
        .first(),
    ).toBeUndefined();

    await runDue();
    const [thanks] = await runsOf('thank_you');
    expect(thanks).toMatchObject({ status: 'done', channel: 'sms' });
    const bodies = (await sentTo(c.id)).map((m) => m.body);
    expect(bodies[0]).toBe(
      'Hi Chioma, thank you for your order from ' +
        owner.ws.name +
        '! We hope you love your Shea Butter Cream. If you need anything, just reply here.',
    );
    const [reorder] = await runsOf('reorder');
    expect(reorder.status).toBe('waiting');
    expect(new Date(reorder.run_at).getTime()).toBeGreaterThan(Date.now() + 2.9 * 86400000);

    // A second order: total ₦10,000 passes the VIP line; the old reminder becomes pointless.
    const second = await paidOrder(c.id, 500000);
    await emit('order.paid', { workspaceId: owner.ws.id, orderId: second, contactId: c.id });
    await db('automation_runs')
      .where({ id: reorder.id })
      .update({ run_at: new Date(Date.now() - 1000) });
    await runDue();
    expect((await runsOf('reorder'))[0]).toMatchObject({
      status: 'skipped',
      reason: 'They ordered again',
    });
    expect((await runsOf('vip_tag'))[0]).toMatchObject({ status: 'done', channel: 'tag' });
    const tag = await db('tags').where({ workspace_id: owner.ws.id, name: 'VIP' }).first();
    expect(
      await db('contact_tags').where({ contact_id: c.id, tag_id: tag.id }).first(),
    ).toBeTruthy();

    const runs = await a.get(W('/automations/thank_you/runs'));
    expect(runs.body.runs[0]).toMatchObject({
      status: 'done',
      channel: 'sms',
      contact: { name: 'Chioma Obi' },
    });
    const list = await a.get(W('/automations'));
    // One thank-you per paid order.
    expect(list.body.automations.find((x) => x.key === 'thank_you').stats.done).toBe(2);
  });

  it('wins back quiet customers once, only with marketing consent', async () => {
    const r = await a.put(W('/automations/win_back')).send({
      enabled: true,
      settings: {
        days: 60,
        coupon: 'COMEBACK10',
        message: 'Hi {{first_name}}, use {{coupon}} at {{shop_link}}',
      },
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const old = new Date(Date.now() - 90 * 86400000);
    const yes = await contact({ name: 'Emeka Nwosu', phone_e164: '+2348039990001' });
    await db('consents').insert({
      workspace_id: owner.ws.id,
      contact_id: yes.id,
      channel: 'all',
      purpose: 'marketing',
      status: 'granted',
      source: 'test',
    });
    const no = await contact({ name: 'Tunde Bello', phone_e164: '+2348039990002' });
    const recent = await contact({ name: 'Recent Buyer', phone_e164: '+2348039990003' });
    await paidOrder(yes.id, 300000, old);
    await paidOrder(no.id, 300000, old);
    await paidOrder(recent.id, 300000, new Date());

    await runScans();
    await runDue();
    const runs = await runsOf('win_back');
    const byContact = Object.fromEntries(runs.map((x) => [x.contact_id, x]));
    expect(byContact[recent.id]).toBeUndefined();
    expect(byContact[yes.id]).toMatchObject({ status: 'done', channel: 'sms' });
    expect(byContact[no.id]).toMatchObject({ status: 'skipped' });
    expect(byContact[no.id].reason).toMatch(/No marketing consent/);
    const [msg] = await sentTo(yes.id);
    expect(msg.body).toMatch(/^Hi Emeka, use COMEBACK10 at http.*\/s\//);

    // The next scan doesn't message them again.
    await db('automations')
      .where({ workspace_id: owner.ws.id, recipe: 'win_back' })
      .update({ last_scan_at: null });
    await runScans();
    expect((await runsOf('win_back')).length).toBe(runs.length);
  });

  it('turns new leads into call tasks, and switching off drops waiting runs', async () => {
    await a.put(W('/automations/lead_task')).send({ enabled: true, settings: { dueHours: 4 } });
    const lead = await contact({
      name: 'Ngozi Lead',
      phone_e164: '+2348035550000',
      lifecycle: 'lead',
    });
    await emit('lead.received', { workspaceId: owner.ws.id, contactId: lead.id, source: 'form' });
    await runDue();
    const task = await db('tasks')
      .where({ workspace_id: owner.ws.id, contact_id: lead.id })
      .first();
    expect(task).toMatchObject({ title: 'Call Ngozi Lead', assignee_id: owner.user.id });
    expect(new Date(task.due_at).getTime()).toBeGreaterThan(Date.now() + 3.9 * 3600000);

    // A reorder reminder is waiting for the next order; switching off skips it.
    const c = await contact({ name: 'Off Switch', phone_e164: '+2348035550001' });
    const o = await paidOrder(c.id, 100000);
    await emit('order.paid', { workspaceId: owner.ws.id, orderId: o, contactId: c.id });
    const off = await a.put(W('/automations/reorder')).send({ enabled: false });
    expect(off.body.automation.enabled).toBe(false);
    const waiting = (await runsOf('reorder')).filter((x) => x.contact_id === c.id);
    expect(waiting[0]).toMatchObject({ status: 'skipped', reason: 'Automation switched off' });
  });
});
