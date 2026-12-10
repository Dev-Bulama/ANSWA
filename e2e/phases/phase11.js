/** Phase 11 captures: analytics, help centre + tickets + tour, domains waitlist, developer API, VTpass
 * prefill, public /guide + /developers, spoken homepage intro, admin support/help/domains. */
import { db } from '../../src/db/knex.js';

export default async function phase11({ BASE, env, newContext, track, shot, apiLogin }) {
  const DEMO = env.SEED_DEMO_PASSWORD;
  const gb = await db('workspaces').where({ slug: 'greenbasket-supermarket' }).first('public_id');
  const W = (p) => `${BASE}/app/w/${gb.public_id}/${p}`;
  const musa = await apiLogin(await newContext('desktop'), 'musa@greenbasket.ng', DEMO);

  for (const vp of ['desktop', 'mobile']) {
    const ctx = await newContext(vp, { storageState: musa });
    await ctx.addInitScript(() => {
      try {
        localStorage.setItem('tour.done.v1', '1');
      } catch {
        /* ignore */
      }
    });
    const page = await ctx.newPage();
    track(page, `phase11 ${vp}`);

    await page.goto(W('analytics'));
    await page.getByText('What customers ask about').first().waitFor();
    await shot(
      page,
      'analytics',
      'overview',
      vp,
      'Analytics: revenue first, KPIs, themes, unanswered questions, channels, weekly email',
    );

    await page.goto(W('help'));
    await page.getByRole('heading', { name: 'Ask a question' }).waitFor();
    await shot(
      page,
      'help',
      'home',
      vp,
      'Help: ask a question, guides by topic, tickets, more ways to learn',
    );
    await page.getByLabel('Search the guides').fill('whatsapp');
    await shot(
      page,
      'help',
      'search',
      vp,
      'Help: the support assistant finds guides and offers a person',
      { fullPage: false },
    );
    await page.goto(W('help?guide=tokens-airtime'));
    await page.getByRole('heading', { name: /Sell electricity tokens/ }).waitFor();
    await shot(page, 'help', 'article', vp, 'Help: a step-by-step guide with “Open it now”');

    if (vp === 'desktop') {
      await page.goto(W('help'));
      await page.getByRole('heading', { name: 'Ask a question' }).waitFor();
      await page.getByRole('button', { name: 'New ticket' }).click();
      const dlg = page.getByRole('dialog', { name: 'Contact support' });
      await dlg.getByLabel('Subject').fill('Receipts show the wrong address');
      await dlg
        .getByLabel('Tell us what happened')
        .fill('Our new branch address is not on the PDF receipts customers get.');
      await shot(page, 'help', 'new-ticket', vp, 'Help: contact support form', { fullPage: false });
      await dlg.getByRole('button', { name: 'Send' }).click();
      await page.getByRole('button', { name: 'Send reply' }).waitFor();
      await shot(page, 'help', 'ticket', vp, 'Help: the ticket conversation');

      await page.goto(W('help'));
      await page.getByRole('button', { name: 'Take the tour' }).click();
      await page.getByText('Welcome to your AI front desk').waitFor();
      await shot(
        page,
        'help',
        'tour',
        vp,
        'Product tour (shown once to new users; “Take the tour” in Help)',
        { fullPage: false },
      );
      await page.getByRole('button', { name: 'Skip tour' }).click();
    }

    await page.goto(W('domains'));
    await page.getByRole('heading', { name: 'Be first in line' }).waitFor();
    await shot(page, 'domains', 'waitlist', vp, 'Domains & Hosting: coming soon with a waitlist');

    await page.goto(W('integrations'));
    await page.getByText('Developer API').first().waitFor();
    if (vp === 'desktop') {
      await page.getByRole('button', { name: 'Create key' }).first().click();
      await page.getByRole('dialog').getByLabel(/Name/).fill('Website form');
      await page
        .getByRole('dialog')
        .getByRole('button', { name: /Create/ })
        .click();
      await page
        .getByText(/sk_live_/)
        .first()
        .waitFor();
      await shot(page, 'developer', 'key-created', vp, 'Developer API: key shown once', {
        fullPage: false,
      });
      await page.keyboard.press('Escape');
    }
    await page.getByText('Developer API').first().scrollIntoViewIfNeeded();
    await shot(page, 'developer', 'integrations', vp, 'Integrations with the Developer API card');

    await page.goto(W('orders/settings'));
    await page.getByRole('button', { name: /Fill my products/ }).click();
    await page.getByRole('dialog', { name: 'Your products, ready to sell' }).waitFor();
    await page.getByRole('button', { name: /^Add \d+ products?/ }).waitFor();
    await shot(
      page,
      'commerce',
      'utility-prefill',
      vp,
      'VTpass prefill: review, edit and add suggested products',
      { fullPage: false },
    );
    await ctx.close();
  }

  // Public pages + the spoken intro pill.
  for (const vp of ['desktop', 'mobile']) {
    const ctx = await newContext(vp);
    const page = await ctx.newPage();
    track(page, `public ${vp}`);
    await page.goto(`${BASE}/`);
    await page.locator('#voice-intro').waitFor();
    await shot(
      page,
      'public',
      'home-voice',
      vp,
      'Homepage with the spoken intro pill (bottom left)',
      { fullPage: false },
    );
    await page.goto(`${BASE}/guide`);
    await shot(page, 'public', 'guide', vp, 'Public setup guide');
    await page.goto(`${BASE}/guide/whatsapp`);
    await shot(page, 'public', 'guide-article', vp, 'Public guide article');
    await page.goto(`${BASE}/developers`);
    await shot(page, 'public', 'developers', vp, 'Developer docs');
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
  track(page, 'admin');
  await page.goto(`${BASE}/app/admin/support`);
  await page.getByText('Receipts show the wrong address').first().click();
  await page
    .getByLabel('Reply')
    .fill(
      'Thanks! Update it under Settings → Business profile → Address and new receipts will show it.',
    );
  await shot(page, 'admin', 'tickets', 'desktop', 'Admin: support tickets with reply');
  await page.getByRole('button', { name: 'Reply', exact: true }).click();
  await page.getByText('Reply sent').waitFor();
  await page.getByRole('tab', { name: 'Guides & videos' }).click();
  await page.getByText('Guide videos').waitFor();
  await shot(
    page,
    'admin',
    'help',
    'desktop',
    'Admin: guide videos, support email, tickets switch',
  );
  await page.getByRole('tab', { name: 'Domains & Hosting' }).click();
  await page.getByRole('button', { name: 'Test' }).click();
  await page.getByText(/Connected \(demo\)/).waitFor();
  await shot(page, 'admin', 'domains', 'desktop', 'Admin: registrar settings, test, waitlist');
  await page.goto(`${BASE}/app/admin/settings`);
  await page.getByRole('tab', { name: 'Maintenance & site' }).click();
  await page.getByText('Spoken introduction').first().scrollIntoViewIfNeeded();
  await shot(page, 'admin', 'voice-intro', 'desktop', 'Admin: spoken introduction settings');
  await ctx.close();
}
