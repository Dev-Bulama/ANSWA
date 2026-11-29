/**
 * Tenant isolation: a member of workspace A must never read or change
 * workspace B. Driven by TENANT_ROUTES (generated from the router), so every
 * new /api/w/:ws route is covered automatically, and the meta-test fails if a
 * route uses a path parameter we don't know how to fill.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { makeUser, loginAs, resetState, db } from '../helpers/index.js';
import { TENANT_ROUTES } from '../../src/modules/workspaces/routes.js';
import { scoped } from '../../src/lib/tenantRepo.js';
import { newPublicId } from '../../src/lib/ids.js';
import { sha256 } from '../../src/lib/crypto.js';

/** Known path params → how to fill them with workspace B's resources. */
const FILLERS = {
  ws: (b) => b.ws.public_id,
  userId: (b) => b.user.public_id,
  id: (b) => b.invitationId,
};

/** Request bodies that would succeed if the guard were missing. */
const BODIES = {
  'PATCH /': { name: 'Pwned' },
  'DELETE /': { confirm: 'B Co' },
  'PATCH /members/:userId': { role: 'viewer' },
  'POST /invitations': { email: 'attacker@evil.example', role: 'admin' },
  'POST /notifications/read': {},
};

async function snapshot(wsId) {
  const [w, members, invites, notes] = await Promise.all([
    db('workspaces').where({ id: wsId }).first('name', 'status', 'deleted_at'),
    db('workspace_members').where({ workspace_id: wsId }).orderBy('id').select('user_id', 'role'),
    db('invitations').where({ workspace_id: wsId }).orderBy('id').select('email', 'role'),
    db('notifications').where({ workspace_id: wsId }).orderBy('id').select('read_at'),
  ]);
  return JSON.stringify({ w, members, invites, notes });
}

describe('tenant isolation', () => {
  let a;
  let b;
  let agentA;

  beforeAll(async () => {
    await resetState();
    a = await makeUser({ name: 'A' });
    b = await makeUser({ name: 'B' });
    const inv = newPublicId();
    await db('invitations').insert({
      public_id: inv,
      workspace_id: b.ws.id,
      email: 'b-invite@test.example',
      role: 'agent',
      token_hash: sha256(`iso-${inv}`),
      invited_by: b.user.id,
      expires_at: new Date(Date.now() + 86400_000),
    });
    b.invitationId = inv;
    await db('notifications').insert({
      public_id: newPublicId(),
      workspace_id: b.ws.id,
      user_id: b.user.id,
      type: 't',
      title: 'B only',
    });
    agentA = await loginAs(a);
  });

  it('the manifest covers every tenant route with fillable params', () => {
    expect(TENANT_ROUTES.length).toBeGreaterThanOrEqual(11);
    for (const [, path] of TENANT_ROUTES) {
      for (const param of path.match(/:(\w+)/g) ?? []) {
        expect(FILLERS, `no filler for ${param} in ${path}`).toHaveProperty(param.slice(1));
      }
    }
  });

  it.each(TENANT_ROUTES)(
    '%s /api/w/B%s is refused for a member of A and changes nothing',
    async (method, path) => {
      const before = await snapshot(b.ws.id);
      const url = `/api/w/${b.ws.public_id}${path.replace(/:(\w+)/g, (_, p) => FILLERS[p](b))}`;
      const res = await agentA[method.toLowerCase()](url).send(BODIES[`${method} ${path}`] ?? {});
      expect(res.status, JSON.stringify(res.body)).toBe(404);
      expect(JSON.stringify(res.body)).not.toContain(b.user.email);
      expect(await snapshot(b.ws.id)).toBe(before);
    },
  );

  it("can't reach B's resources through A's own workspace URL", async () => {
    const before = await snapshot(b.ws.id);
    const base = `/api/w/${a.ws.public_id}`;
    expect(
      (await agentA.patch(`${base}/members/${b.user.public_id}`).send({ role: 'viewer' })).status,
    ).toBe(404);
    expect((await agentA.delete(`${base}/members/${b.user.public_id}`)).status).toBe(404);
    expect((await agentA.delete(`${base}/invitations/${b.invitationId}`)).status).toBe(404);
    const notes = await agentA.get(`${base}/notifications`);
    expect(notes.body.notifications.map((n) => n.title)).not.toContain('B only');
    expect(await snapshot(b.ws.id)).toBe(before);
  });

  it('ignores a workspace_id smuggled in the request body', async () => {
    const res = await agentA.post(`/api/w/${a.ws.public_id}/invitations`).send({
      email: 'x@test.example',
      role: 'agent',
      workspace_id: b.ws.id,
      workspaceId: b.ws.public_id,
    });
    expect(res.status).toBe(201);
    expect(
      await db('invitations').where({ email: 'x@test.example' }).pluck('workspace_id'),
    ).toEqual([a.ws.id]);
  });

  it('unauthenticated requests get 401, malformed ids 404', async () => {
    const { agent } = await import('../helpers/index.js');
    const anon = await agent();
    expect((await anon.get(`/api/w/${b.ws.public_id}`)).status).toBe(401);
    expect((await agentA.get('/api/w/not-a-ulid')).status).toBe(404);
  });

  it('scoped() repo forces workspace_id on reads and inserts', async () => {
    const repoA = scoped(db, Number(a.ws.id));
    const rows = await repoA.table('workspace_members').select('workspace_id');
    expect(rows.every((r) => Number(r.workspace_id) === Number(a.ws.id))).toBe(true);
    const pid = newPublicId();
    await repoA.insert('notifications', {
      public_id: pid,
      user_id: a.user.id,
      type: 't',
      title: 'x',
      workspace_id: b.ws.id,
    });
    expect(Number((await db('notifications').where({ public_id: pid }).first()).workspace_id)).toBe(
      Number(a.ws.id),
    );
    expect(await repoA.findByPublicId('invitations', b.invitationId)).toBeUndefined();
    expect(() => scoped(db, 0)).toThrow();
  });
});
