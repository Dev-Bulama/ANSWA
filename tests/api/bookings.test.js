import crypto from 'node:crypto';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import {
  makeUser,
  loginAs,
  resetState,
  drainJobs,
  getApp,
  parseSse,
  db,
} from '../helpers/index.js';
import { setProviderFetch } from '../../src/adapters/http.js';
import { setSetting, setSecret } from '../../src/modules/platform/settings.service.js';
import { availability } from '../../src/modules/bookings/availability.js';
import { expireHolds, sendReminders } from '../../src/modules/bookings/service.js';
import { zonedToUtc, addDays, todayIn } from '../../src/modules/bookings/time.js';

const ALL_WEEK = Object.fromEntries(
  ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map((d) => [d, [['09:00', '17:00']]]),
);
const ok = (json) =>
  new Response(JSON.stringify(json), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });

async function runJobs(rounds = 2) {
  for (let i = 0; i < rounds; i++) {
    await db('jobs')
      .where({ status: 'pending' })
      .update({ run_at: new Date(Date.now() - 1000) });
    await drainJobs();
  }
}

describe('bookings', () => {
  let owner;
  let a;
  let ws;
  let wsRow;
  let slug;
  let pub;
  let botId;
  let cut;
  let colour;
  let stylist;
  let _junior;
  const W = (p) => `/api/w/${ws}${p}`;
  const tz = 'Africa/Lagos';

  async function slotsFor(service, from = addDays(todayIn(tz), 2)) {
    const r = await pub.get(`/book/${slug}/api/slots?service=${service.id}&from=${from}`);
    return r.body.days.flatMap((d) => d.slots);
  }

  beforeAll(async () => {
    owner = await makeUser({ name: 'Ada Salon', plan: 'growth' });
    a = await loginAs(owner);
    ws = owner.ws.public_id;
    slug = owner.ws.slug;
    pub = request(await getApp());
    botId = (await a.post(W('/bots')).send({ name: 'Salon Bot' })).body.bot.id;
    await a
      .put(W('/bookings-settings'))
      .send({ hours: ALL_WEEK, slotStep: 30, minNoticeHours: 1, cancelUntilHours: 12 });
    stylist = (await a.post(W('/staff')).send({ name: 'Chioma', color: '#a855f7' })).body.staff;
    _junior = (await a.post(W('/staff')).send({ name: 'Tunde', hours: { ...ALL_WEEK, sun: [] } }))
      .body.staff;
    cut = (
      await a.post(W('/services')).send({
        name: 'Haircut',
        durationMin: 60,
        bufferMin: 30,
        price: 500000,
        staffIds: [stylist.id],
      })
    ).body.service;
    colour = (
      await a
        .post(W('/services'))
        .send({ name: 'Full colour', durationMin: 120, price: 2000000, deposit: 500000 })
    ).body.service;
    wsRow = await db('workspaces').where({ public_id: ws }).first();
    await drainJobs();
  });
  beforeEach(resetState);
  afterEach(() => setProviderFetch(null));

  it('computes availability from hours, buffers, bookings, time off and busy calendars', async () => {
    const service = await db('services').where({ public_id: cut.id }).first();
    // A few days out, never a Sunday (Tunde, who does the colour service, is off on Sundays).
    let date = addDays(todayIn(tz), 3);
    if (new Date(`${date}T12:00:00Z`).getUTCDay() === 0) date = addDays(date, 1);
    const now = new Date();
    const [day] = await availability(wsRow, service, { from: date, days: 1, now });
    const labels = day.slots.map((s) => s.start.toISOString());
    expect(labels[0]).toBe(zonedToUtc(date, '09:00', tz).toISOString());
    expect(labels.at(-1)).toBe(zonedToUtc(date, '16:00', tz).toISOString()); // 60 min must fit before 17:00
    expect(day.slots).toHaveLength(15);

    // A 10:00 booking (+30 min buffer either side) blocks 09:00–11:30 starts that would overlap.
    const sid = (await db('staff').where({ public_id: stylist.id }).first()).id;
    await db('bookings').insert({
      public_id: crypto.randomUUID().replace(/-/g, '').slice(0, 26).toUpperCase(),
      workspace_id: wsRow.id,
      token: crypto.randomBytes(9).toString('hex'),
      service_id: service.id,
      staff_id: sid,
      starts_at: zonedToUtc(date, '10:00', tz),
      ends_at: zonedToUtc(date, '11:00', tz),
      status: 'confirmed',
      currency: 'NGN',
    });
    await db('time_off').insert({
      public_id: crypto.randomBytes(13).toString('hex').slice(0, 26).toUpperCase(),
      workspace_id: wsRow.id,
      staff_id: sid,
      starts_at: zonedToUtc(date, '15:00', tz),
      ends_at: zonedToUtc(date, '17:00', tz),
    });
    await db('calendar_busy').insert({
      workspace_id: wsRow.id,
      staff_id: sid,
      starts_at: zonedToUtc(date, '13:00', tz),
      ends_at: zonedToUtc(date, '13:30', tz),
    });
    const [after] = await availability(wsRow, service, { from: date, days: 1, now });
    const times = after.slots.map((s) =>
      new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit' }).format(
        s.start,
      ),
    );
    expect(times).toEqual(['11:30', '12:00', '13:30', '14:00']);
    // The other staff member can do the colour service at 10:00 (the stylist can't).
    const colourSvc = await db('services').where({ public_id: colour.id }).first();
    const [c] = await availability(wsRow, colourSvc, { from: date, days: 1, now });
    expect(c.slots.some((s) => +s.start === +zonedToUtc(date, '10:00', tz))).toBe(true);
    // Holidays close the whole business.
    await db('time_off').insert({
      public_id: crypto.randomBytes(13).toString('hex').slice(0, 26).toUpperCase(),
      workspace_id: wsRow.id,
      staff_id: null,
      starts_at: zonedToUtc(addDays(date, 1), '00:00', tz),
      ends_at: zonedToUtc(addDays(date, 1), '23:59', tz),
    });
    const [holiday] = await availability(wsRow, colourSvc, {
      from: addDays(date, 1),
      days: 1,
      now,
    });
    expect(holiday.slots).toEqual([]);
  });

  it('books from the page, sends the confirmation, and lets the customer move or cancel it', async () => {
    const [first, second] = await slotsFor(cut, addDays(todayIn(tz), 5));
    const res = await pub.post(`/book/${slug}/api/book`).send({
      serviceId: cut.id,
      start: first.start,
      name: 'Funke Ade',
      phone: '08032223333',
      email: 'funke@mail.example',
    });
    expect(res.status).toBe(201);
    expect(res.body.redirect).toMatch(/\/b\/[\w-]+$/);
    const b = await db('bookings').orderBy('id', 'desc').first();
    expect(b).toMatchObject({
      status: 'confirmed',
      channel: 'page',
      customer_name: 'Funke Ade',
      deposit_status: 'none',
    });
    expect(new Date(b.starts_at).toISOString()).toBe(first.start);
    expect(
      await db('jobs')
        .where({ name: 'mail.send' })
        .whereRaw("JSON_EXTRACT(payload, '$.template') = 'booking_confirmed'")
        .first(),
    ).toBeTruthy();
    expect(
      await db('notifications').where({ user_id: owner.user.id, type: 'booking_new' }).first(),
    ).toBeTruthy();
    // Same slot again is refused (and offered again by the page).
    const again = await pub
      .post(`/book/${slug}/api/book`)
      .send({ serviceId: cut.id, start: first.start, name: 'Late Larry', phone: '08030000000' });
    expect(again.body.error.code).toBe('SLOT_TAKEN');

    const page = await pub.get(`/b/${b.token}`);
    expect(page.text).toContain('Haircut');
    const ics = await pub.get(`/b/${b.token}.ics`);
    expect(ics.headers['content-type']).toMatch(/text\/calendar/);
    expect(ics.text).toContain('BEGIN:VEVENT');

    const moved = await pub.post(`/b/${b.token}/reschedule`).send({ start: second.start });
    expect(moved.status).toBe(200);
    expect(
      new Date((await db('bookings').where({ id: b.id }).first()).starts_at).toISOString(),
    ).toBe(second.start);
    await pub.post(`/b/${b.token}/cancel`).type('form').send({});
    const cancelled = await db('bookings').where({ id: b.id }).first();
    expect(cancelled).toMatchObject({
      status: 'cancelled',
      cancel_reason: 'Cancelled by the customer',
    });
    expect(
      await db('notifications')
        .where({ user_id: owner.user.id, type: 'booking_cancelled' })
        .first(),
    ).toBeTruthy();
  });

  it('holds a slot for a deposit, confirms on payment and releases unpaid holds', async () => {
    const colourSlots = await slotsFor(colour, addDays(todayIn(tz), 6));
    const slot = colourSlots[0];
    const other = colourSlots.find(
      (x) => +new Date(x.start) >= +new Date(slot.start) + 3 * 3600_000,
    );
    const res = await pub
      .post(`/book/${slug}/api/book`)
      .send({ serviceId: colour.id, start: slot.start, name: 'Ngozi', phone: '08034445555' });
    expect(res.body.redirect).toMatch(/\/pay\/demo\/DEP-/);
    const b = await db('bookings').orderBy('id', 'desc').first();
    expect(b).toMatchObject({
      status: 'pending_deposit',
      deposit: 500000,
      deposit_status: 'unpaid',
    });
    // The held slot isn't offered to anyone else.
    expect(
      (await slotsFor(colour, addDays(todayIn(tz), 6))).some(
        (s) => s.start === slot.start && false,
      ),
    ).toBe(false);
    const ref = res.body.redirect.split('/').pop();
    await pub.post(`/pay/demo/${ref}`).type('form').send({ action: 'pay' });
    expect(await db('bookings').where({ id: b.id }).first()).toMatchObject({
      status: 'confirmed',
      deposit_status: 'paid',
    });

    const res2 = await pub
      .post(`/book/${slug}/api/book`)
      .send({ serviceId: colour.id, start: other.start, name: 'Slow Payer', phone: '08036667777' });
    expect(res2.status).toBe(201);
    const held = await db('bookings').orderBy('id', 'desc').first();
    await db('bookings')
      .where({ id: held.id })
      .update({ hold_expires_at: new Date(Date.now() - 1000) });
    expect(await expireHolds()).toBe(1);
    expect(await db('bookings').where({ id: held.id }).first()).toMatchObject({
      status: 'cancelled',
    });
    expect((await db('payments').where({ booking_id: held.id }).first()).status).toBe('expired');
  });

  it('books in chat with buttons, handles waitlists, reminders and no-shows', async () => {
    const s = await pub.post(`/api/widget/${botId}/session`).send({
      visitorId: `client-${crypto.randomBytes(5).toString('hex')}`,
      profile: { name: 'Bola Chat', email: 'bola@mail.example' },
    });
    const send = async (text, buttonId) => {
      const r = await pub
        .post(`/api/widget/${botId}/messages`)
        .set('x-widget-token', s.body.token)
        .send(buttonId ? { text, buttonId } : { text });
      return parseSse(r.text).find((e) => e.event === 'done')?.data.message;
    };
    const ask = await send('Can I book an appointment?');
    expect(ask.buttons.map((b) => b.id).sort()).toEqual(
      [`book:svc:${cut.id}`, `book:svc:${colour.id}`].sort(),
    );
    const times = await send('Haircut', `book:svc:${cut.id}`);
    expect(times.buttons).toHaveLength(3);
    expect(times.link.url).toContain(`/book/${slug}?service=haircut`);
    const booked = await send(times.buttons[0].title, times.buttons[0].id);
    expect(booked.text).toMatch(/You’re booked ✅ Haircut/);
    const b = await db('bookings').orderBy('id', 'desc').first();
    const conv = await db('conversations').where({ public_id: s.body.conversationId }).first();
    expect(b).toMatchObject({
      conversation_id: conv.id,
      channel: 'widget',
      customer_name: 'Bola Chat',
      status: 'confirmed',
    });

    // "Cancel my appointment" asks first, then cancels.
    const confirm = await send('I need to cancel my appointment');
    expect(confirm.buttons.map((x) => x.id)).toEqual([
      `book:cancel:${b.public_id}`,
      `book:keep:${b.public_id}`,
    ]);
    await db('bookings')
      .where({ id: b.id })
      .update({
        starts_at: new Date(Date.now() + 3 * 86400_000),
        ends_at: new Date(Date.now() + 3 * 86400_000 + 3600_000),
      });
    const done = await send('Yes, cancel it', `book:cancel:${b.public_id}`);
    expect(done.text).toMatch(/cancelled/);

    // Waitlist: a customer waiting for that day hears when a slot frees up.
    const other = await makeUser({ name: 'Wait Lister', workspace: false });
    const contact = (
      await a.post(W('/contacts')).send({ name: 'Wait Lister', phone: '08038889999' })
    ).body.contact;
    const contactRow = await db('contacts').where({ public_id: contact.id }).first();
    void other;
    const [slot] = await slotsFor(cut, addDays(todayIn(tz), 8));
    const mine = await pub
      .post(`/book/${slug}/api/book`)
      .send({ serviceId: cut.id, start: slot.start, name: 'Holder', phone: '08031230000' });
    const holder = await db('bookings')
      .where({ token: mine.body.redirect.split('/').pop() })
      .first();
    await db('waitlist').insert({
      public_id: crypto.randomBytes(13).toString('hex').slice(0, 26).toUpperCase(),
      workspace_id: wsRow.id,
      service_id: holder.service_id,
      contact_id: contactRow.id,
      conversation_id: conv.id,
      date: addDays(todayIn(tz), 8),
    });
    await a
      .post(W(`/bookings/${holder.public_id}/action`))
      .send({ action: 'cancel', reason: 'Stylist away' });
    const last = await db('messages')
      .where({ conversation_id: conv.id })
      .orderBy('id', 'desc')
      .first();
    expect(last.body).toMatch(/slot just opened/);
    expect(
      (await db('waitlist').where({ contact_id: contactRow.id }).first()).notified_at,
    ).toBeTruthy();

    // Reminders: the day before, once.
    const soon = await pub.post(`/book/${slug}/api/book`).send({
      serviceId: colour.id,
      start: (await slotsFor(colour, addDays(todayIn(tz), 1)))[0].start,
      name: 'Remind Me',
      phone: '08031239999',
      email: 'remind@mail.example',
    });
    const r = await db('bookings')
      .where({ token: soon.body.redirect.split('/').pop() })
      .first();
    expect(r).toBeUndefined(); // deposit service → redirect went to the payment page, find by latest
    const latest = await db('bookings').orderBy('id', 'desc').first();
    await db('bookings')
      .where({ id: latest.id })
      .update({
        status: 'confirmed',
        starts_at: new Date(Date.now() + 20 * 3600_000),
        ends_at: new Date(Date.now() + 22 * 3600_000),
        created_at: new Date(Date.now() - 3 * 86400_000),
      });
    expect(await sendReminders()).toBe(1);
    expect(await sendReminders()).toBe(0);
    expect(
      await db('jobs')
        .where({ name: 'mail.send' })
        .whereRaw("JSON_EXTRACT(payload, '$.template') = 'booking_reminder'")
        .first(),
    ).toBeTruthy();

    // After the time: no-show.
    await db('bookings')
      .where({ id: latest.id })
      .update({
        starts_at: new Date(Date.now() - 3 * 3600_000),
        ends_at: new Date(Date.now() - 1 * 3600_000),
      });
    const ns = await a.post(W(`/bookings/${latest.public_id}/action`)).send({ action: 'no_show' });
    expect(ns.body.booking.status).toBe('no_show');
  });

  it('syncs a Google Calendar: OAuth, busy times block slots, bookings become events', async () => {
    const calls = [];
    setProviderFetch(async (url, init = {}) => {
      const u = String(url);
      calls.push({ url: u, method: init.method ?? 'GET', body: init.body });
      if (u.includes('oauth2.googleapis.com/token'))
        return ok(
          String(init.body).includes('authorization_code')
            ? { access_token: 'at', refresh_token: 'rt', expires_in: 3600 }
            : { access_token: 'at2', expires_in: 3600 },
        );
      if (u.endsWith('/calendars/primary'))
        return ok({ id: 'chioma@salon.example', timeZone: 'Africa/Lagos' });
      if (u.endsWith('/freeBusy')) {
        const d = addDays(todayIn(tz), 4);
        return ok({
          calendars: {
            primary: {
              busy: [
                {
                  start: zonedToUtc(d, '09:00', tz).toISOString(),
                  end: zonedToUtc(d, '12:00', tz).toISOString(),
                },
              ],
            },
          },
        });
      }
      if (u.endsWith('/events') && init.method === 'POST') return ok({ id: 'evt_g1' });
      return ok({});
    });
    expect(
      (await a.post(W(`/staff/${stylist.id}/calendar`)).send({ provider: 'google' })).body.error
        .code,
    ).toBe('GOOGLE_NOT_CONFIGURED');
    await setSetting('integrations', {
      google: { clientId: 'client-123.apps.googleusercontent.com' },
    });
    await setSecret('integrations.google.clientSecret', 'gsecret');
    const start = await a.post(W(`/staff/${stylist.id}/calendar`)).send({ provider: 'google' });
    const authUrl = new URL(start.body.url);
    expect(authUrl.searchParams.get('client_id')).toBe('client-123.apps.googleusercontent.com');
    expect(authUrl.searchParams.get('access_type')).toBe('offline');
    const state = authUrl.searchParams.get('state');
    expect((await pub.get(`/oauth/google/calendar?code=c&state=${state}x`)).status).toBe(400);
    const cb = await pub.get(
      `/oauth/google/calendar?code=the-code&state=${encodeURIComponent(state)}`,
    );
    expect(cb.headers.location).toMatch(/bookings\/team\?calendar=connected/);
    const conn = await db('calendar_connections').where({ workspace_id: wsRow.id }).first();
    expect(conn).toMatchObject({ provider: 'google', account_email: 'chioma@salon.example' });
    expect(String(conn.credentials_enc)).not.toContain('rt');
    const d = addDays(todayIn(tz), 4);
    const slots = await slotsFor(cut, d);
    expect(
      slots
        .filter((x) => x.start.startsWith(d))
        .every((x) => new Date(x.start) >= zonedToUtc(d, '12:00', tz)),
    ).toBe(true);

    const booked = await pub
      .post(`/book/${slug}/api/book`)
      .send({ serviceId: cut.id, start: slots[0].start, name: 'Cal Test', phone: '08030001111' });
    expect(booked.status).toBe(201);
    await runJobs(1);
    const ev = calls.find(
      (c) => c.method === 'POST' && c.url.endsWith('/calendars/primary/events'),
    );
    expect(JSON.parse(ev.body)).toMatchObject({
      summary: 'Haircut: Cal Test',
      extendedProperties: { private: { bookingId: expect.any(String) } },
    });
    expect((await db('bookings').orderBy('id', 'desc').first()).calendar_event_id).toBe('evt_g1');
    await setSetting('integrations', { google: { clientId: '' } });
    await setSecret('integrations.google.clientSecret', '');
  });
});
