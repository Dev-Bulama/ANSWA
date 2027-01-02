/**
 * D-224: accounts that never set up get reminders, then are deleted; admin "Delete completely".
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeUser, loginAs, db, lastEmailTo } from '../helpers/index.js';
import { getSetting, setSetting } from '../../src/modules/platform/settings.service.js';
import {
  deletionNotice,
  eraseUser,
  isSetUp,
  runInactive,
} from '../../src/modules/auth/inactive.js';
import { newPublicId } from '../../src/lib/ids.js';

const DAY = 86_400_000;
const age = (u, days) =>
  db('users')
    .where({ id: u.user.id })
    .update({ created_at: new Date(Date.now() - days * DAY), last_login_at: null });

describe('inactive accounts', () => {
  let before;
  beforeAll(async () => {
    before = structuredClone((await getSetting('security')).inactive ?? {});
    await setSetting('security', {
      inactive: {
        enabled: true,
        deleteAfterDays: 30,
        remindDays: [2, 7, 14, 21, 27],
        since: '2020-01-01T00:00:00.000Z',
      },
    });
  });
  afterAll(async () => {
    await setSetting('security', {
      inactive: { ...before, since: before.since ?? new Date().toISOString() },
    });
  });

  it('knows when a business has started', async () => {
    const idle = await makeUser({});
    expect(await isSetUp(idle.user.id)).toBe(false);
    await db('products').insert({
      public_id: newPublicId(),
      workspace_id: idle.ws.id,
      name: 'Sample',
      slug: `sample-${Date.now()}`,
      price: 100,
      currency: 'NGN',
      external_source: 'sample',
    });
    expect(await isSetUp(idle.user.id)).toBe(false);
    await db('workspaces')
      .where({ id: idle.ws.id })
      .update({ onboarding: JSON.stringify({ step: 'done', completed: ['wizard'] }) });
    expect(await isSetUp(idle.user.id)).toBe(true);
    expect(await deletionNotice(idle.user)).toBeNull();
  });

  it('reminds, warns last, then deletes only after 3 more days', async () => {
    const u = await makeUser({});
    const kept = await makeUser({});
    await db('workspaces')
      .where({ id: kept.ws.id })
      .update({ onboarding: JSON.stringify({ step: 'done', completed: ['wizard'] }) });
    await age(u, 8);
    await age(kept, 40);
    await runInactive();
    let row = await db('users').where({ id: u.user.id }).first();
    expect(row.setup_reminder_step).toBe(2);
    const mail = await lastEmailTo(u.email, 'setup_reminder');
    expect(mail.vars.subject).toMatch(/Finish setting up/);
    expect(mail.vars.buttonUrl).toMatch(/\/app$/);
    expect((await deletionNotice(row)).daysLeft).toBe(22);

    // Same step again: no second email.
    await db('jobs').where({ name: 'mail.send' }).delete();
    await runInactive();
    expect(await lastEmailTo(u.email, 'setup_reminder')).toBeNull();

    // Past the deadline but never given the last warning: warn, don't delete.
    await age(u, 31);
    await runInactive();
    row = await db('users').where({ id: u.user.id }).first();
    expect(row).toBeTruthy();
    expect(row.setup_reminder_step).toBe(5);
    expect((await lastEmailTo(u.email, 'setup_reminder')).vars.subject).toMatch(/Last reminder/);

    // Signed in recently: still kept.
    await db('users')
      .where({ id: u.user.id })
      .update({ setup_reminded_at: new Date(Date.now() - 4 * DAY), last_login_at: new Date() });
    await runInactive();
    expect(await db('users').where({ id: u.user.id }).first()).toBeTruthy();

    await db('users').where({ id: u.user.id }).update({ last_login_at: null });
    const out = await runInactive();
    expect(out.erased).toBeGreaterThanOrEqual(1);
    expect(await db('users').where({ id: u.user.id }).first()).toBeUndefined();
    expect(await db('workspaces').where({ id: u.ws.id }).first()).toBeUndefined();
    expect(await db('users').where({ id: kept.user.id }).first()).toBeTruthy();
  });

  it('never touches staff or marketers', async () => {
    const staff = await makeUser({ platformRole: 'support', workspace: false });
    await db('users')
      .where({ id: staff.user.id })
      .update({ created_at: new Date(Date.now() - 90 * DAY) });
    const m = await makeUser({ workspace: false });
    await age(m, 90);
    await db('marketers').insert({
      public_id: newPublicId(),
      user_id: m.user.id,
      code: `M${Date.now() % 100000}`,
    });
    await runInactive();
    expect(await db('users').where({ id: staff.user.id }).first()).toBeTruthy();
    expect(await db('users').where({ id: m.user.id }).first()).toBeTruthy();
  });

  it('lets admins delete a person completely, keeping shared businesses', async () => {
    const staff = await loginAs(
      await makeUser({ platformRole: 'admin', workspace: false, twoFactor: true }),
    );
    const target = await makeUser({ name: 'Gone Person' });
    const other = await makeUser({});
    // Target is also an agent in someone else's business: that one stays.
    await db('workspace_members').insert({
      workspace_id: other.ws.id,
      user_id: target.user.id,
      role: 'agent',
    });
    const [svcId] = await db('services').insert({
      public_id: newPublicId(),
      workspace_id: target.ws.id,
      name: 'Cut',
      slug: `cut-${Date.now()}`,
      duration_min: 30,
      currency: 'NGN',
    });
    await db('bookings').insert({
      public_id: newPublicId(),
      workspace_id: target.ws.id,
      token: `t${Date.now()}`,
      service_id: svcId,
      starts_at: new Date(Date.now() + DAY),
      ends_at: new Date(Date.now() + DAY + 1_800_000),
      status: 'confirmed',
      currency: 'NGN',
    });

    const p = await staff.get(`/api/admin/users/${target.user.public_id}/erase`);
    expect(p.status).toBe(200);
    expect(p.body.remove.map((w) => w.name)).toEqual(['Gone Person Co']);
    expect(p.body.leave).toHaveLength(1);

    const bad = await staff
      .delete(`/api/admin/users/${target.user.public_id}`)
      .send({ confirm: 'x' });
    expect(bad.status).toBe(400);
    const r = await staff
      .delete(`/api/admin/users/${target.user.public_id}`)
      .send({ confirm: target.email.toUpperCase() });
    expect(r.status).toBe(200);
    expect(r.body.workspaces).toBe(1);
    expect(await db('users').where({ id: target.user.id }).first()).toBeUndefined();
    expect(await db('workspaces').where({ id: target.ws.id }).first()).toBeUndefined();
    expect(await db('workspaces').where({ id: other.ws.id }).first()).toBeTruthy();

    // Staff can't be deleted here.
    const self = await db('users').whereNotNull('platform_role').first();
    const s = await staff
      .delete(`/api/admin/users/${self.public_id}`)
      .send({ confirm: self.email });
    expect(s.status).toBe(400);
    expect(await eraseUser(999_999_999)).toEqual({ workspaces: 0 });
  });
});
