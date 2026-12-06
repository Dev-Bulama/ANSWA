import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { makeUser, loginAs, resetState, freshTotpWindow, db } from '../helpers/index.js';
import { keyTrialFor, sendTrialNotices } from '../../src/modules/ai/keyTrial.js';
import { globalKeyStatus } from '../../src/modules/ai/metering.js';
import { subscriptionFor } from '../../src/modules/billing/service.js';

const DAY = 86_400_000;

describe('platform-key trial (D-084)', () => {
  let admin;
  beforeEach(async () => {
    await resetState();
    await freshTotpWindow(3);
    const staff = await makeUser({ platformRole: 'owner', workspace: false, twoFactor: true });
    admin = await loginAs(staff);
  });
  afterAll(async () => {
    await admin
      .put('/api/admin/settings/platformKeys')
      .send({ trial: { enabled: false, days: 7 } });
  });

  const wsRow = (ws) => db('workspaces').where({ id: ws.id }).first();

  it('is off by default, then gives non-paying businesses N days from when it was turned on', async () => {
    const owner = await makeUser({ plan: 'free' });
    expect(await keyTrialFor(await wsRow(owner.ws))).toBeNull();

    const on = await admin
      .put('/api/admin/settings/platformKeys')
      .send({ trial: { enabled: true, days: 7, noticeDaysBefore: 2 } });
    expect(on.status).toBe(200);
    expect(on.body.value.trial.startedAt).toBeTruthy();

    const t = await keyTrialFor(await wsRow(owner.ws));
    expect(t.ended).toBe(false);
    expect(t.daysLeft).toBe(7);
    expect((await globalKeyStatus(await wsRow(owner.ws))).allowed).toBe(true);

    // Admin shortens it for one business, then ends it.
    const ws = owner.ws.public_id;
    await admin.patch(`/api/admin/workspaces/${ws}`).send({ platformKeysAddDays: -5 });
    expect((await keyTrialFor(await wsRow(owner.ws))).daysLeft).toBe(2);
    await admin.patch(`/api/admin/workspaces/${ws}`).send({ platformKeysEndNow: true });
    const status = await globalKeyStatus(await wsRow(owner.ws));
    expect(status.allowed).toBe(false);
    expect(status.reason).toMatch(/free trial of the built-in AI ended/);
    expect(status.cta).toContain('add_key');

    // Extending brings it back; the detail page shows the custom date.
    await admin.patch(`/api/admin/workspaces/${ws}`).send({ platformKeysAddDays: 10 });
    const d = await admin.get(`/api/admin/workspaces/${ws}`);
    expect(d.body.keyTrial).toMatchObject({ ended: false, custom: true, daysLeft: 10 });
    expect((await globalKeyStatus(await wsRow(owner.ws))).allowed).toBe(true);

    // Back to the platform default.
    await admin.patch(`/api/admin/workspaces/${ws}`).send({ platformKeysUntil: null });
    expect((await keyTrialFor(await wsRow(owner.ws))).custom).toBe(false);
  });

  it('leaves paying businesses on their plan rules', async () => {
    await admin.put('/api/admin/settings/platformKeys').send({ trial: { enabled: true, days: 1 } });
    const owner = await makeUser({ plan: 'growth' });
    const ws = await wsRow(owner.ws);
    await subscriptionFor(ws);
    await db('subscriptions').where({ workspace_id: ws.id }).update({ status: 'active' });
    expect(await keyTrialFor(ws)).toBeNull();
    await db('workspaces')
      .where({ id: ws.id })
      .update({ platform_keys_until: new Date(Date.now() - DAY) });
    expect((await globalKeyStatus(await wsRow(owner.ws))).allowed).toBe(true);
  });

  it('notifies before the end and at the end, once each, and shows a dashboard banner', async () => {
    await admin.put('/api/admin/settings/platformKeys').send({ trial: { enabled: true, days: 7 } });
    const owner = await makeUser({ plan: 'free' });
    const ws = await wsRow(owner.ws);
    const t = await keyTrialFor(ws);
    const count = (title) =>
      db('notifications')
        .where({ workspace_id: ws.id, type: 'keys_trial' })
        .where('title', 'like', `%${title}%`)
        .count({ n: '*' })
        .first()
        .then((r) => Number(r.n));

    await sendTrialNotices({ now: new Date(t.endsAt.getTime() - 5 * DAY) });
    expect(await count('ends')).toBe(0);
    await sendTrialNotices({ now: new Date(t.endsAt.getTime() - 1.5 * DAY) });
    await sendTrialNotices({ now: new Date(t.endsAt.getTime() - 1 * DAY) });
    expect(await count('ends')).toBe(1);
    await sendTrialNotices({ now: new Date(t.endsAt.getTime() + 3600_000) });
    await sendTrialNotices({ now: new Date(t.endsAt.getTime() + 7200_000) });
    expect(await count('has ended')).toBe(1);

    const a = await loginAs(owner);
    const o = await a.get(`/api/w/${owner.ws.public_id}/overview`);
    expect(o.body.keyTrial).toMatchObject({ ended: false, daysLeft: 7 });
  });
});
