/** D-206: the business's own Growth Agent emails, Pro and up, previewed and approved before use. */
import { describe, expect, it } from 'vitest';
import { makeUser, loginAs, db } from '../helpers/index.js';
import { fillTemplate, writeEmail, LINK } from '../../src/modules/growth/compose.js';
import { getAgent, runAgent } from '../../src/modules/growth/service.js';
import { agentTemplates } from '../../src/modules/growth/templates.js';
import { newPublicId } from '../../src/lib/ids.js';

const TPL = {
  mode: 'template',
  steps: {
    1: {
      subject: 'Hello {business}',
      body: '{greeting}\n\nWe help {category}s in {city}. {{link}}\n\n{sender} at {my_business}',
    },
  },
};

describe('own email templates', () => {
  it('fills in the words and always keeps the tracked link', () => {
    const p = {
      name: 'Bright Dental',
      category: 'dentist',
      city: 'Abuja',
      contact_name: 'Dr Ada Obi',
      source: 'discovery',
    };
    const out = fillTemplate(TPL.steps[1], p, { senderName: 'Musa' }, { name: 'Smile Co' });
    expect(out.subject).toBe('Hello Bright Dental');
    expect(out.body).toContain('Hi Ada,');
    expect(out.body).toContain('in Abuja');
    expect(out.body).toContain(`${LINK}\n\nMusa at Smile Co`);
    const bare = fillTemplate({ subject: 'Hi', body: 'No link here {unknown}' }, p, {});
    expect(bare.body).toContain('{unknown}');
    expect(bare.body.endsWith(LINK)).toBe(true);
  });

  it('uses the template for its step and the normal writer for empty steps', async () => {
    const owner = await makeUser({ name: 'Tpl Writer', plan: 'pro' });
    const p = {
      name: 'Lagos Gym',
      category: 'gym',
      city: 'Lagos',
      source: 'discovery',
      signals: '{}',
      evidence: '[]',
    };
    const s = {
      offer: 'Online bookings',
      steps: 2,
      ownTemplates: { mode: 'template', steps: TPL.steps },
    };
    const one = await writeEmail(owner.ws, p, s, 1);
    expect(one).toMatchObject({ subject: 'Hello Lagos Gym', fromTemplate: true, aiWritten: false });
    const two = await writeEmail(owner.ws, p, s, 2, { subject: one.subject });
    expect(two.fromTemplate).toBeFalsy();
  });

  it('is locked below Pro', async () => {
    const owner = await makeUser({ name: 'Growth Plan Shop', plan: 'growth' });
    const a = await loginAs(owner);
    const W = (x) => `/api/w/${owner.ws.public_id}${x}`;
    const r = await a.get(W('/growth/templates'));
    expect(r.status).toBe(200);
    expect(r.body.allowed).toBe(false);
    const put = await a.put(W('/growth/templates')).send(TPL);
    expect(put.status).toBe(402);
    expect(put.body.error.code).toBe('PLAN_FEATURE');
    expect((await a.post(W('/growth/templates/preview')).send(TPL)).status).toBe(402);
    // Turning them off is always allowed.
    expect((await a.put(W('/growth/templates')).send({ mode: 'ai', steps: {} })).status).toBe(200);
  });

  it('holds first emails until approved, and every edit needs a new approval', async () => {
    const owner = await makeUser({ name: 'Pro Tpl Shop', plan: 'pro' });
    const a = await loginAs(owner);
    const W = (x) => `/api/w/${owner.ws.public_id}${x}`;
    let r = await a.put(W('/growth/templates')).send(TPL);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({
      allowed: true,
      mode: 'template',
      reviewed: false,
      needsReview: true,
    });

    // Preview with no prospects yet: an example business, the template filled in.
    r = await a.post(W('/growth/templates/preview')).send({});
    expect(r.status).toBe(200);
    expect(r.body.prospect.sample).toBe(true);
    expect(r.body.emails[0]).toMatchObject({
      subject: 'Hello Bright Dental Clinic',
      fromTemplate: true,
    });
    expect(r.body.emails[0].body).not.toContain('{{link}}');

    // A due prospect is not written to while the template waits for review.
    const agent = await getAgent(owner.ws);
    await db('growth_agents').where({ id: agent.id }).update({ status: 'running' });
    await db('growth_prospects').insert({
      public_id: newPublicId(),
      workspace_id: owner.ws.id,
      agent_id: agent.id,
      name: 'Due Salon',
      source: 'discovery',
      token: 'tpl-test-token-due-salon',
      email: 'hello@due-salon.test',
      domain: 'due-salon.test',
      status: 'qualified',
      step: 0,
      next_send_at: new Date(Date.now() - 60_000),
    });
    const fresh = await db('growth_agents').where({ id: agent.id }).first();
    const run = await runAgent(fresh, { ignoreHours: true });
    expect(run.templateReview).toBe(true);
    expect(
      await db('growth_messages').where({ workspace_id: owner.ws.id }).count({ n: '*' }),
    ).toEqual([{ n: 0 }]);

    r = await a.post(W('/growth/templates/approve'));
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ reviewed: true, needsReview: false });
    let st = await agentTemplates(
      owner.ws,
      json((await db('growth_agents').where({ id: agent.id }).first()).settings),
    );
    expect(st.hold).toBe(false);
    expect(st.use.mode).toBe('template');

    // Saving the same text keeps the approval; a change needs a new one.
    r = await a.put(W('/growth/templates')).send(TPL);
    expect(r.body.reviewed).toBe(true);
    r = await a
      .put(W('/growth/templates'))
      .send({ ...TPL, steps: { 1: { ...TPL.steps[1], subject: 'Changed {business}' } } });
    expect(r.body).toMatchObject({ reviewed: false, needsReview: true });
    expect((await a.get(W('/growth'))).body.templates.needsReview).toBe(true);

    // After a downgrade the templates are simply not used (no hold, the AI writes).
    await a.post(W('/growth/templates/approve'));
    const growth = await db('plans').where({ code: 'growth' }).first('id');
    await db('workspaces').where({ id: owner.ws.id }).update({ plan_id: growth.id });
    st = await agentTemplates(
      { ...owner.ws, plan_id: growth.id },
      json((await db('growth_agents').where({ id: agent.id }).first()).settings),
    );
    expect(st).toEqual({ use: null, hold: false });
  });
});

function json(v) {
  return typeof v === 'string' ? JSON.parse(v) : v;
}
