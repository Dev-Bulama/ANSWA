import { beforeEach, describe, expect, it } from 'vitest';
import {
  agent,
  makeUser,
  loginAs,
  resetState,
  lastEmailTo,
  tokenFrom,
  uniqueEmail,
  db,
  PASSWORD,
  freshTotpWindow,
} from '../helpers/index.js';
import { totp } from '../../src/lib/totp.js';

describe('auth API', () => {
  beforeEach(resetState);

  it('registers, creates a workspace, signs in and queues a verification email', async () => {
    const a = await agent();
    const email = uniqueEmail('reg');
    const res = await a.post('/api/auth/register').send({
      name: 'Ada Lovelace',
      email,
      password: PASSWORD,
      workspaceName: 'Ada Bakery',
      country: 'NG',
    });
    expect(res.status).toBe(201);
    expect(res.body.user.email).toBe(email);
    expect(res.body.user.emailVerified).toBe(false);
    expect(res.body.workspaces).toHaveLength(1);
    expect(res.body.workspaces[0]).toMatchObject({
      name: 'Ada Bakery',
      role: 'owner',
      currency: 'NGN',
      timezone: 'Africa/Lagos',
    });

    const me = await a.get('/api/auth/me');
    expect(me.body.user.email).toBe(email);

    const mail = await lastEmailTo(email, 'verify_email');
    expect(mail).toBeTruthy();
    const v = await a
      .post('/api/auth/verify-email')
      .send({ token: tokenFrom(mail.vars.buttonUrl) });
    expect(v.status).toBe(200);
    expect((await a.get('/api/auth/me')).body.user.emailVerified).toBe(true);
    // A used token can't be replayed.
    expect(
      (await a.post('/api/auth/verify-email').send({ token: tokenFrom(mail.vars.buttonUrl) }))
        .status,
    ).toBe(400);
  });

  it('US sign-ups get USD and an American timezone', async () => {
    const a = await agent();
    const res = await a
      .post('/api/auth/register')
      .send({ name: 'Joe', email: uniqueEmail('us'), password: PASSWORD, country: 'US' });
    expect(res.body.workspaces[0]).toMatchObject({ currency: 'USD', timezone: 'America/New_York' });
  });

  it('rejects duplicate emails, weak passwords and invalid input with field errors', async () => {
    const { email } = await makeUser();
    const a = await agent();
    const dup = await a.post('/api/auth/register').send({ name: 'X Y', email, password: PASSWORD });
    expect(dup.status).toBe(409);
    expect(dup.body.error.details.fields.email).toBeTruthy();
    const weak = await a
      .post('/api/auth/register')
      .send({ name: 'X Y', email: uniqueEmail(), password: 'password123' });
    expect(weak.status).toBe(422);
    const bad = await a
      .post('/api/auth/register')
      .send({ name: 'X', email: 'nope', password: 'short' });
    expect(bad.status).toBe(422);
    expect(Object.keys(bad.body.error.details.fields).sort()).toEqual([
      'email',
      'name',
      'password',
    ]);
  });

  it('requires a CSRF token for state-changing requests', async () => {
    const { getApp } = await import('../helpers/index.js');
    const request = (await import('supertest')).default;
    const res = await request(await getApp())
      .post('/api/auth/login')
      .send({ email: 'a@b.c', password: 'x' });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('CSRF_FAILED');
  });

  it('logs in and out, with a generic error for bad credentials', async () => {
    const { email } = await makeUser();
    const a = await agent();
    const wrong = await a.post('/api/auth/login').send({ email, password: 'wrong-password' });
    const unknown = await a
      .post('/api/auth/login')
      .send({ email: uniqueEmail('ghost'), password: 'wrong-password' });
    expect(wrong.status).toBe(401);
    expect(unknown.body.error).toEqual(wrong.body.error);
    const ok = await a.post('/api/auth/login').send({ email, password: PASSWORD });
    expect(ok.status).toBe(200);
    expect((await a.post('/api/auth/logout')).status).toBe(200);
    expect((await a.get('/api/auth/me')).body.user).toBeNull();
    const history = await db('login_history').where({ email }).orderBy('id');
    expect(history.map((h) => h.success)).toEqual([0, 1]);
  });

  it('rate-limits repeated failed logins', async () => {
    const { email } = await makeUser();
    const a = await agent();
    let last;
    for (let i = 0; i < 11; i++)
      last = await a.post('/api/auth/login').send({ email, password: 'nope-nope-nope' });
    expect(last.status).toBe(429);
    expect(last.headers['retry-after']).toBeTruthy();
  });

  it('blocks suspended users', async () => {
    const { user, email } = await makeUser();
    await db('users').where({ id: user.id }).update({ status: 'suspended' });
    const res = await (await agent()).post('/api/auth/login').send({ email, password: PASSWORD });
    expect(res.status).toBe(403);
  });

  it('resets a password via emailed token and signs out other sessions', async () => {
    const { email } = await makeUser();
    const other = await loginAs({ email });
    const a = await agent();
    expect((await a.post('/api/auth/forgot-password').send({ email })).body).toEqual({ ok: true });
    expect(
      (await a.post('/api/auth/forgot-password').send({ email: uniqueEmail('nobody') })).body,
    ).toEqual({ ok: true });
    const mail = await lastEmailTo(email, 'reset_password');
    const token = tokenFrom(mail.vars.buttonUrl);
    expect(
      (await a.post('/api/auth/reset-password').send({ token, password: 'brand-new-password-1' }))
        .status,
    ).toBe(200);
    expect(
      (await a.post('/api/auth/reset-password').send({ token, password: 'another-new-pass-2' }))
        .status,
    ).toBe(400);
    expect((await other.get('/api/auth/me')).body.user).toBeNull();
    expect(
      (await a.post('/api/auth/login').send({ email, password: 'brand-new-password-1' })).status,
    ).toBe(200);
  });

  it('sets up TOTP 2FA, requires it at login, rejects code replay, accepts recovery codes once', async () => {
    const { email } = await makeUser();
    const a = await loginAs({ email });
    const setup = await a.post('/api/auth/2fa/setup');
    expect(setup.body.qrDataUrl).toMatch(/^data:image\/png;base64,/);
    const secret = setup.body.secret;
    await freshTotpWindow();
    expect((await a.post('/api/auth/2fa/enable').send({ code: '000000' })).status).toBe(400);
    const enabled = await a.post('/api/auth/2fa/enable').send({ code: totp(secret) });
    expect(enabled.body.recoveryCodes).toHaveLength(10);

    const b = await agent();
    expect((await b.post('/api/auth/login').send({ email, password: PASSWORD })).body).toEqual({
      twoFactorRequired: true,
    });
    expect((await b.get('/api/auth/me')).body.user).toBeNull();
    // The code used to enable 2FA can't be replayed within the same time step.
    expect((await b.post('/api/auth/login/2fa').send({ code: totp(secret) })).status).toBe(400);

    const c = await agent();
    await c.post('/api/auth/login').send({ email, password: PASSWORD });
    const rc = enabled.body.recoveryCodes[0];
    expect((await c.post('/api/auth/login/2fa').send({ recoveryCode: rc })).status).toBe(200);
    expect((await c.get('/api/auth/me')).body.user.twoFactorEnabled).toBe(true);

    const d = await agent();
    await d.post('/api/auth/login').send({ email, password: PASSWORD });
    expect((await d.post('/api/auth/login/2fa').send({ recoveryCode: rc })).status).toBe(400);
  });

  it('lists and revokes sessions', async () => {
    const { email } = await makeUser();
    const phone = await loginAs({ email });
    const laptop = await loginAs({ email });
    const list = await laptop.get('/api/auth/sessions');
    expect(list.body.sessions).toHaveLength(2);
    const other = list.body.sessions.find((s) => !s.current);
    expect((await laptop.delete(`/api/auth/sessions/${other.id}`)).status).toBe(200);
    expect((await phone.get('/api/auth/me')).body.user).toBeNull();
    expect((await laptop.get('/api/auth/me')).body.user).not.toBeNull();
  });

  it('changes the password (needs the current one) and updates the profile', async () => {
    const { email } = await makeUser();
    const a = await loginAs({ email });
    expect(
      (
        await a
          .post('/api/auth/password')
          .send({ currentPassword: 'wrong', newPassword: 'new-password-123' })
      ).status,
    ).toBe(401);
    expect(
      (
        await a
          .post('/api/auth/password')
          .send({ currentPassword: PASSWORD, newPassword: 'new-password-123' })
      ).status,
    ).toBe(200);
    const p = await a
      .patch('/api/auth/profile')
      .send({ name: 'Renamed Person', timezone: 'Africa/Lagos' });
    expect(p.body.user.name).toBe('Renamed Person');
  });

  it('deletes the account and its solely-owned workspaces', async () => {
    const { email, ws } = await makeUser();
    const a = await loginAs({ email });
    expect(
      (await a.post('/api/auth/delete-account').send({ password: PASSWORD, confirm: 'nope' }))
        .status,
    ).toBe(422);
    expect(
      (await a.post('/api/auth/delete-account').send({ password: PASSWORD, confirm: 'DELETE' }))
        .status,
    ).toBe(200);
    expect((await db('workspaces').where({ id: ws.id }).first()).status).toBe('deleted');
    expect(
      (await (await agent()).post('/api/auth/login').send({ email, password: PASSWORD })).status,
    ).toBe(401);
    // The email can be used for a fresh account.
    const again = await (
      await agent()
    )
      .post('/api/auth/register')
      .send({ name: 'Back Again', email, password: PASSWORD });
    expect(again.status).toBe(201);
  });

  it('changes the sign-in email after the new address confirms it (D-188)', async () => {
    const u = await makeUser();
    const other = await makeUser();
    const c = await loginAs(u);
    const anon = async (url, body) => (await agent()).post(url).send(body);
    const fresh = uniqueEmail();
    expect(
      (await c.post('/api/auth/email').send({ newEmail: fresh, password: 'wrong-password' }))
        .status,
    ).toBe(401);
    const taken = await c
      .post('/api/auth/email')
      .send({ newEmail: other.email, password: PASSWORD });
    expect(taken.status).toBe(409);
    expect(taken.body.error.details.fields.newEmail).toMatch(/already uses/);
    const r = await c
      .post('/api/auth/email')
      .send({ newEmail: fresh.toUpperCase(), password: PASSWORD });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.pendingEmail).toBe(fresh);
    let me = await c.get('/api/auth/me');
    expect(me.body.user).toMatchObject({ email: u.email, pendingEmail: fresh });
    const mail = await lastEmailTo(fresh, 'email_change');
    expect(mail.vars.buttonUrl).toContain('/app/confirm-email?token=');
    const token = tokenFrom(mail.vars.buttonUrl);
    const ok = await anon('/api/auth/email/confirm', { token });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.email).toBe(fresh);
    me = await c.get('/api/auth/me');
    expect(me.body.user).toMatchObject({ email: fresh, emailVerified: true, pendingEmail: null });
    expect(await lastEmailTo(u.email, 'email_changed')).toBeTruthy();
    // The link works once; the new address signs in, the old one doesn't.
    expect((await anon('/api/auth/email/confirm', { token })).status).toBe(400);
    expect((await anon('/api/auth/login', { email: fresh, password: PASSWORD })).status).toBe(200);
    expect((await anon('/api/auth/login', { email: u.email, password: PASSWORD })).status).toBe(
      401,
    );
  });

  it('cancels a pending email change', async () => {
    const u = await makeUser();
    const c = await loginAs(u);
    const fresh = uniqueEmail();
    await c.post('/api/auth/email').send({ newEmail: fresh, password: PASSWORD }).expect(200);
    const token = tokenFrom((await lastEmailTo(fresh, 'email_change')).vars.buttonUrl);
    await c.delete('/api/auth/email').expect(200);
    expect((await c.get('/api/auth/me')).body.user.pendingEmail).toBeNull();
    const res = await (await agent()).post('/api/auth/email/confirm').send({ token });
    expect(res.status).toBe(400);
  });
});
