/** D-131: owner alerts: the admin settings card and the owner's switches. */
import { db } from '../../src/db/knex.js';

export default async function phaseOwnerAlerts({ BASE, env, newContext, track, shot, apiLogin }) {
  const admin = await apiLogin(
    await newContext('desktop'),
    env.SEED_ADMIN_EMAIL,
    env.SEED_ADMIN_PASSWORD,
    'admin',
  );
  {
    const ctx = await newContext('desktop', { storageState: admin });
    const page = await ctx.newPage();
    track(page, 'admin owner alerts');
    await page.goto(`${BASE}/app/admin/billing`);
    await page.getByRole('tab', { name: 'Reminders & calls' }).click();
    const card = page.getByText('Owner alerts', { exact: true }).first();
    await card.waitFor();
    await card.scrollIntoViewIfNeeded();
    await shot(page, 'admin', 'owner-alerts', 'desktop', 'Admin: owner alerts');
    await ctx.close();
  }

  const ws = await db('workspaces').where({ slug: 'adaeze-couture' }).first('public_id');
  const ada = await apiLogin(
    await newContext('desktop'),
    'adaeze@adaezecouture.ng',
    env.SEED_DEMO_PASSWORD,
  );
  for (const vp of ['desktop', 'mobile']) {
    const ctx = await newContext(vp, { storageState: ada });
    const page = await ctx.newPage();
    track(page, `owner alert switches ${vp}`);
    await page.goto(`${BASE}/app/w/${ws.public_id}/settings/notifications`);
    const row = page.getByText('Call me when a connection breaks');
    await row.waitFor();
    await row.scrollIntoViewIfNeeded();
    await shot(page, 'settings', 'owner-alert-switches', vp, 'Owner: problem alert switches');
    await ctx.close();
  }
}
