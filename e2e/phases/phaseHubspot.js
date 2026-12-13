/** D-125: HubSpot contact sync: connect a demo account, sync, and the admin setup tab. */
import { db } from '../../src/db/knex.js';

export default async function phaseHubspot({ BASE, env, newContext, track, shot, apiLogin }) {
  const ws = await db('workspaces').where({ slug: 'adaeze-couture' }).first('public_id');
  const W = (p) => `${BASE}/app/w/${ws.public_id}/${p}`;
  const ada = await apiLogin(
    await newContext('desktop'),
    'adaeze@adaezecouture.ng',
    env.SEED_DEMO_PASSWORD,
  );

  {
    const ctx = await newContext('desktop', { storageState: ada });
    const page = await ctx.newPage();
    track(page, 'hubspot connect');
    await page.goto(W('integrations'));
    const card = page.locator('#hubspot');
    await card.getByRole('button', { name: 'Try with a demo account' }).waitFor();
    await shot(page, 'hubspot', 'connect', 'desktop', 'HubSpot before connecting', {
      element: card,
    });
    await card.getByRole('button', { name: 'Try with a demo account' }).click();
    await card.getByText('Sync direction').waitFor();
    await page.waitForTimeout(4000);
    await ctx.close();
  }

  for (const vp of ['desktop', 'mobile']) {
    const ctx = await newContext(vp, { storageState: ada });
    const page = await ctx.newPage();
    track(page, `hubspot ${vp}`);
    await page.goto(W('integrations'));
    const card = page.locator('#hubspot');
    await card.getByText(/Last sync/).waitFor({ timeout: 20000 });
    await shot(page, 'hubspot', 'connected', vp, 'Connected: last sync, direction, Sync now', {
      element: card,
    });
    await ctx.close();
  }

  const admin = await apiLogin(
    await newContext('desktop'),
    env.SEED_ADMIN_EMAIL,
    env.SEED_ADMIN_PASSWORD,
    'admin',
  );
  const ctx = await newContext('desktop', { storageState: admin });
  const page = await ctx.newPage();
  track(page, 'admin hubspot');
  await page.goto(`${BASE}/app/admin/settings`);
  await page.getByRole('tab', { name: 'Integrations' }).click();
  await page.getByText('How to set it up').waitFor();
  await shot(page, 'admin', 'hubspot', 'desktop', 'Admin: HubSpot app credentials and steps');
  await ctx.close();
}
