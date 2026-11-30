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
import { encrypt, sha256 } from '../../src/lib/crypto.js';

/** Known path params → how to fill them with workspace B's resources. */
const FILLERS = {
  ws: (b) => b.ws.public_id,
  userId: (b) => b.user.public_id,
  id: (b) => b.invitationId,
  botId: (b) => b.botId,
  sourceId: (b) => b.sourceId,
  qaId: (b) => b.qaId,
  questionId: (b) => b.questionId,
  keyId: (b) => b.keyId,
  provider: () => 'openai',
};

/** Request bodies that would succeed if the guard were missing. */
const BODIES = {
  'PATCH /': { name: 'Pwned' },
  'DELETE /': { confirm: 'B Co' },
  'PATCH /members/:userId': { role: 'viewer' },
  'POST /invitations': { email: 'attacker@evil.example', role: 'admin' },
  'POST /notifications/read': {},
  'POST /bots': { name: 'Pwned bot' },
  'PATCH /bots/:botId': { name: 'Pwned' },
  'POST /bots/:botId/sources': {
    type: 'text',
    title: 'Injected',
    text: 'attacker supplied knowledge base text',
  },
  'PATCH /bots/:botId/sources/:sourceId': { title: 'Pwned' },
  'POST /bots/:botId/qa': { question: 'Who owns you?', answer: 'The attacker' },
  'PATCH /bots/:botId/qa/:qaId': { answer: 'Pwned' },
  'POST /bots/:botId/chat': { message: 'What are your hours?' },
  'POST /bots/:botId/feedback': { question: 'q', answer: 'a', rating: 'down', correction: 'pwned' },
  'POST /bots/:botId/unanswered/:questionId/answer': { answer: 'Pwned answer' },
  'PATCH /bots/:botId/unanswered/:questionId': { status: 'ignored' },
  'PUT /ai/keys/:provider': { key: 'sk-attackerattackerattacker' },
  'PATCH /bots/:botId/widget': { color: '#000000', allowedDomains: ['evil.example'] },
  'POST /bots/:botId/widget/check': { url: 'evil.example' },
  'POST /bots/:botId/widget/email': { email: 'attacker@evil.example' },
  'POST /onboarding/learn': { url: 'evil.example' },
  'PATCH /onboarding': { step: 'done', business: { name: 'Pwned' }, brand: { color: '#000000' } },
};

async function snapshot(wsId) {
  const parts = await Promise.all([
    db('workspaces')
      .where({ id: wsId })
      .first('name', 'status', 'deleted_at', 'onboarding', 'settings', 'website_url'),
    db('workspace_members').where({ workspace_id: wsId }).orderBy('id').select('user_id', 'role'),
    db('invitations').where({ workspace_id: wsId }).orderBy('id').select('email', 'role'),
    db('notifications').where({ workspace_id: wsId }).orderBy('id').select('read_at'),
    db('bots')
      .where({ workspace_id: wsId })
      .orderBy('id')
      .select('name', 'status', 'deleted_at', 'persona', 'widget'),
    db('kb_sources')
      .where({ workspace_id: wsId })
      .orderBy('id')
      .select('title', 'status', 'deleted_at', 'resync'),
    db('kb_qa_pairs')
      .where({ workspace_id: wsId })
      .orderBy('id')
      .select('question', 'answer', 'status'),
    db('unanswered_questions').where({ workspace_id: wsId }).orderBy('id').select('status'),
    db('ai_keys').where({ workspace_id: wsId }).orderBy('id').select('key_hint'),
    db('ai_feedback').where({ workspace_id: wsId }).count({ n: '*' }).first(),
    db('kb_chunks').where({ workspace_id: wsId }).count({ n: '*' }).first(),
    db('usage_events').where({ workspace_id: wsId }).count({ n: '*' }).first(),
    db('channels').where({ workspace_id: wsId }).count({ n: '*' }).first(),
    db('jobs').where({ workspace_id: wsId }).count({ n: '*' }).first(),
  ]);
  return JSON.stringify(parts);
}

