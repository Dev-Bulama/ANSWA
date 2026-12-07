/** Phase 9 captures: Website Toolkit (sites, SEO audit + fixes, security scan, monitors, incidents, status pages, admin). */
import { db } from '../../src/db/knex.js';

export default async function phase9({ BASE, env, newContext, track, shot, apiLogin }) {
  const gb = await db('workspaces')
    .where({ slug: 'greenbasket-supermarket' })
    .first('id', 'public_id');
  const site = await db('toolkit_sites')
    .where({ workspace_id: gb.id, domain: 'greenbasket.ng' })
    .first('public_id');
  const blog = await db('toolkit_sites')
    .where({ workspace_id: gb.id, domain: 'blog.greenbasket.ng' })
    .first('public_id');
  const home = await db('monitors')
    .where({ workspace_id: gb.id, name: 'Homepage' })
    .first('public_id');
  const ssl = await db('monitors').where({ workspace_id: gb.id, type: 'ssl' }).first('public_id');
  const musa = await apiLogin(
    await newContext('desktop'),
    'musa@greenbasket.ng',
    env.SEED_DEMO_PASSWORD,
  );
  const G = `${BASE}/app/w/${gb.public_id}`;
  const S = `${G}/toolkit/sites/${site.public_id}`;

  for (const vp of ['desktop', 'mobile']) {
    for (const dark of vp === 'desktop' ? [false, true] : [false]) {
      const sfx = dark ? `${vp}-dark` : vp;
      const d = dark ? ' · dark mode' : '';
      const ctx = await newContext(vp, { dark, storageState: musa });
      const page = await ctx.newPage();
      track(page, `toolkit ${sfx}`);

      await page.goto(`${G}/toolkit`);
      await page.getByText('blog.greenbasket.ng').waitFor();
      await shot(
        page,
        'toolkit',
        'overview',
        sfx,
        `Website Toolkit: websites with SEO, security and uptime at a glance${d}`,
      );

      await page.goto(S);
      await page.getByText('Automatic re-checks').waitFor();
      await shot(
        page,
        'toolkit',
        'site',
        sfx,
        `A verified website: scores, monitors and re-check schedules${d}`,
      );

      await page.goto(`${S}/seo`);
      await page.getByText('What to fix').waitFor();
      await page.getByRole('button', { name: /Broken links/ }).click();
      await shot(
        page,
        'toolkit',
        'seo',
        sfx,
        `SEO audit: category scores, phone speed, issues with fixes, score history${d}`,
      );

      await page.goto(`${S}/security`);
      await page.getByText('Your action plan').waitFor();
      await page.getByRole('button', { name: /security headers are missing/ }).click();
      await shot(
        page,
        'toolkit',
        'security',
        sfx,
        `Security scan: grade, action plan, findings with server-specific fixes${d}`,
      );

      await page.goto(`${G}/toolkit/monitors`);
      await page.getByText('Shop “Add to cart”').waitFor();
      await shot(
        page,
        'toolkit',
        'monitors',
        sfx,
        `Monitors: uptime, keyword, SSL and domain expiry${d}`,
      );

      await page.goto(`${G}/toolkit/monitors/${home.public_id}`);
      await page.getByText('Response time').waitFor();
      await page.locator('.recharts-surface').first().waitFor();
      await shot(
        page,
        'toolkit',
        'monitor-detail',
        sfx,
        `Monitor: uptime 24h–90d, response time, 90-day bars, incidents, latest checks${d}`,
      );

      await page.goto(`${G}/toolkit/incidents`);
      await page.getByText('HTTP 503 Service Unavailable').waitFor();
      await shot(
        page,
        'toolkit',
        'incidents',
        sfx,
        `Incidents with duration, cause and who was alerted${d}`,
      );

      await page.goto(`${G}/toolkit/status-pages`);
      await page.getByText('GreenBasket status').waitFor();
      await shot(page, 'toolkit', 'status-pages', sfx, `Status pages${d}`);

      if (!dark) {
        await page.goto(`${G}/toolkit/monitors/${ssl.public_id}`);
        await page.getByText('Certificate expires').waitFor();
        await shot(
          page,
          'toolkit',
          'monitor-ssl',
          sfx,
          'SSL monitor: expiry date and warning schedule',
        );

        await page.goto(`${S}/seo`);
        await page.getByRole('button', { name: /Meta description/ }).click();
        const dlg = page.getByRole('dialog', { name: 'Meta description' });
        await dlg.getByRole('button', { name: 'Write it for me' }).click();
        await dlg.getByRole('button', { name: 'Copy code' }).waitFor();
        await shot(
          page,
          'toolkit',
          'fix-meta',
          sfx,
          'AI fix: a ready-to-paste meta description for a page',
          { fullPage: false },
        );
        await page.keyboard.press('Escape');

        await page.goto(`${G}/toolkit/monitors`);
        await page.getByRole('button', { name: 'Add monitor' }).click();
        await page.getByRole('dialog', { name: 'Add a monitor' }).waitFor();
        await shot(
          page,
          'toolkit',
          'add-monitor',
          sfx,
          'Add a monitor: what to watch, how often, who to alert',
          { fullPage: false },
        );
        await page.keyboard.press('Escape');

        await page.goto(`${G}/toolkit/status-pages`);
        await page.getByRole('button', { name: 'Edit' }).click();
        await page.getByRole('dialog', { name: 'Edit status page' }).waitFor();
        await shot(
          page,
          'toolkit',
          'status-page-editor',
          sfx,
          'Status page editor: link, monitors, colour, logo',
          { fullPage: false },
        );
        await page.keyboard.press('Escape');

        await page.goto(`${G}/toolkit/sites/${blog.public_id}`);
        await page.getByText('Prove you own blog.greenbasket.ng').waitFor();
        await shot(
          page,
          'toolkit',
          'verify',
          sfx,
          'Ownership verification: HTML tag, DNS record or file',
        );
      }
      await ctx.close();
    }
  }

  // Public status page
  for (const vp of ['desktop', 'mobile']) {
    const ctx = await newContext(vp);
    const page = await ctx.newPage();
    track(page, `status page ${vp}`);
    await page.goto(`${BASE}/status/greenbasket`);
    await page.getByText('All systems are working normally.').waitFor();
    await shot(
      page,
      'public',
      'status-page',
      vp,
      'Public status page: live state, 90-day bars, recent incidents',
    );
    await ctx.close();
  }

  // Admin settings
  const admin = await apiLogin(
    await newContext('desktop'),
    env.SEED_ADMIN_EMAIL,
    env.SEED_ADMIN_PASSWORD,
    'admin',
  );
  for (const vp of ['desktop', 'mobile']) {
    const ctx = await newContext(vp, { storageState: admin });
    const page = await ctx.newPage();
    track(page, `admin toolkit ${vp}`);
    await page.goto(`${BASE}/app/admin/settings`);
    await page.getByRole('tab', { name: 'Website Toolkit' }).click();
    await page.getByText('Google Safe Browsing').waitFor();
    await shot(
      page,
      'admin',
      'toolkit-settings',
      vp,
      'Admin → Settings → Website Toolkit: crawler limits, Google keys',
    );
    await ctx.close();
  }
}
