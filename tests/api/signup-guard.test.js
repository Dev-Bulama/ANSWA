/**
 * D-204: sign-up protection: blocklist with email families, temporary emails, bot trap, per-network limit,
 * email confirmation grace period, admin "Block fraud", clean-up of abandoned unconfirmed accounts.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeUser, loginAs, agent, db, PASSWORD, uniqueEmail } from '../helpers/index.js';
import { getSetting, setSetting } from '../../src/modules/platform/settings.service.js';
import {
  blockedBy,
  checkSignup,
  cleanupUnverified,
  emailKeys,
  looksFakePhone,
  looksLikeMash,
  parseBlocklist,
} from '../../src/modules/auth/signup-guard.js';
import { newPublicId } from '../../src/lib/ids.js';

const register = async (email, extra = {}) =>
  (await agent())
    .post('/api/auth/register')
    .send({ name: 'Ada Obi', email, password: PASSWORD, ...extra });

describe('sign-up protection', () => {
  let before;
  beforeAll(async () => {
    before = structuredClone((await getSetting('security')).signup ?? {});
    // Pretend the protection shipped long ago, so grace periods count from sign-up.
    await setSetting('security', { signup: { since: '2020-01-01T00:00:00.000Z' } });
  });
  afterAll(async () => {
    await setSetting('security', {
      signup: { blocklist: '', ...before, since: before.since ?? new Date().toISOString() },
    });
  });

  it('recognises email families, keyboard-mash names and placeholder phones', () => {
    expect(emailKeys('Prosper.Jasper002+promo@googlemail.com')).toMatchObject({
      canonical: 'prosperjasper002@gmail.com',
      family: 'prosperjasper@gmail.com',
    });
    expect(emailKeys('wintosam2@gmail.com').family).toBe(emailKeys('wintosam@gmail.com').family);
    const rules = parseBlocklist(
      'prosperjasper002@gmail.com # fraud\n@badmail.io\nwin*@gmail.com\n203.0.113.9\n0803 111 2222',
    );
    expect(rules.map((r) => r.kind)).toEqual(['email', 'domain', 'pattern', 'ip', 'phone']);
    expect(blockedBy(rules, { email: 'prosperjasper001@gmail.com' })?.kind).toBe('email');
    expect(blockedBy(rules, { email: 'a@mail.badmail.io' })?.kind).toBe('domain');
    expect(blockedBy(rules, { email: 'wintosam7@gmail.com' })).toBeTruthy();
    expect(blockedBy(rules, { ip: '::ffff:203.0.113.9' })?.kind).toBe('ip');
    expect(blockedBy(rules, { phone: '+2348031112222' })?.kind).toBe('phone');
    expect(blockedBy(rules, { email: 'prosper.okafor@gmail.com' })).toBeNull();

    expect(looksLikeMash('Hdhdnd Jdndndhh')).toBe(true);
    expect(looksLikeMash('Patrick Okafor Chukwuemeka')).toBe(false);
    expect(looksLikeMash('Ngozi Eze')).toBe(false);
    expect(looksFakePhone('08088888888')).toBe(true);
    expect(looksFakePhone('08031234567')).toBe(false);
  });

  it('refuses temporary inboxes, blocklisted families and bots; lets real people in', async () => {
    await setSetting('security', {
      signup: { blocklist: 'prosperjasper002@gmail.com # FB report' },
    });
    let r = await register(`x${Date.now()}@mailinator.com`);
    expect(r.status).toBe(422);
    expect(r.body.error.code).toBe('DISPOSABLE_EMAIL');
    r = await register('prosper.jasper003+new@gmail.com');
    expect(r.body.error.code).toBe('SIGNUP_BLOCKED');
    r = await register(uniqueEmail('bot'), { website2: 'http://spam.example' });
    expect(r.body.error.code).toBe('SIGNUP_BLOCKED');
    r = await register(uniqueEmail('real'));
    expect(r.status, JSON.stringify(r.body)).toBe(201);
  });

  it('limits sign-ups per network per day', async () => {
    await setSetting('security', { signup: { perIpPerDay: 2 } });
    const ip = '198.51.100.23';
    await db('login_history').insert(
      [1, 2].map(() => ({
        ip,
        reason: 'register',
        success: true,
        email: 'x@example.test',
        created_at: new Date(),
      })),
    );
    await expect(checkSignup({ email: uniqueEmail(), ip })).rejects.toMatchObject({
      code: 'TOO_MANY_SIGNUPS',
    });
    await expect(
      checkSignup({ email: uniqueEmail(), ip: '198.51.100.24' }),
    ).resolves.toBeUndefined();
    await setSetting('security', { signup: { perIpPerDay: 3 } });
  });

  it('pauses changes for unconfirmed accounts after the grace period', async () => {
    const email = uniqueEmail('late');
    const a = await agent();
    const reg = await a
      .post('/api/auth/register')
      .send({ name: 'Late Confirmer', email, password: PASSWORD });
    const ws = reg.body.workspaces[0].id;
    expect((await a.post(`/api/w/${ws}/products`).send({ name: 'Ok', price: 100 })).status).toBe(
      201,
    );
    await db('users')
      .where({ email })
      .update({ created_at: new Date(Date.now() - 3 * 86_400_000) });
    const r = await a.post(`/api/w/${ws}/products`).send({ name: 'Later', price: 100 });
    expect(r.status).toBe(403);
    expect(r.body.error.code).toBe('EMAIL_NOT_VERIFIED');
    expect((await a.get(`/api/w/${ws}/products`)).status).toBe(200); // can still look
    await db('users').where({ email }).update({ email_verified_at: new Date() });
    expect((await a.post(`/api/w/${ws}/products`).send({ name: 'Later', price: 100 })).status).toBe(
      201,
    );
  });

  it('lets staff mark an account’s email as confirmed', async () => {
    const staff = await loginAs(
      await makeUser({ platformRole: 'admin', workspace: false, twoFactor: true }),
    );
    const owner = await makeUser({});
    await db('users').where({ id: owner.user.id }).update({ email_verified_at: null });
    const r = await staff.post(`/api/admin/users/${owner.user.public_id}/verify-email`);
    expect(r.status).toBe(200);
    const u = await db('users').where({ id: owner.user.id }).first();
    expect(u.email_verified_at).toBeTruthy();
  });

  it('lets staff block a fraudster so numbered variants, the IP and the phone can’t come back', async () => {
    await setSetting('security', { signup: { blocklist: '' } });
    const staff = await loginAs(
      await makeUser({ platformRole: 'admin', workspace: false, twoFactor: true }),
    );
    const crook = await makeUser({
      name: 'Hdhdnd Jdndndhh',
      email: `wintosam${Date.now() % 1000}@gmail.com`,
    });
    await db('users').where({ id: crook.user.id }).update({ email_verified_at: null });
    await db('login_history').insert({
      user_id: crook.user.id,
      email: crook.email,
      ip: '203.0.113.77',
      reason: 'register',
      success: true,
      created_at: new Date(),
    });
    await db('workspaces')
      .where({ id: crook.ws.id })
      .update({ settings: JSON.stringify({ profile: { phone: '08031239876' } }) });

    const list = await staff.get(`/api/admin/users?q=${encodeURIComponent(crook.email)}`);
    expect(list.body.rows[0].risk).toEqual(
      expect.arrayContaining(['Email not confirmed', 'Name looks made up']),
    );
    const detail = await staff.get(`/api/admin/users/${crook.user.public_id}`);
    expect(detail.body.user.risk).toContain('No assistant set up');
    expect(detail.body.user.signupIp).toBe('203.0.113.77');

    const r = await staff
      .post(`/api/admin/users/${crook.user.public_id}/block`)
      .send({ reason: 'Fraud reports' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const blocklist = (await getSetting('security')).signup.blocklist;
    expect(blocklist).toContain('wintosam@gmail.com');
    expect(blocklist).toContain('203.0.113.77');
    expect(blocklist).toMatch(/2348031239876|08031239876/);
    expect((await db('users').where({ id: crook.user.id }).first()).status).toBe('banned');
    expect((await db('workspaces').where({ id: crook.ws.id }).first()).status).toBe('suspended');
    expect((await register('winto.sam99@gmail.com')).body.error.code).toBe('SIGNUP_BLOCKED');
    // Blocking twice doesn't duplicate lines.
    await staff.patch(`/api/admin/users/${crook.user.public_id}`).send({ status: 'active' });
    const again = await staff.post(`/api/admin/users/${crook.user.public_id}/block`).send({});
    expect(again.body.added).toEqual([]);
  });

  it('removes old unconfirmed accounts that never built anything', async () => {
    const idle = await makeUser({ name: 'Idle Person' });
    const busy = await makeUser({ name: 'Busy Person' });
    const old = new Date(Date.now() - 40 * 86_400_000);
    await db('users')
      .whereIn('id', [idle.user.id, busy.user.id])
      .update({ email_verified_at: null, created_at: old });
    await db('bots').insert({
      workspace_id: busy.ws.id,
      public_id: newPublicId(),
      name: 'Kept',
      slug: `kept-${Date.now()}`,
      provider: 'mock',
      model: 'mock',
    });
    await cleanupUnverified();
    expect((await db('users').where({ id: idle.user.id }).first()).deleted_at).not.toBeNull();
    expect((await db('users').where({ id: busy.user.id }).first()).deleted_at).toBeNull();
  });
});
