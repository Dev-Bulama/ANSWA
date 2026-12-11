/** D-123: Growth Agent limits per plan (admin plan editor) and the allowance on the Growth page. */
import { db } from '../../src/db/knex.js';

export default async function phaseGrowthPlans({ BASE, env, newContext, track, shot, apiLogin }) {
  const admin = await apiLogin(
    await newContext('desktop'),
    env.SEED_ADMIN_EMAIL,
    env.SEED_ADMIN_PASSWORD,
    'admin',
  );
  for (const vp of ['desktop', 'mobile']) {
    const ctx = await newContext(vp, { storageState: admin });
    const page = await ctx.newPage();
    track(page, `admin plans ${vp}`);
    await page.goto(`${BASE}/app/admin/plans`);
    await page
      .getByText(/Monthly: /)
      .first()
      .waitFor();
    await shot(
      page,
      'admin',
      'plans-growth',
      vp,
      'Plans list with each plan’s Growth Agent limits',
    );
    await page.getByRole('button', { name: 'Edit' }).nth(1).click();
    const dialog = page.getByRole('dialog', { name: /Edit/ });
    await dialog.waitFor();
    await dialog.getByText('Growth Agent', { exact: true }).scrollIntoViewIfNeeded();
    await page.waitForTimeout(300);
    await shot(
      page,
      'admin',
      'plan-editor-growth',
      vp,
      'Plan editor: Growth Agent prospects and emails a day, monthly and yearly',
      { fullPage: false },
    );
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
    track(page, `growth plan ${vp}`);
    await page.goto(`${BASE}/app/w/${ws.public_id}/growth`);
    await page.getByTestId('growth-plan').waitFor();
    await shot(page, 'growth', 'plan-allowance', vp, 'Growth page shows what the plan allows');
    await page.goto(`${BASE}/app/w/${ws.public_id}/billing/plans`);
    await page
      .getByText(/Growth Agent: /)
      .first()
      .waitFor();
    await shot(page, 'billing', 'plans-growth', vp, 'Plan cards list the Growth Agent allowance');
    await ctx.close();
  }
}
