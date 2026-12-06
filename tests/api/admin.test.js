import { beforeEach, describe, expect, it } from 'vitest';
import { makeUser, loginAs, resetState, db, freshTotpWindow } from '../helpers/index.js';

const PNG = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6300010000000500010d0a2db40000000049454e44ae426082',
  'hex',
);

describe('admin API', () => {
  beforeEach(async () => {
    await resetState();
    await freshTotpWindow(3);
  });

  it('is closed to workspace users', async () => {
    const u = await makeUser();
    const a = await loginAs(u);
    expect((await a.get('/api/admin/stats')).status).toBe(403);
  });

  it('requires staff to have 2FA turned on', async () => {
    const staff = await makeUser({ platformRole: 'admin', workspace: false });
    const a = await loginAs(staff);
    const res = await a.get('/api/admin/stats');
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('TWO_FACTOR_REQUIRED');
  });

  it('serves stats, users and workspaces to staff with 2FA', async () => {
    const staff = await makeUser({ platformRole: 'admin', workspace: false, twoFactor: true });
    const a = await loginAs(staff);
    const stats = await a.get('/api/admin/stats');
    expect(stats.status).toBe(200);
    expect(stats.body.signupSeries).toHaveLength(30);
    const users = await a.get('/api/admin/users?q=test.example&per=5');
    expect(users.body.rows.length).toBeGreaterThan(0);
    expect(users.body.rows[0]).not.toHaveProperty('password_hash');
    expect((await a.get('/api/admin/workspaces')).body.total).toBeGreaterThan(0);
  });

  it('support staff can read but not change settings', async () => {
    const staff = await makeUser({ platformRole: 'support', workspace: false, twoFactor: true });
    const a = await loginAs(staff);
    expect((await a.get('/api/admin/users')).status).toBe(200);
    expect((await a.put('/api/admin/settings/branding').send({ name: 'X' })).status).toBe(403);
  });

  it('updates settings, stores secrets encrypted and only returns them masked', async () => {
    const staff = await makeUser({ platformRole: 'owner', workspace: false, twoFactor: true });
    const a = await loginAs(staff);
    expect((await a.put('/api/admin/settings/branding').send({ primaryColor: 'red' })).status).toBe(
      422,
    );
    const ok = await a
      .put('/api/admin/settings/branding')
      .send({ name: 'Renamed Brand', primaryColor: '#123456' });
    expect(ok.body.value).toMatchObject({ name: 'Renamed Brand', primaryColor: '#123456' });
    expect((await a.get('/api/public/bootstrap')).body.branding.name).toBe('Renamed Brand');

    const s = await a
      .put('/api/admin/secrets/email.resend.apiKey')
      .send({ value: 're_live_abcdefghijklmnop' });
    expect(s.body.secrets['email.resend.apiKey']).toMatchObject({ set: true, masked: 're_…mnop' });
    const row = await db('platform_settings').where({ key: 'email.resend.apiKey' }).first();
    expect(row.value).toBeNull();
    expect(Buffer.from(row.value_enc).toString('utf8')).not.toContain('re_live');
    const all = await a.get('/api/admin/settings');
    expect(JSON.stringify(all.body)).not.toContain('re_live_abcdefghijklmnop');
    await a.put('/api/admin/secrets/email.resend.apiKey').send({ value: '' });
    await a.put('/api/admin/settings/branding').send({ name: 'Zatai' });
    const audit = await db('audit_logs')
      .where({ action: 'admin.secret.set' })
      .orderBy('id', 'desc')
      .first();
    expect(JSON.stringify(audit)).not.toContain('re_live');
  });

  it('uploads a logo after checking magic bytes', async () => {
    const staff = await makeUser({ platformRole: 'owner', workspace: false, twoFactor: true });
    const a = await loginAs(staff);
    const bad = await a
      .post('/api/admin/branding/upload?kind=logoUrl')
      .set('Content-Type', 'image/png')
      .send(Buffer.from('<?php echo 1; ?>'));
    expect(bad.status).toBe(415);
    const ok = await a
      .post('/api/admin/branding/upload?kind=logoUrl')
      .set('Content-Type', 'image/png')
      .send(PNG);
    expect(ok.status).toBe(200);
    expect(ok.body.url).toMatch(/^\/files\/public\/platform\/branding\/.+\.png$/);
    const file = await a.get(ok.body.url);
    expect(file.status).toBe(200);
    expect(file.headers['content-type']).toBe('image/png');
    await a.put('/api/admin/settings/branding').send({ logoUrl: '' });
  });

  it('impersonates a user with an audit trail and blocks admin access meanwhile', async () => {
    const staff = await makeUser({ platformRole: 'support', workspace: false, twoFactor: true });
    const target = await makeUser({ name: 'Target Person' });
    const a = await loginAs(staff);
    expect((await a.post(`/api/admin/users/${target.user.public_id}/impersonate`)).status).toBe(
      200,
    );
    const me = await a.get('/api/auth/me');
    expect(me.body.user.email).toBe(target.email);
    expect(me.body.impersonator.email).toBe(staff.email);
    expect((await a.get('/api/admin/stats')).status).toBe(403);
    expect(
      (await a.post('/api/auth/delete-account').send({ password: 'x', confirm: 'DELETE' })).status,
    ).toBe(403);
    const stop = await a.post('/api/auth/stop-impersonating');
    expect(stop.body.returnTo).toContain(target.user.public_id);
    expect((await a.get('/api/auth/me')).body.user.email).toBe(staff.email);
    const actions = await db('audit_logs')
      .where({ target_id: target.user.public_id })
      .pluck('action');
    expect(actions).toEqual(
      expect.arrayContaining(['admin.impersonation_started', 'admin.impersonation_ended']),
    );
  });

  it('suspends a workspace and changes its plan', async () => {
    const staff = await makeUser({ platformRole: 'admin', workspace: false, twoFactor: true });
    const owner = await makeUser();
    const a = await loginAs(staff);
    expect(
      (
        await a
          .patch(`/api/admin/workspaces/${owner.ws.public_id}`)
          .send({ status: 'suspended', planCode: 'pro' })
      ).status,
    ).toBe(200);
    const o = await loginAs(owner);
    expect((await o.get(`/api/w/${owner.ws.public_id}`)).body.workspace.plan.code).toBe('pro');
    expect(
      (await o.patch(`/api/w/${owner.ws.public_id}`).send({ name: 'Nope' })).body.error.code,
    ).toBe('WORKSPACE_SUSPENDED');
  });

  it('saves AI settings (plan rules, models, daily cap) with validation', async () => {
    const staff = await makeUser({ platformRole: 'owner', workspace: false, twoFactor: true });
    const a = await loginAs(staff);
    const bad = await a
      .put('/api/admin/settings/ai')
      .send({ models: [{ id: '', provider: 'x', label: '', input: -1, output: 0 }] });
    expect(bad.status).toBe(422);
    const ok = await a.put('/api/admin/settings/ai').send({
      globalKey: { dailyCapUsd: 75, disabledUntil: new Date(Date.now() + 3600_000).toISOString() },
      plans: { starter: { allowGlobal: false, spendCapUsd: 10 } },
      providers: { anthropic: { effort: 'low' } },
    });
    expect(ok.status).toBe(200);
    expect(ok.body.value.globalKey.dailyCapUsd).toBe(75);
    expect(ok.body.value.plans.starter).toMatchObject({ allowGlobal: false, spendCapUsd: 10 });
    expect(ok.body.value.plans.growth.allowGlobal).toBe(true); // untouched plans keep their values
    expect(ok.body.value.providers.anthropic).toMatchObject({
      effort: 'low',
      baseUrl: 'https://api.anthropic.com',
    });
    expect(
      (await a.get('/api/admin/settings')).body.settings.ai.globalKey.disabledUntil,
    ).toBeTruthy();
    await a.put('/api/admin/settings/ai').send({
      globalKey: { dailyCapUsd: 50, disabledUntil: null },
      plans: { starter: { allowGlobal: true, spendCapUsd: 25 } },
      providers: { anthropic: { effort: 'medium' } },
    });
  });

  it('lists jobs and retries dead ones; previews email templates; sends a test email via mock', async () => {
    const staff = await makeUser({ platformRole: 'owner', workspace: false, twoFactor: true });
    const a = await loginAs(staff);
    const [id] = await db('jobs').insert({
      name: 'mail.send',
      queue: 'email',
      payload: '{}',
      status: 'dead',
      attempts: 5,
    });
    expect((await a.get('/api/admin/jobs?status=dead')).body.rows.some((j) => j.id === id)).toBe(
      true,
    );
    expect((await a.post(`/api/admin/jobs/${id}/retry`)).status).toBe(200);
    expect((await a.post(`/api/admin/jobs/${id}/retry`)).status).toBe(409);
    expect((await a.get('/api/admin/email-templates/invitation/preview')).body.html).toContain(
      'Adaeze Couture',
    );
    const t = await a.post('/api/admin/settings/email/test').send({ to: 'me@test.example' });
    expect(t.body).toMatchObject({ ok: true, isMock: true });
    expect((await a.get('/api/admin/system')).body.database.skipLocked).toBe(true);
    // Tests keep uploads in storage/files, inside the app folder: the System page warns (D-086).
    expect((await a.get('/api/admin/system')).body.storage.check).toMatchObject({
      filesInsideApp: true,
      backupsInsideApp: true,
      missing: expect.any(Number),
    });
    expect((await a.get('/api/admin/logs/audit')).status).toBe(200);
  });
});
