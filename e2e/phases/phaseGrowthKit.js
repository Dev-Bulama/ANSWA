/** D-134..D-136: Google Business Profile on Reviews, AI visibility check, monthly earnings card. */
import { db } from '../../src/db/knex.js';

export default async function phaseGrowthKit({ BASE, env, newContext, track, shot, apiLogin }) {
  const ws = await db('workspaces').where({ slug: 'adaeze-couture' }).first('public_id');
  const W = (p) => `${BASE}/app/w/${ws.public_id}/${p}`;
  const ada = await apiLogin(
    await newContext('desktop'),
    'adaeze@adaezecouture.ng',
    env.SEED_DEMO_PASSWORD,
  );

  // Connect the demo Google listing and run one visibility check once, on desktop.
  {
    const ctx = await newContext('desktop', { storageState: ada });
    const page = await ctx.newPage();
    track(page, 'google + visibility setup');
    await page.goto(W('reviews'));
    await page.getByRole('button', { name: 'Try with a demo listing' }).click();
    await page.getByText('Replied on Google').first().waitFor({ timeout: 30000 });

    await page.goto(W('toolkit/visibility'));
    await page.getByLabel('City or area').fill('Lekki, Lagos');
    await page.getByLabel('What you are').fill('fashion designer');
    await page.getByRole('button', { name: 'Run the check' }).click();
    await page.getByText('What the AI said').waitFor({ timeout: 30000 });
    await ctx.close();
  }

  for (const vp of ['desktop', 'mobile']) {
    const ctx = await newContext(vp, { storageState: ada });
    const page = await ctx.newPage();
    track(page, `growth kit ${vp}`);
    await page.goto(W('reviews'));
    await page.getByText('Replied on Google').first().waitFor();
    await page.waitForTimeout(400);
    await shot(page, 'growthkit', 'reviews-google', vp, 'Google reviews with AI replies posted');

    await page.goto(W('toolkit/visibility'));
    await page.getByText('What the AI said').waitFor();
    await page.waitForTimeout(400);
    await shot(page, 'growthkit', 'visibility', vp, 'Does AI recommend you? Score, answers, fixes');

    await page.goto(W('analytics'));
    await page.getByText('What your AI front desk earned you').waitFor();
    await page.waitForTimeout(600);
    await shot(page, 'growthkit', 'earnings', vp, 'What your AI front desk earned you', {
      fullPage: false,
    });
    await ctx.close();
  }
}
