/** Phase 12 captures: data retention + export, admin System with backups. */
import { db } from '../../src/db/knex.js';

export default async function phase12({ BASE, env, newContext, track, shot, apiLogin }) {
  const gb = await db('workspaces').where({ slug: 'greenbasket-supermarket' }).first('public_id');
  const musa = await apiLogin(
    await newContext('desktop'),
    'musa@greenbasket.ng',
    env.SEED_DEMO_PASSWORD,
  );
  const admin = await apiLogin(
    await newContext('desktop'),
    env.SEED_ADMIN_EMAIL,
    env.SEED_ADMIN_PASSWORD,
    'admin',
  );
  for (const vp of ['desktop', 'mobile']) {
    for (const dark of vp === 'desktop' ? [false, true] : [false]) {
      const sfx = dark ? `${vp}-dark` : vp;
      const d = dark ? ' · dark mode' : '';
      let ctx = await newContext(vp, { dark, storageState: musa });
      let page = await ctx.newPage();
      track(page, `settings ${sfx}`);
      await page.goto(`${BASE}/app/w/${gb.public_id}/settings/workspace`);
      await page.getByRole('heading', { name: 'Data retention' }).waitFor();
      await page.getByLabel('Delete after').selectOption('365');
      await shot(
        page,
        'settings',
        'retention',
        sfx,
        `Business profile: data retention, download all data, delete${d}`,
      );
      await ctx.close();
      ctx = await newContext(vp, { dark, storageState: admin });
      page = await ctx.newPage();
      track(page, `system ${sfx}`);
      await page.goto(`${BASE}/app/admin/system`);
      await page.getByRole('heading', { name: 'Backups' }).waitFor();
      if (!dark && vp === 'desktop') {
        await page.getByRole('button', { name: 'Back up now' }).click();
        await page
          .getByText(/backup-\d{8}/)
          .first()
          .waitFor();
      }
      await shot(
        page,
        'admin',
        'system',
        sfx,
        `Admin → System: health, cron, jobs, realtime, voice gateway, daily backups${d}`,
      );
      await ctx.close();
    }
  }
}
