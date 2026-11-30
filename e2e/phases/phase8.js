/** Phase 8 captures: campaigns (list, wizard, report, drips), reviews, Content Studio, link-in-bio, public pages. */
import { db } from '../../src/db/knex.js';

export default async function phase8({ BASE, env, newContext, track, shot, apiLogin }) {
  const DEMO = env.SEED_DEMO_PASSWORD;
  const wsOf = (slug) => db('workspaces').where({ slug }).first('id', 'public_id');
  const gb = await wsOf('greenbasket-supermarket');
  const summit = await wsOf('summit-air-heating-cooling');
  const adaeze = await wsOf('adaeze-couture');
  const musa = await apiLogin(await newContext('desktop'), 'musa@greenbasket.ng', DEMO);
  const mike = await apiLogin(await newContext('desktop'), 'mike@summitairhvac.com', DEMO);
  const ada = await apiLogin(await newContext('desktop'), 'adaeze@adaezecouture.ng', DEMO);
  const ab = await db('campaigns')
    .where({ workspace_id: gb.id })
    .where('ab_split', '>', 0)
    .first('public_id');
  const sms = await db('campaigns')
    .where({ workspace_id: gb.id, status: 'sent', channel_type: 'sms' })
    .orderBy('id')
    .first('public_id');

  for (const vp of ['desktop', 'mobile']) {
    for (const dark of vp === 'desktop' ? [false, true] : [false]) {
      const sfx = dark ? `${vp}-dark` : vp;
      const d = dark ? ' · dark mode' : '';

      // ---------------- campaigns ----------------
      let ctx = await newContext(vp, { dark, storageState: musa });
      let page = await ctx.newPage();
      track(page, `campaigns ${sfx}`);
      const G = `${BASE}/app/w/${gb.public_id}`;
      await page.goto(`${G}/campaigns`);
      await page.getByText('Weekend fresh produce deals').first().waitFor();
      await shot(
        page,
        'campaigns',
        'list',
        sfx,
        `Broadcasts: sent, scheduled and draft campaigns with results${d}`,
      );
      await page.goto(`${G}/campaigns/${ab.public_id}`);
      await page.getByRole('heading', { name: 'A/B results' }).waitFor();
      await page.getByRole('row').nth(3).waitFor();
      await shot(
        page,
        'campaigns',
        'report-ab',
        sfx,
        `Campaign report: funnel, A/B results, revenue attributed, recipients${d}`,
      );
      await page.goto(`${G}/campaigns/${sms.public_id}`);
      await page.getByRole('heading', { name: 'Funnel' }).waitFor();
      await page.getByRole('row').nth(3).waitFor();
      await shot(
        page,
        'campaigns',
        'report-sms',
        sfx,
        `SMS campaign report: clicks, replies and skipped reasons (consent, STOP)${d}`,
      );
      await page.goto(`${G}/campaigns/drips`);
      await page.getByText('Welcome new shoppers').waitFor();
      await shot(page, 'campaigns', 'drips', sfx, `Drip sequences with progress${d}`);
      if (!dark) {
        await page.getByRole('button', { name: 'Edit Welcome new shoppers' }).click();
        await page.getByRole('dialog', { name: 'Edit sequence' }).waitFor();
        await shot(
          page,
          'campaigns',
          'drip-editor',
          sfx,
          'Drip editor: trigger, steps with delays, stop on reply',
          { fullPage: false },
        );
        await page.keyboard.press('Escape');
        // Wizard
        await page.goto(`${G}/campaigns/new`);
        await page.getByLabel('Campaign name').fill('Screenshot: Friday flash sale');
        await shot(
          page,
          'campaigns',
          'wizard-audience',
          sfx,
          'New campaign 1/4: channel, sender and audience (consent checked per person)',
        );
        await page.getByRole('button', { name: 'Continue' }).click();
        await page.getByRole('heading', { name: 'Message' }).waitFor();
        await page
          .getByLabel('Message')
          .fill(
            'Hi {{first_name|there}}, Friday flash sale at {{business}}: 25% off fruit & veg until 6pm! https://greenbasket.example/flash',
          );
        await page.getByRole('switch', { name: 'A/B test' }).click();
        await shot(
          page,
          'campaigns',
          'wizard-message',
          sfx,
          'New campaign 2/4: message with variables, SMS counter, A/B variant and live preview',
        );
        await page.getByRole('button', { name: 'Continue' }).click();
        await page.getByRole('heading', { name: 'When and how fast' }).waitFor();
        await page.getByRole('button', { name: 'Continue' }).click();
        await page.getByRole('heading', { name: 'Estimated cost' }).waitFor();
        await shot(
          page,
          'campaigns',
          'wizard-review',
          sfx,
          'New campaign 4/4: who gets it, who is skipped and why, and the cost estimate',
        );
        await db('campaigns')
          .where({ workspace_id: gb.id })
          .where('name', 'like', 'Screenshot:%')
          .delete();
      }
      await ctx.close();

      // ---------------- reviews ----------------
      ctx = await newContext(vp, { dark, storageState: mike });
      page = await ctx.newPage();
      track(page, `reviews ${sfx}`);
      const S = `${BASE}/app/w/${summit.public_id}`;
      await page.goto(`${S}/reviews`);
      await page.getByText('Average rating').waitFor();
      await shot(
        page,
        'reviews',
        'dashboard',
        sfx,
        `Reviews: rating, requests, click-through, reviews with AI reply drafts${d}`,
      );
      if (!dark) {
        await page.getByRole('button', { name: 'Draft with AI' }).first().click();
        await page.getByRole('button', { name: 'Copy reply' }).first().waitFor();
      }
      await page.goto(`${S}/reviews/requests`);
      await page.getByRole('row').nth(2).waitFor();
      await shot(page, 'reviews', 'requests', sfx, `Review requests sent after completed jobs${d}`);
      await page.goto(`${S}/reviews/settings`);
      await page.getByText('Everyone sees the same review links').waitFor();
      await shot(
        page,
        'reviews',
        'settings',
        sfx,
        `Review settings: automatic requests, links, optional private feedback, no gating${d}`,
      );
      await ctx.close();

      // ---------------- content studio ----------------
      ctx = await newContext(vp, { dark, storageState: ada });
      page = await ctx.newPage();
      track(page, `content ${sfx}`);
      const A = `${BASE}/app/w/${adaeze.public_id}`;
      await page.goto(`${A}/content`);
      await page.getByRole('heading', { name: 'Describe your image' }).waitFor();
      if (!dark) {
        await page
          .getByLabel('What should it show?')
          .fill('Model in a sunflower-yellow ankara jumpsuit on a Lekki street, golden hour');
        await page.getByRole('button', { name: 'Portrait 4:5' }).click();
        await page.getByText('Add text to the image').click();
        await page.getByLabel('Headline').fill('Sunflower Season');
        await page.getByLabel('Smaller text').fill('Order on WhatsApp');
        await page.getByRole('button', { name: 'Create images' }).click();
        await page.locator('figure img').nth(1).waitFor();
        await page.waitForTimeout(400);
      }
      await shot(
        page,
        'content',
        'studio',
        sfx,
        `Create images: presets, styles, sizes, text overlay with brand font, credits${d}`,
      );
      await page.goto(`${A}/content/copy`);
      if (!dark) {
        await page.getByLabel('Language').selectOption('pcm');
        await page.getByLabel('About').fill('New adire two-piece sets, ₦28,000, ready in 5 days');
        await page.getByRole('button', { name: 'Write it' }).click();
        await page.getByRole('button', { name: 'Copy', exact: true }).first().waitFor();
      } else await page.getByRole('heading', { name: 'What do you need?' }).waitFor();
      await shot(
        page,
        'content',
        'copy',
        sfx,
        `Write copy in 7 languages (here: Nigerian Pidgin)${d}`,
      );
      await page.goto(`${A}/content/calendar`);
      await page.getByText('Direct publishing to Facebook and Instagram is coming soon').waitFor();
      await page.waitForTimeout(300);
      await shot(
        page,
        'content',
        'calendar',
        sfx,
        `Content calendar for the month, export to CSV / .ics${d}`,
      );
      if (!dark) {
        await page.getByRole('button', { name: 'Plan this month' }).click();
        await page.getByRole('dialog', { name: 'Plan the whole month' }).waitFor();
        await shot(page, 'content', 'calendar-generate', sfx, 'One-click month planner', {
          fullPage: false,
        });
        await page.keyboard.press('Escape');
      }
      await page.goto(`${A}/content/gallery`);
      await page.locator('figure img').first().waitFor();
      await page.waitForTimeout(300);
      await shot(
        page,
        'content',
        'gallery',
        sfx,
        `Gallery: download, add text, variations, favourites${d}`,
      );
      await page.goto(`${A}/content/brand`);
      await page.getByRole('heading', { name: 'Colours' }).waitFor();
      await shot(
        page,
        'content',
        'brand-kit',
        sfx,
        `Brand kit: logo, colours, font, tone of voice${d}`,
      );
      await page.goto(`${A}/content/bio`);
      await page.getByRole('heading', { name: 'Your links' }).waitFor();
      await page.waitForTimeout(300);
      await shot(
        page,
        'content',
        'bio-builder',
        sfx,
        `Link-in-bio builder with live preview, stats and QR code${d}`,
      );
      await ctx.close();
    }
  }

  // ---------------- public pages ----------------
  const req = await db('review_requests')
    .where({ workspace_id: summit.id })
    .whereNotNull('sent_at')
    .first('token');
  const rec = await db('campaign_recipients')
    .where({ workspace_id: gb.id })
    .whereNotNull('sent_at')
    .first('token');
  for (const vp of ['desktop', 'mobile']) {
    const ctx = await newContext(vp);
    const page = await ctx.newPage();
    track(page, `public ${vp}`);
    await page.goto(`${BASE}/review/${req.token}`);
    await page.getByRole('link', { name: /Google/ }).waitFor();
    await shot(
      page,
      'public',
      'review',
      vp,
      'Review page: the same public links for every customer, plus optional private feedback',
    );
    await page.goto(`${BASE}/l/adaeze-couture`);
    await page
      .getByRole('link', { name: /WhatsApp/ })
      .first()
      .waitFor();
    await shot(page, 'public', 'bio', vp, 'Link-in-bio page (Adaeze Couture)');
    await page.goto(`${BASE}/u/${rec.token}`);
    await page.getByRole('button').first().waitFor();
    await shot(page, 'public', 'unsubscribe', vp, 'One-click unsubscribe page');
    await ctx.close();
  }
}
