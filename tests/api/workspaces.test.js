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
} from '../helpers/index.js';

describe('workspaces, members and invitations', () => {
  beforeEach(resetState);

  it('creates and updates workspaces with validation', async () => {
    const { email } = await makeUser({ workspace: false });
    const a = await loginAs({ email });
    const c = await a
      .post('/api/workspaces')
      .send({ name: 'Lagos Bakery', industry: 'restaurant', country: 'NG' });
    expect(c.status).toBe(201);
    const id = c.body.workspace.id;
    expect((await a.patch(`/api/w/${id}`).send({ timezone: 'Mars/Olympus' })).status).toBe(422);
    expect((await a.patch(`/api/w/${id}`).send({ websiteUrl: 'javascript:alert(1)' })).status).toBe(
      422,
    );
    const u = await a
      .patch(`/api/w/${id}`)
      .send({ name: 'Lagos Bakery & Cafe', websiteUrl: 'https://bakery.example' });
    expect(u.body.workspace).toMatchObject({
      name: 'Lagos Bakery & Cafe',
      websiteUrl: 'https://bakery.example',
    });
    const ov = await a.get(`/api/w/${id}/overview`);
    expect(ov.body.checklist.find((c2) => c2.key === 'website').done).toBe(true);
  });

  it('invites a member who accepts with the matching account', async () => {
    const owner = await makeUser({ name: 'Owner One' });
    const a = await loginAs(owner);
    const ws = owner.ws.public_id;
    const invitee = uniqueEmail('invitee');
    expect(
      (await a.post(`/api/w/${ws}/invitations`).send({ email: invitee, role: 'agent' })).status,
    ).toBe(201);
    expect((await a.get(`/api/w/${ws}/invitations`)).body.invitations[0].email).toBe(invitee);
    const token = tokenFrom((await lastEmailTo(invitee, 'invitation')).vars.buttonUrl);

    const preview = await (await agent()).get(`/api/auth/invitations/${token}`);
    expect(preview.body).toMatchObject({ email: invitee, role: 'agent', hasAccount: false });

    // Wrong account can't accept.
    const stranger = await makeUser();
    const s = await loginAs(stranger);
    expect((await s.post('/api/auth/invitations/accept').send({ token })).status).toBe(403);

    // Register with the invite token: joins the workspace, no extra workspace created.
    const b = await agent();
    const reg = await b
      .post('/api/auth/register')
      .send({ name: 'New Agent', email: invitee, password: PASSWORD, inviteToken: token });
    expect(reg.status).toBe(201);
    expect(reg.body.workspaces.map((w) => w.id)).toEqual([ws]);
    expect(reg.body.workspaces[0].role).toBe('agent');
    expect(reg.body.user.emailVerified).toBe(true);
  });

  it('enforces role rules', async () => {
    const owner = await makeUser();
    const ws = owner.ws;
    const admin = await makeUser({ workspace: false });
    const agentUser = await makeUser({ workspace: false });
    const viewer = await makeUser({ workspace: false });
    await db('workspace_members').insert([
      { workspace_id: ws.id, user_id: admin.user.id, role: 'admin' },
      { workspace_id: ws.id, user_id: agentUser.user.id, role: 'agent' },
      { workspace_id: ws.id, user_id: viewer.user.id, role: 'viewer' },
    ]);
    const o = await loginAs(owner);
    const ad = await loginAs(admin);
    const ag = await loginAs(agentUser);
    const vw = await loginAs(viewer);
    const base = `/api/w/${ws.public_id}`;

    expect(
      (await vw.post(`${base}/invitations`).send({ email: uniqueEmail(), role: 'agent' })).status,
    ).toBe(403);
    expect((await ag.patch(base).send({ name: 'Hacked' })).status).toBe(403);
    expect((await vw.get(`${base}/members`)).status).toBe(200);
    // Admins can't touch the owner or promote to owner.
    expect(
      (await ad.patch(`${base}/members/${owner.user.public_id}`).send({ role: 'agent' })).status,
    ).toBe(403);
    expect(
      (await ad.patch(`${base}/members/${agentUser.user.public_id}`).send({ role: 'owner' }))
        .status,
    ).toBe(403);
    expect(
      (await ad.patch(`${base}/members/${agentUser.user.public_id}`).send({ role: 'viewer' }))
        .status,
    ).toBe(200);
    // The last owner can't be demoted or removed.
    expect(
      (await o.patch(`${base}/members/${owner.user.public_id}`).send({ role: 'admin' })).body.error
        .code,
    ).toBe('LAST_OWNER');
    expect((await o.delete(`${base}/members/${owner.user.public_id}`)).body.error.code).toBe(
      'LAST_OWNER',
    );
    // Members can leave on their own; only owners delete the workspace.
    expect((await vw.delete(`${base}/members/${viewer.user.public_id}`)).status).toBe(200);
    expect((await ad.delete(base).send({ confirm: ws.name })).status).toBe(403);
    expect((await o.delete(base).send({ confirm: 'wrong' })).status).toBe(422);
    expect((await o.delete(base).send({ confirm: ws.name })).status).toBe(200);
    expect((await o.get(base)).status).toBe(404);
  });

  it('enforces the plan seat limit at the point of need', async () => {
    const owner = await makeUser({ plan: 'free' });
    const a = await loginAs(owner);
    const res = await a
      .post(`/api/w/${owner.ws.public_id}/invitations`)
      .send({ email: uniqueEmail(), role: 'agent' });
    expect(res.status).toBe(402);
    expect(res.body.error).toMatchObject({ code: 'PLAN_LIMIT', cta: ['upgrade'] });
  });

  it('lists and marks notifications as read', async () => {
    const owner = await makeUser();
    const { notify } = await import('../../src/modules/notifications/service.js');
    await notify({
      userId: owner.user.id,
      workspaceId: owner.ws.id,
      type: 't',
      title: 'Hello there',
    });
    const a = await loginAs(owner);
    const list = await a.get(`/api/w/${owner.ws.public_id}/notifications`);
    expect(list.body.unread).toBe(1);
    await a.post(`/api/w/${owner.ws.public_id}/notifications/read`).send({});
    expect((await a.get(`/api/w/${owner.ws.public_id}/notifications`)).body.unread).toBe(0);
  });
});
