/** Page tours with voice + the homepage spoken intro (autoplay, then first tap). The tours don't open
 * by themselves in automated browsers, so we present this one as a normal browser
 * (navigator.webdriver = false) and record every speechSynthesis.speak() call. */
import { db } from '../../src/db/knex.js';

function asVisitor(ctx) {
  return ctx.addInitScript(() => {
    Object.defineProperty(Navigator.prototype, 'webdriver', { get: () => false });
    window.__spoken = [];
    if (window.speechSynthesis) {
      const real = window.speechSynthesis.speak.bind(window.speechSynthesis);
      window.speechSynthesis.speak = (u) => {
        window.__spoken.push(u.text);
        try {
          real(u);
        } catch {
          /* headless browsers may have no voices */
        }
      };
    }
  });
}

export default async function phaseTours({ BASE, env, newContext, track, shot, apiLogin }) {
  const DEMO = env.SEED_DEMO_PASSWORD;
  const gb = await db('workspaces').where({ slug: 'greenbasket-supermarket' }).first('public_id');
  const W = (p) => `${BASE}/app/w/${gb.public_id}/${p}`;
  const musa = await apiLogin(await newContext('desktop'), 'musa@greenbasket.ng', DEMO);
  const card = (page) => page.getByRole('dialog', { name: /./ }).filter({ hasText: 'tour ·' });

  for (const vp of ['desktop', 'mobile']) {
    const ctx = await newContext(vp, { storageState: musa });
    await asVisitor(ctx);
    const page = await ctx.newPage();
    track(page, `tours ${vp}`);

    // First visit to Home: the welcome tour opens and is read aloud.
    await page.goto(W(''));
    await card(page).waitFor();
    await page.waitForTimeout(600);
    await shot(
      page,
      'tour',
      'home',
      vp,
      'Home: the welcome tour opens by itself and is read aloud',
    );
    const spoken = await page.evaluate(() => window.__spoken.join(' | '));
    if (!/Welcome to your dashboard/.test(spoken)) throw new Error(`tour not spoken: ${spoken}`);
    await card(page).getByRole('button', { name: 'Skip tour' }).click();
    await card(page).waitFor({ state: 'detached' });

    // A new page gets its own tour; step 2 points at the section tabs.
    await page.goto(W('orders'));
    await card(page).getByText('Every order in one list').waitFor();
    await card(page).getByRole('button', { name: 'Next' }).click();
    await card(page).getByText('Products, coupons and more').waitFor();
    await page.waitForTimeout(700);
    await shot(
      page,
      'tour',
      'orders-step2',
      vp,
      'Orders tour: each step highlights what it explains',
    );

    if (vp === 'desktop') {
      // Voice off is remembered; the last step offers Replay.
      await card(page).getByRole('button', { name: 'Voice on' }).click();
      await card(page).getByRole('button', { name: 'Voice off' }).waitFor();
      await card(page).getByRole('button', { name: 'Next' }).click();
      await card(page).getByRole('button', { name: 'Replay' }).waitFor();
      await shot(
        page,
        'tour',
        'last-step',
        vp,
        'Last step: Replay, Finish, voice off, “show tours” switch',
      );
      await card(page).getByRole('button', { name: 'Finish' }).click();

      // Seen pages stay quiet; the compass button replays the tour.
      await page.goto(W('orders'));
      await page.getByRole('heading', { name: 'Orders & Products' }).waitFor();
      await page.waitForTimeout(1500);
      if (await card(page).count()) throw new Error('tour reopened on a seen page');
      await page.getByRole('button', { name: 'Tour this page' }).click();
      await card(page).getByText('Every order in one list').waitFor();
      await card(page).getByRole('button', { name: 'Skip tour' }).click();

      // Turning off "show a tour…" stops new pages from opening one.
      await page.goto(W('bookings'));
      await card(page).waitFor();
      await card(page).getByLabel('Show a tour the first time I open each page').uncheck();
      await card(page).getByRole('button', { name: 'Skip tour' }).click();
      await page.goto(W('campaigns'));
      await page.getByRole('heading', { name: 'Campaigns' }).waitFor();
      await page.waitForTimeout(1500);
      if (await card(page).count()) throw new Error('tour opened with tours switched off');
    }
    await ctx.close();
  }

  // Homepage intro: tries to speak at once; if the browser blocks it, the pill pulses and the first
  // tap anywhere starts it.
  for (const vp of ['desktop', 'mobile']) {
    const ctx = await newContext(vp);
    await asVisitor(ctx);
    const page = await ctx.newPage();
    track(page, `intro ${vp}`);
    await page.goto(`${BASE}/`);
    await page.locator('#voice-intro').waitFor();
    await page.waitForTimeout(2500);
    const first = await page.evaluate(() => window.__spoken.length);
    if (!first) throw new Error('homepage intro did not try to speak on load');
    await shot(
      page,
      'intro',
      'home',
      vp,
      'Homepage: the intro starts by itself (or on the first tap)',
      {
        fullPage: false,
      },
    );
    await ctx.close();
  }
}
