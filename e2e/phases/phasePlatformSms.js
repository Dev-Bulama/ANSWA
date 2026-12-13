/** D-127: SMS through the platform's Termii account: admin setup, one-click connect, sender name. */
import { db } from '../../src/db/knex.js';

export default async function phasePlatformSms({ BASE, env, newContext, track, shot, apiLogin }) {
  const admin = await apiLogin(
    await newContext('desktop'),
    env.SEED_ADMIN_EMAIL,
    env.SEED_ADMIN_PASSWORD,
    'admin',
  );
  {
    const ctx = await newContext('desktop', { storageState: admin });
    const page = await ctx.newPage();
    track(page, 'admin platform sms');
    await page.goto(`${BASE}/app/admin/messaging`);
    await page.getByRole('tab', { name: 'SMS through us' }).click();
    await page.getByText('Before you switch it on').waitFor();
    await page.getByRole('switch', { name: 'Offer “Send SMS through us”' }).click();
    await page.getByRole('switch', { name: 'Test mode' }).click();
    await page.getByLabel('Platform sender name').fill('Zatai');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await page.waitForTimeout(800);
    await shot(page, 'admin', 'platform-sms', 'desktop', 'Admin: SMS through us (Termii account)');
    await ctx.close();
  }

  const ws = await db('workspaces').where({ slug: 'adaeze-couture' }).first('public_id');
  const W = (p) => `${BASE}/app/w/${ws.public_id}/${p}`;
  const ada = await apiLogin(
    await newContext('desktop'),
    'adaeze@adaezecouture.ng',
    env.SEED_DEMO_PASSWORD,
  );
  for (const vp of ['desktop', 'mobile']) {
    const ctx = await newContext(vp, { storageState: ada });
    const page = await ctx.newPage();
    track(page, `platform sms connect ${vp}`);
    await page.goto(W('channels'));
    await page
      .getByRole('button', { name: /Add a channel/ })
      .first()
      .click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('button', { name: /^SMS/ }).click();
    await shot(page, 'channels', 'sms-options', vp, 'SMS options: “Send SMS through us” first');
    await dialog.getByRole('button', { name: /Send SMS through us/ }).click();
    await dialog.getByLabel('Your sender name (optional)').fill('Adaeze');
    await shot(page, 'channels', 'platform-sms-connect', vp, 'One click, optional own sender name');
    if (vp === 'desktop') {
      await dialog.getByRole('button', { name: 'Turn on SMS' }).click();
      await page.getByText('Sender name', { exact: true }).waitFor();
      await shot(page, 'channels', 'platform-sms-detail', vp, 'Channel: sender name waiting');
    }
    await ctx.close();
  }
}
