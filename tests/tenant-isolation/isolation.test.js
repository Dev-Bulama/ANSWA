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
  conversationId: (b) => b.conversationId,
  cannedId: (b) => b.cannedId,
  contactId: (b) => b.contactId,
  tagId: (b) => b.tagId,
  fieldId: (b) => b.fieldId,
  segmentId: (b) => b.segmentId,
  pipelineId: (b) => b.pipelineId,
  dealId: (b) => b.dealId,
  taskId: (b) => b.taskId,
  webhookId: (b) => b.webhookId,
  deliveryId: (b) => b.deliveryId,
  channelId: (b) => b.channelId,
  templateId: (b) => b.templateId,
  regId: (b) => b.regId,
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
  'PATCH /inbox/conversations/:conversationId': { status: 'closed', botPaused: false },
  'POST /inbox/conversations/:conversationId/messages': { body: 'pwned reply' },
  'POST /inbox/conversations/:conversationId/copilot': { action: 'summarise' },
  'PATCH /inbox/settings': { assignment: 'round_robin' },
  'POST /canned-responses': { shortcut: 'pwn', title: 'x', body: 'y' },
  'PATCH /canned-responses/:cannedId': { body: 'pwned' },
  'POST /contacts': { name: 'Injected' },
  'PATCH /contacts/:contactId': { name: 'Pwned', lifecycle: 'customer' },
  'POST /contacts/:contactId/merge': { otherId: '01ARZ3NDEKTSV4RRFFQ69G5FAV' },
  'PUT /contacts/:contactId/tags': { tagIds: [] },
  'POST /contacts/:contactId/notes': { body: 'pwned' },
  'POST /contacts/:contactId/consents': { channel: 'sms', status: 'granted' },
  'POST /contacts/import': { csv: 'name\nx', mapping: { name: 'name' } },
  'POST /tags': { name: 'pwned' },
  'PATCH /tags/:tagId': { name: 'pwned' },
  'POST /contact-fields': { label: 'Pwned', type: 'text' },
  'PATCH /contact-fields/:fieldId': { label: 'Pwned' },
  'POST /segments': { name: 'Pwned', filters: {} },
  'PATCH /segments/:segmentId': { name: 'Pwned' },
  'PATCH /crm/settings': { scoring: { email: 50 } },
  'POST /pipelines': { name: 'Pwned' },
  'PATCH /pipelines/:pipelineId': { name: 'Pwned' },
  'POST /deals': { title: 'Pwned', stageId: '01ARZ3NDEKTSV4RRFFQ69G5FAV' },
  'PATCH /deals/:dealId': { title: 'Pwned' },
  'POST /tasks': { title: 'Pwned' },
  'PATCH /tasks/:taskId': { completed: true },
  'POST /webhooks': { url: 'https://evil.example/hook', events: ['lead.captured'] },
  'PATCH /webhooks/:webhookId': { url: 'https://evil.example/hook2', enabled: false },
  'PUT /integrations/google-sheets': {
    demo: true,
    spreadsheetId: 'pwnedsheet123',
    events: ['lead.captured'],
  },
  'POST /channels/connect': { provider: 'demo', type: 'sms' },
  'PATCH /channels/:channelId': { name: 'Pwned', botId: null },
  'POST /channels/:channelId/simulate': { text: 'pwned inbound' },
  'POST /channels/:channelId/templates': {
    name: 'pwned_tpl',
    category: 'UTILITY',
    body: 'Hello from the attacker',
    submit: true,
  },
  'PATCH /templates/:templateId': { name: 'b_tpl', category: 'UTILITY', body: 'Pwned body text' },
  'POST /inbox/conversations/:conversationId/template': {
    templateId: '01ARZ3NDEKTSV4RRFFQ69G5FAV',
  },
  'POST /sms-registrations': { kind: 'toll_free' },
  'PATCH /sms-registrations/:regId': { kind: 'toll_free', data: { businessName: 'Pwned' } },
  'PUT /notification-prefs': { prefs: { handoff: { email: false } } },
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
    db('channels')
      .where({ workspace_id: wsId })
      .orderBy('id')
      .select('name', 'status', 'bot_id', 'webhook_secret'),
    db('wa_templates')
      .where({ workspace_id: wsId })
      .orderBy('id')
      .select('name', 'status', 'components'),
    db('sms_registrations').where({ workspace_id: wsId }).orderBy('id').select('status', 'data'),
    db('inbound_events')
      .join('channels', 'channels.id', 'inbound_events.channel_id')
      .where('channels.workspace_id', wsId)
      .count({ n: '*' })
      .first(),
    db('conversations')
      .where({ workspace_id: wsId })
      .orderBy('id')
      .select('status', 'assigned_user_id', 'bot_paused', 'unread', 'priority'),
    db('messages').where({ workspace_id: wsId }).count({ n: '*' }).first(),
    db('contacts')
      .where({ workspace_id: wsId })
      .orderBy('id')
      .select('name', 'lifecycle', 'deleted_at', 'lead_score'),
    db('canned_responses').where({ workspace_id: wsId }).orderBy('id').select('body', 'uses'),
    db('tags').where({ workspace_id: wsId }).orderBy('id').select('name'),
    db('contact_tags').where({ workspace_id: wsId }).count({ n: '*' }).first(),
    db('contact_fields').where({ workspace_id: wsId }).orderBy('id').select('label'),
    db('segments').where({ workspace_id: wsId }).orderBy('id').select('name'),
    db('consents').where({ workspace_id: wsId }).count({ n: '*' }).first(),
    db('pipelines').where({ workspace_id: wsId }).orderBy('id').select('name'),
    db('pipeline_stages').where({ workspace_id: wsId }).count({ n: '*' }).first(),
    db('deals')
      .where({ workspace_id: wsId })
      .orderBy('id')
      .select('title', 'deleted_at', 'stage_id'),
    db('tasks').where({ workspace_id: wsId }).orderBy('id').select('title', 'completed_at'),
    db('activities').where({ workspace_id: wsId }).count({ n: '*' }).first(),
    db('webhooks')
      .where({ workspace_id: wsId })
      .orderBy('id')
      .select('url', 'enabled', 'secret_enc'),
    db('webhook_deliveries').where({ workspace_id: wsId }).count({ n: '*' }).first(),
    db('integrations').where({ workspace_id: wsId }).count({ n: '*' }).first(),
    db('notification_prefs').where({ workspace_id: wsId }).count({ n: '*' }).first(),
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
    // Phase 4: inbox + CRM resources in B.
    const [chId] = await db('channels').insert({
      public_id: newPublicId(),
      workspace_id: b.ws.id,
      type: 'web',
      provider: 'widget',
      name: 'B web',
      bot_id: botRow,
      external_id: b.botId,
    });
    b.contactId = newPublicId();
    const [contactRow] = await db('contacts').insert({
      public_id: b.contactId,
      workspace_id: b.ws.id,
      name: 'B contact',
      email: 'b-contact@test.example',
    });
    b.conversationId = newPublicId();
    const [convRow] = await db('conversations').insert({
      public_id: b.conversationId,
      workspace_id: b.ws.id,
      channel_id: chId,
      contact_id: contactRow,
      bot_id: botRow,
      status: 'open',
      last_message_at: new Date(),
    });
    await db('messages').insert({
      public_id: newPublicId(),
      workspace_id: b.ws.id,
      conversation_id: convRow,
      direction: 'in',
      sender: 'contact',
      body: 'B secret message',
    });
    b.cannedId = newPublicId();
    await db('canned_responses').insert({
      public_id: b.cannedId,
      workspace_id: b.ws.id,
      shortcut: 'b',
      title: 'B',
      body: 'B canned',
    });
    b.tagId = newPublicId();
    await db('tags').insert({ public_id: b.tagId, workspace_id: b.ws.id, name: 'B tag' });
    b.fieldId = newPublicId();
    await db('contact_fields').insert({
      public_id: b.fieldId,
      workspace_id: b.ws.id,
      key: 'b_field',
      label: 'B field',
      type: 'text',
    });
    b.segmentId = newPublicId();
    await db('segments').insert({
      public_id: b.segmentId,
      workspace_id: b.ws.id,
      name: 'B seg',
      filters: '{}',
    });
    b.pipelineId = newPublicId();
    const [pipeRow] = await db('pipelines').insert({
      public_id: b.pipelineId,
      workspace_id: b.ws.id,
      name: 'B pipe',
    });
    const [stageRow] = await db('pipeline_stages').insert({
      public_id: newPublicId(),
      workspace_id: b.ws.id,
      pipeline_id: pipeRow,
      name: 'B stage',
    });
    b.dealId = newPublicId();
    await db('deals').insert({
      public_id: b.dealId,
      workspace_id: b.ws.id,
      pipeline_id: pipeRow,
      stage_id: stageRow,
      contact_id: contactRow,
      title: 'B deal',
      currency: 'NGN',
    });
    b.taskId = newPublicId();
    await db('tasks').insert({
      public_id: b.taskId,
      workspace_id: b.ws.id,
      title: 'B task',
      contact_id: contactRow,
    });
    b.webhookId = newPublicId();
    const [hookRow] = await db('webhooks').insert({
      public_id: b.webhookId,
      workspace_id: b.ws.id,
      url: 'https://b.example/hook',
      events: '["lead.captured"]',
      secret_enc: encrypt('whsec_b'),
    });
    b.deliveryId = newPublicId();
    await db('webhook_deliveries').insert({
      public_id: b.deliveryId,
      workspace_id: b.ws.id,
      webhook_id: hookRow,
      event: 'lead.captured',
      payload: '{"data":{}}',
    });
    b.channelId = newPublicId();
    const [chRow] = await db('channels').insert({
      public_id: b.channelId,
      workspace_id: b.ws.id,
      type: 'whatsapp',
      provider: 'demo',
      name: 'B WhatsApp',
      external_id: `demo_${b.channelId}`,
      address: '+15550009999',
      webhook_secret: 'b-secret',
    });
    b.templateId = newPublicId();
    await db('wa_templates').insert({
      public_id: b.templateId,
      workspace_id: b.ws.id,
      channel_id: chRow,
      name: 'b_tpl',
      language: 'en',
      category: 'UTILITY',
      status: 'draft',
      components: JSON.stringify({ body: 'B template body', buttons: [] }),
      examples: '[]',
    });
    b.regId = newPublicId();
    await db('sms_registrations').insert({
      public_id: b.regId,
      workspace_id: b.ws.id,
      kind: 'a2p_10dlc',
      data: JSON.stringify({ businessName: 'B Co' }),
    });
    agentA = await loginAs(a);
  });

  it('the manifest covers every tenant route with fillable params', () => {
    expect(TENANT_ROUTES.length).toBeGreaterThanOrEqual(140);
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
      ['get', `/inbox/conversations/${b.conversationId}`],
      ['patch', `/inbox/conversations/${b.conversationId}`, { status: 'closed' }],
      ['post', `/inbox/conversations/${b.conversationId}/messages`, { body: 'pwned' }],
      ['get', `/contacts/${b.contactId}`],
      ['patch', `/contacts/${b.contactId}`, { name: 'Pwned' }],
      ['get', `/contacts/${b.contactId}/export`],
      ['delete', `/contacts/${b.contactId}`],
      ['put', `/contacts/${b.contactId}/tags`, { tagIds: [b.tagId] }],
      ['get', `/deals/${b.dealId}`],
      ['patch', `/deals/${b.dealId}`, { title: 'Pwned' }],
      ['patch', `/tasks/${b.taskId}`, { completed: true }],
      ['get', `/pipelines/${b.pipelineId}/board`],
      ['patch', `/webhooks/${b.webhookId}`, { enabled: false }],
      ['get', `/webhooks/${b.webhookId}/deliveries`],
      ['patch', `/canned-responses/${b.cannedId}`, { body: 'Pwned' }],
      ['patch', `/bots/${b.botId}/widget`, { color: '#000000' }],
      ['get', `/bots/${b.botId}/widget/wordpress.zip`],
      ['post', `/bots/${b.botId}/widget/email`, { email: 'attacker@evil.example' }],
      ['get', `/channels/${b.channelId}`],
      ['patch', `/channels/${b.channelId}`, { name: 'Pwned' }],
      ['delete', `/channels/${b.channelId}`],
      ['post', `/channels/${b.channelId}/simulate`, { text: 'pwned' }],
      ['get', `/channels/${b.channelId}/templates`],
      ['post', `/templates/${b.templateId}/submit`],
      ['delete', `/templates/${b.templateId}`],
      ['post', `/sms-registrations/${b.regId}/submit`],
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

describe('tenant isolation: cross-references inside A', () => {
  it("A can't attach B's contact, tag, stage or conversation to A's own records", async () => {
    const { makeUser: mk, loginAs: la } = await import('../helpers/index.js');
    const x = await mk({ name: 'X' });
    const y = await mk({ name: 'Y' });
    const ax = await la(x);
    const ay = await la(y);
    const yContact = (await ay.post(`/api/w/${y.ws.public_id}/contacts`).send({ name: 'Y person' }))
      .body.contact;
    const yTag = (await ay.post(`/api/w/${y.ws.public_id}/tags`).send({ name: 'Y tag' })).body.tag;
    const yStage = (await ay.get(`/api/w/${y.ws.public_id}/pipelines`)).body.pipelines[0].stages[0];
    const xContact = (await ax.post(`/api/w/${x.ws.public_id}/contacts`).send({ name: 'X person' }))
      .body.contact;
    const base = `/api/w/${x.ws.public_id}`;
    expect(
      (await ax.put(`${base}/contacts/${xContact.id}/tags`).send({ tagIds: [yTag.id] })).status,
    ).toBe(422);
    expect(
      (await ax.post(`${base}/contacts/${xContact.id}/merge`).send({ otherId: yContact.id }))
        .status,
    ).toBe(404);
    expect((await ax.post(`${base}/deals`).send({ title: 'x', stageId: yStage.id })).status).toBe(
      422,
    );
    const xStage = (await ax.get(`${base}/pipelines`)).body.pipelines[0].stages[0];
    expect(
      (
        await ax
          .post(`${base}/deals`)
          .send({ title: 'x', stageId: xStage.id, contactId: yContact.id })
      ).status,
    ).toBe(422);
    expect(
      (await ax.post(`${base}/tasks`).send({ title: 'x', contactId: yContact.id })).status,
    ).toBe(422);
    expect((await ax.get(`${base}/contacts?tags=${yTag.id}`)).body.contacts).toEqual([]);
    expect(
      (await ax.patch(`${base}/contacts/${xContact.id}`).send({ ownerId: y.user.public_id }))
        .status,
    ).toBe(422);
    // B's bot, template or SMS channel referenced from A's own requests.
    const yBot = (await ay.post(`/api/w/${y.ws.public_id}/bots`).send({ name: 'Y bot' })).body.bot;
    expect(
      (
        await ax
          .post(`${base}/channels/connect`)
          .send({ provider: 'demo', type: 'sms', botId: yBot.id })
      ).status,
    ).toBe(404);
    const yCh = (
      await ay
        .post(`/api/w/${y.ws.public_id}/channels/connect`)
        .send({ provider: 'demo', type: 'sms' })
    ).body.channel;
    expect(
      (await ax.post(`${base}/sms-registrations`).send({ kind: 'toll_free', channelId: yCh.id }))
        .status,
    ).toBe(404);
    const yWa = (
      await ay
        .post(`/api/w/${y.ws.public_id}/channels/connect`)
        .send({ provider: 'demo', type: 'whatsapp' })
    ).body.channel;
    const yTpl = (
      await ay
        .post(`/api/w/${y.ws.public_id}/channels/${yWa.id}/templates`)
        .send({ name: 'y_tpl', category: 'UTILITY', body: 'Hello from Y' })
    ).body.template;
    const xWa = (
      await ax.post(`${base}/channels/connect`).send({ provider: 'demo', type: 'whatsapp' })
    ).body.channel;
    await ax
      .post(`${base}/channels/${xWa.id}/simulate`)
      .send({ from: '+2348039999999', text: 'hi' });
    const { drainJobs: dj, db: d } = await import('../helpers/index.js');
    await dj();
    const xChRow = await d('channels').where({ public_id: xWa.id }).first();
    const xConv = await d('conversations').where({ channel_id: xChRow.id }).first();
    expect(
      (
        await ax
          .post(`${base}/inbox/conversations/${xConv.public_id}/template`)
          .send({ templateId: yTpl.id })
      ).status,
    ).toBe(404);
  });
});
