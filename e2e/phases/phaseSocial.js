/** D-124: Facebook & Instagram: connect a (demo) Page, post, and AI comment replies. */
import { db } from '../../src/db/knex.js';

export default async function phaseSocial({ BASE, env, newContext, track, shot, apiLogin }) {
  const ws = await db('workspaces').where({ slug: 'adaeze-couture' }).first('public_id');
  const W = (p) => `${BASE}/app/w/${ws.public_id}/${p}`;
  const ada = await apiLogin(
    await newContext('desktop'),
    'adaeze@adaezecouture.ng',
    env.SEED_DEMO_PASSWORD,
  );

  // Connect once on desktop.
  {
    const ctx = await newContext('desktop', { storageState: ada });
    const page = await ctx.newPage();
    track(page, 'social connect');
    await page.goto(W('channels'));
    await page.getByRole('button', { name: 'Connect Facebook & Instagram' }).click();
    const dialog = page.getByRole('dialog', { name: 'Connect Facebook & Instagram' });
    await dialog.waitFor();
    await shot(
      page,
      'social',
      'connect-start',
      'desktop',
      'One login connects the Page and Instagram',
      {
        fullPage: false,
      },
    );
    await dialog.getByRole('button', { name: /demo Page/ }).click();
    await dialog.getByText('Which Page?').waitFor();
    await shot(
      page,
      'social',
      'connect-pick',
      'desktop',
      'Pick the Page, DMs and comment replies',
      {
        fullPage: false,
      },
    );
    await dialog.getByRole('button', { name: 'Connect Page' }).click();
    await dialog.waitFor({ state: 'hidden' });
    await page.getByRole('link', { name: 'Open social posts' }).waitFor();
    await shot(page, 'social', 'channels', 'desktop', 'Channels: Facebook & Instagram connected');

    await page.goto(W('content/social'));
    await page.getByTestId('social-account').waitFor();
    // Post the first gallery image (if any) to both networks.
    const pick = page.getByRole('radio').first();
    if (await pick.count()) {
      await pick.click();
      await page.getByLabel('Caption').fill('New Ankara collection is in! Order on WhatsApp.');
      await page.getByRole('button', { name: 'Post now' }).click();
      await page.getByTestId('social-post').first().waitFor();
    }
    await page.getByLabel('Test comment').fill('Do you deliver to Abuja?');
    await page.getByRole('button', { name: 'Send a test comment' }).click();
    await page.waitForTimeout(4000);
    await ctx.close();
  }

  for (const vp of ['desktop', 'mobile']) {
    const ctx = await newContext(vp, { storageState: ada });
    const page = await ctx.newPage();
    track(page, `social ${vp}`);
    await page.goto(W('content/social'));
    await page.getByTestId('social-account').waitFor();
    await page.waitForTimeout(500);
    await shot(page, 'social', 'posts', vp, 'Compose, schedule and see published posts');
    await page.getByRole('tab', { name: 'Comment replies' }).click();
    await page.getByTestId('social-comment').first().waitFor({ timeout: 20000 });
    await shot(page, 'social', 'comments', vp, 'Comments the AI answered');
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
  track(page, 'admin meta');
  await page.goto(`${BASE}/app/admin/messaging`);
  await page.getByLabel(/Pages configuration ID/).waitFor();
  await shot(
    page,
    'admin',
    'meta-pages',
    'desktop',
    'Admin: Meta app with the Pages configuration',
  );
  await ctx.close();
}
