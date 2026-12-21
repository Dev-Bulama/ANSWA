/** D-182: ready-made automations page, the set-up dialog, and the phone layout. */
import { db } from '../../src/db/knex.js';

export default async function phaseAutomations({
  BASE,
  env,
  newContext,
  track,
  shot,
  settle,
  apiLogin,
}) {
  const ws = await db('workspaces').where({ slug: 'adaeze-couture' }).first('id', 'public_id');
  const W = (p) => `${BASE}/app/w/${ws.public_id}/${p}`;
  const ada = await apiLogin(
    await newContext('desktop'),
    'adaeze@adaezecouture.ng',
    env.SEED_DEMO_PASSWORD,
  );

  const ctx = await newContext('desktop', { storageState: ada });
  const page = await ctx.newPage();
  track(page, 'automations');
  await page.goto(W('automations'));
  await page.getByTestId('automation-thank_you').waitFor();
  await page.getByTestId('automation-thank_you').getByRole('switch').click();
  await page.waitForTimeout(600);
  await settle(page);
  await shot(page, 'automations', 'list', 'desktop', 'Ready-made automations, grouped');

  await page.getByTestId('automation-win_back').getByRole('button', { name: 'Set up' }).click();
  await page.getByRole('dialog').waitFor();
  await page.waitForTimeout(400);
  await shot(page, 'automations', 'win-back', 'desktop', 'Win-back: timing, coupon, message', {
    fullPage: false,
  });
  await ctx.close();

  const mobile = await newContext('mobile', { storageState: ada });
  const m = await mobile.newPage();
  track(m, 'automations mobile');
  await m.goto(W('automations'));
  await m.getByTestId('automation-thank_you').waitFor();
  await settle(m);
  await shot(m, 'automations', 'list', 'mobile', 'Automations on a phone');
  await mobile.close();
}