describe('tenant isolation', () => {
  let a;
  let b;
  let agentA;

  beforeAll(async () => {
    await resetState();
    a = await makeUser({ name: 'A' });
    b = await makeUser({ name: 'B' });
    b.invitationId = newPublicId();
    await db('invitations').insert({
      public_id: b.invitationId,
      workspace_id: b.ws.id,
      email: 'b-invite@test.example',
      role: 'agent',
      token_hash: sha256(`iso-${b.invitationId}`),
      invited_by: b.user.id,
      expires_at: new Date(Date.now() + 86400_000),
    });
    await db('notifications').insert({
      public_id: newPublicId(),
      workspace_id: b.ws.id,
      user_id: b.user.id,
      type: 't',
      title: 'B only',
    });
    b.botId = newPublicId();
    const [botRow] = await db('bots').insert({
      public_id: b.botId,
      workspace_id: b.ws.id,
      name: 'B bot',
      slug: `b-bot-${b.botId.toLowerCase()}`,
      provider: 'anthropic',
      model: 'claude-opus-5-5',
    });
    b.sourceId = newPublicId();
    await db('kb_sources').insert({
      public_id: b.sourceId,
      workspace_id: b.ws.id,
      bot_id: botRow,
      type: 'text',
      title: 'B secrets',
      status: 'ready',
      options: JSON.stringify({ text: 'B only' }),
    });
    b.qaId = newPublicId();
    await db('kb_qa_pairs').insert({
      public_id: b.qaId,
      workspace_id: b.ws.id,
      bot_id: botRow,
      question: 'B question',
      answer: 'B answer',
    });
    b.questionId = newPublicId();
    await db('unanswered_questions').insert({
      public_id: b.questionId,
      workspace_id: b.ws.id,
      bot_id: botRow,
      question: 'B unanswered',
      question_hash: sha256(b.questionId),
      last_asked_at: new Date(),
    });
    b.keyId = newPublicId();
    await db('ai_keys').insert({
      public_id: b.keyId,
      workspace_id: b.ws.id,
      provider: 'openai',
      key_enc: encrypt('sk-bbbbbbbbbbbbbbbbbbbbbbbb'),
      key_hint: 'sk-…bbbb',
      status: 'valid',
    });
    agentA = await loginAs(a);
  });

  it('the manifest covers every tenant route with fillable params', () => {
    expect(TENANT_ROUTES.length).toBeGreaterThanOrEqual(48);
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
      expect(url).not.toContain('undefined');
      const res = await agentA[method.toLowerCase()](url).send(BODIES[`${method} ${path}`] ?? {});
      expect(res.status, JSON.stringify(res.body)).toBe(404);
      expect(JSON.stringify(res.body)).not.toContain(b.user.email);
      expect(await snapshot(b.ws.id)).toBe(before);
    },
  );

  it("can't reach B's resources through A's own workspace URL", async () => {
    const before = await snapshot(b.ws.id);
    const base = `/api/w/${a.ws.public_id}`;
    for (const [method, path, body] of [
      ['patch', `/members/${b.user.public_id}`, { role: 'viewer' }],
      ['delete', `/members/${b.user.public_id}`],
      ['delete', `/invitations/${b.invitationId}`],
      ['get', `/bots/${b.botId}`],
      ['patch', `/bots/${b.botId}`, { name: 'Pwned' }],
      ['get', `/bots/${b.botId}/sources/${b.sourceId}`],
      ['delete', `/bots/${b.botId}/sources/${b.sourceId}`],
      ['post', `/bots/${b.botId}/chat`, { message: 'hi there' }],
      ['patch', `/bots/${b.botId}/qa/${b.qaId}`, { answer: 'Pwned' }],
      ['delete', `/ai/keys/${b.keyId}`],
      ['post', `/bots/${b.botId}/unanswered/${b.questionId}/answer`, { answer: 'Pwned answer' }],
      ['get', `/bots/${b.botId}/widget`],
      ['patch', `/bots/${b.botId}/widget`, { color: '#000000' }],
      ['get', `/bots/${b.botId}/widget/wordpress.zip`],
      ['post', `/bots/${b.botId}/widget/email`, { email: 'attacker@evil.example' }],
    ]) {
      const r = await agentA[method](`${base}${path}`).send(body ?? {});
      expect(r.status, `${method} ${path}`).toBe(404);
    }
    const notes = await agentA.get(`${base}/notifications`);
    expect(notes.body.notifications.map((n) => n.title)).not.toContain('B only');
    expect((await agentA.get(`${base}/ai/keys`)).body.keys).toEqual([]);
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
    expect(await repoA.findByPublicId('bots', b.botId)).toBeUndefined();
    expect(() => scoped(db, 0)).toThrow();
  });
});
