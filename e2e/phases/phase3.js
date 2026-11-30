/** Phase 3 captures: widget on a site, hosted chat page, homepage demo + trial, channels, customiser, onboarding. */
import { db } from '../../src/db/knex.js';
import { newPublicId } from '../../src/lib/ids.js';
import { sha256 } from '../../src/lib/crypto.js';
import { setFetcher } from '../../src/modules/kb/crawler.js';
import { getHandler } from '../../src/jobs/registry.js';
import '../../src/modules/onboarding/trial.js';

const TRIAL_HOME = `<!doctype html><html lang="en"><head><title>Mama Put Lagos | Home-cooked food in Ikeja</title>
<meta name="description" content="Affordable home-cooked Nigerian meals in Ikeja, delivered hot across Lagos.">
<meta name="theme-color" content="#b45309"><meta property="og:site_name" content="Mama Put Lagos"></head>
<body><header><nav><a href="/">Home</a><a href="/menu">Our Menu</a><a href="/delivery">Delivery</a><a href="/catering">Catering</a></nav></header>
<main><h1>Mama Put Lagos</h1><p>We cook fresh jollof rice, egusi soup and pounded yam every day in Ikeja.</p>
<h2>Prices</h2><p>Jollof rice and chicken costs ₦3,000. Egusi soup with pounded yam costs ₦3,500. Small chops for 20 people cost ₦25,000.</p>
<h2>Delivery</h2><p>We deliver anywhere in Lagos. Delivery within Ikeja is ₦1,000; Lekki and Victoria Island are ₦2,500.</p>
<h2>Opening hours</h2><p>We are open every day from 8am to 9pm.</p>
<p>Call <a href="tel:+2348035550199">0803 555 0199</a>.</p></main></body></html>`;

export default async function phase3({ BASE, env, newContext, track, shot, apiLogin }) {
  const DEMO = env.SEED_DEMO_PASSWORD;
  const wsBySlug = async (slug) => {
    const w = await db('workspaces').where({ slug }).first();
    const b = await db('bots').where({ workspace_id: w.id }).orderBy('id').first();
    return { ws: w.public_id, bot: b.public_id, slug: b.slug };
  };
  const bisi = await wsBySlug('iya-bisis-kitchen');
  const green = await wsBySlug('greenbasket-supermarket');
  const ada = await wsBySlug('adaeze-couture');
  const bisiState = await apiLogin(await newContext('desktop'), 'bisi@iyabisiskitchen.ng', DEMO);
  const adaState = await apiLogin(await newContext('desktop'), 'adaeze@adaezecouture.ng', DEMO);
  const greenState = await apiLogin(await newContext('desktop'), 'musa@greenbasket.ng', DEMO);

  async function chat(panel, text) {
    const box = panel.getByRole('textbox', { name: 'Type your message…' });
    await box.fill(text);
    await box.press('Enter');
    await panel.page().waitForFunction(
      () => {
        const root = document.querySelector('[data-chat-widget]')?.shadowRoot;
        return root && !root.querySelector('.typing') && !root.querySelector('.go[disabled]');
      },
      null,
      { timeout: 15000 },
    );
    await panel.page().waitForTimeout(900);
  }
  const openWidget = async (page) => {
    await page.getByRole('button', { name: 'Open chat' }).click();
    const panel = page.getByRole('dialog').first();
    await panel.waitFor();
    return panel;
  };

  // ---------------- marketing: homepage demo + try it ----------------
  for (const vp of ['desktop', 'mobile']) {
    const ctx = await newContext(vp);
    const page = await ctx.newPage();
    track(page, `home ${vp}`);
    await page.goto(`${BASE}/`);
    await shot(
      page,
      'marketing',
      'home-with-demo-and-try',
      vp,
      'Homepage: live demo and “Try it on your website”',
    );
    await page.getByRole('button', { name: 'Start the demo chat' }).click();
    const panel = page.getByRole('dialog', { name: 'Iya Bisi Assistant' });
    await panel.waitFor();
    await chat(panel, 'Una dey deliver to Yaba?');
    await chat(panel, 'How much is pounded yam and egusi?');
    await shot(
      page,
      'marketing',
      'home-demo-chat',
      vp,
      'Homepage live demo: chatting with Iya Bisi’s real assistant',
      { fullPage: false },
    );
    await ctx.close();
  }
  {
    const ctx = await newContext('desktop');
    const page = await ctx.newPage();
    track(page, 'home try error');
    await page.goto(`${BASE}/?try_error=${encodeURIComponent('Enter your website address')}#try`);
    await page.locator('#try').scrollIntoViewIfNeeded();
    await shot(
      page,
      'marketing',
      'try-validation',
      'desktop',
      '“Try it on your website” with a validation message',
    );
    await ctx.close();
  }

  // A trial built from a (fake) website, run in this process so no real site is fetched.
  const trialId = newPublicId();
  await db('trial_sessions').insert({
    public_id: trialId,
    url: 'https://mamaput.example/',
    host: 'mamaput.example',
    status: 'queued',
    ip_hash: sha256('screenshots'),
    expires_at: new Date(Date.now() + 86400_000),
  });
  setFetcher(async (url) => ({
    status: new URL(url).pathname === '/' ? 200 : 404,
    headers: { 'content-type': 'text/html' },
    url,
    text: () => (new URL(url).pathname === '/' ? TRIAL_HOME : 'not found'),
  }));
  await getHandler('trial.learn')({ trialId });
  for (let i = 0; i < 40; i++) {
    const st = await (await fetch(`${BASE}/try/${trialId}/status`)).json();
    if (st.status === 'ready') break;
    await new Promise((r) => setTimeout(r, 500));
  }
  for (const vp of ['desktop', 'mobile']) {
    const ctx = await newContext(vp);
    const page = await ctx.newPage();
    track(page, `try ${vp}`);
    await page.goto(`${BASE}/try/${trialId}`);
    const frame = page.frameLocator('#trial-frame');
    // The launcher sits at the bottom of the framed site; the hero button opens the same chat.
    await frame.getByRole('button', { name: 'Ask us anything' }).click();
    const panel = frame.getByRole('dialog').first();
    await panel.waitFor();
    await panel
      .getByRole('textbox', { name: 'Type your message…' })
      .fill('How much is jollof rice?');
    await panel.getByRole('textbox', { name: 'Type your message…' }).press('Enter');
    await page.waitForTimeout(2500);
    await shot(
      page,
      'marketing',
      'try-ready',
      vp,
      'Try it on your website: an assistant built from the visitor’s own site (preview for 24 h)',
    );
    await ctx.close();
  }

  // ---------------- the widget on a website ----------------
  for (const vp of ['desktop', 'mobile']) {
    const ctx = await newContext(vp);
    const page = await ctx.newPage();
    track(page, `widget ${vp}`);
    await page.goto(`${BASE}/demo-site?bot=${bisi.bot}`);
    await shot(
      page,
      'widget',
      'launcher',
      vp,
      'Website with the chat launcher (custom label and colour)',
      { fullPage: false },
    );
    const panel = await openWidget(page);
    await shot(
      page,
      'widget',
      'open-greeting',
      vp,
      'Widget open: greeting, quick replies, WhatsApp and call buttons',
      { fullPage: false },
    );
    await panel.getByRole('button', { name: 'Do you deliver to my area?' }).click();
    await page.waitForTimeout(2500);
    await chat(panel, 'Una get pepper soup? How much?');
    await shot(
      page,
      'widget',
      'conversation',
      vp,
      'Streaming answers grounded in the knowledge base (citations stripped)',
      { fullPage: false },
    );
    await page.getByRole('button', { name: 'More options' }).click();
    await shot(
      page,
      'widget',
      'menu',
      vp,
      'Widget menu: talk to a person, WhatsApp, call, email transcript, rate, sound',
      { fullPage: false },
    );
    if (vp === 'desktop') {
      await page.getByRole('menuitem', { name: 'Email me this chat' }).click();
      await shot(page, 'widget', 'transcript', vp, 'Email the transcript to yourself', {
        fullPage: false,
      });
      await page.getByRole('button', { name: 'Cancel' }).click();
      await page.getByRole('button', { name: 'More options' }).click();
      await page.getByRole('menuitem', { name: 'Rate this chat' }).click();
      await page.getByRole('radio', { name: '5 / 5' }).click();
      await shot(page, 'widget', 'rating', vp, 'Rate the conversation', { fullPage: false });
      await page.getByRole('button', { name: 'Cancel' }).click();
      await page.getByRole('button', { name: 'More options' }).click();
    }
    await page.getByRole('menuitem', { name: 'Talk to a person' }).click();
    await page.waitForTimeout(600);
    await shot(
      page,
      'widget',
      'handoff',
      vp,
      '“Talk to a person”: the bot pauses and the team is alerted',
      { fullPage: false },
    );
    await ctx.close();
  }
  {
    const ctx = await newContext('desktop');
    const page = await ctx.newPage();
    track(page, 'prechat');
    await page.goto(`${BASE}/demo-site?bot=${green.bot}`);
    await openWidget(page);
    await shot(
      page,
      'widget',
      'pre-chat-form',
      'desktop',
      'Pre-chat form (GreenBasket asks for name and phone)',
      { fullPage: false },
    );
    await ctx.close();
  }
  for (const vp of ['desktop', 'mobile']) {
    const ctx = await newContext(vp);
    const page = await ctx.newPage();
    track(page, `hosted ${vp}`);
    await page.goto(`${BASE}/c/${bisi.slug}`);
    const panel = page.getByRole('dialog').first();
    await panel.waitFor();
    await chat(panel, 'Are you open on Sunday?');
    await shot(
      page,
      'widget',
      'hosted-chat-page',
      vp,
      'Hosted chat page /c/:slug for businesses without a website',
      { fullPage: false },
    );
    await ctx.close();
  }

  // ---------------- dashboard ----------------
  for (const vp of ['desktop', 'mobile']) {
    for (const dark of vp === 'desktop' ? [false, true] : [false]) {
      const ctx = await newContext(vp, { dark, storageState: bisiState });
      const page = await ctx.newPage();
      track(page, `dash ${vp}${dark ? ' dark' : ''}`);
      const sfx = dark ? `${vp}-dark` : vp;
      const d = dark ? ' · dark mode' : '';
      const W = `${BASE}/app/w/${bisi.ws}`;
      await page.goto(`${W}/channels`);
      await page.getByText('Live on 2 sites').waitFor();
      await shot(
        page,
        'dashboard',
        'channels',
        sfx,
        `Channels: website chat install status, hosted link, upcoming channels${d}`,
      );
      await page.goto(`${W}/channels/web/${bisi.bot}`);
      await page.frameLocator('iframe[title="Widget preview"]').getByRole('dialog').waitFor();
      await page.waitForTimeout(800);
      await shot(
        page,
        'dashboard',
        'widget-appearance',
        sfx,
        `Widget customiser: appearance with live preview${d}`,
        { fullPage: vp === 'mobile' },
      );
      if (!dark) {
        await page.getByRole('radio', { name: 'Dark' }).click();
        await page.getByRole('textbox', { name: 'Subtitle' }).fill('We reply in seconds');
        await page.waitForTimeout(900);
        await shot(
          page,
          'dashboard',
          'widget-live-preview-edit',
          sfx,
          'Unsaved changes (dark theme, new subtitle) update the preview instantly',
        );
        await page.getByRole('button', { name: 'Discard' }).click();
        await page.getByRole('tab', { name: 'Behaviour' }).click();
        await shot(
          page,
          'dashboard',
          'widget-behaviour',
          sfx,
          'Behaviour: quick replies, pre-chat form, uploads, voice, handoff, WhatsApp, hours',
        );
      }
      await page.getByRole('tab', { name: 'Install' }).click();
      await shot(
        page,
        'dashboard',
        'widget-install',
        sfx,
        `Install: snippet, platform guides, site check, developer email, chat page + QR, allowed domains${d}`,
      );
      if (vp === 'desktop' && !dark) {
        await page.getByRole('tab', { name: 'WordPress' }).click();
        await page.getByRole('button', { name: 'Check my site' }).click();
        await page
          .getByRole('alert')
          .first()
          .waitFor()
          .catch(() => {});
        await page.waitForTimeout(500);
        await shot(
          page,
          'dashboard',
          'widget-install-wordpress-check',
          sfx,
          'WordPress plugin download and the “Check my site” result',
        );
        await page.goto(W);
        await shot(
          page,
          'dashboard',
          'home-checklist',
          sfx,
          'Home: “Put the chat widget on your website” is ticked once it loads on a site; conversations and leads counted',
        );
      }
      await ctx.close();
    }
  }
  {
    const ctx = await newContext('desktop', { storageState: greenState });
    const page = await ctx.newPage();
    track(page, 'green hours');
    await page.goto(`${BASE}/app/w/${green.ws}/channels/web/${green.bot}`);
    await page.getByRole('tab', { name: 'Behaviour' }).click();
    await page.getByText('Business hours').scrollIntoViewIfNeeded();
    await shot(
      page,
      'dashboard',
      'widget-business-hours',
      'desktop',
      'Business hours and away message (GreenBasket)',
    );
    await ctx.close();
  }

  // ---------------- onboarding wizard (Adaeze is mid-setup) ----------------
  const ctx = await newContext('desktop', { storageState: adaState });
  const page = await ctx.newPage();
  track(page, 'onboarding');
  const csrf = (await ctx.cookies()).find((c) => c.name === 'csrf_token')?.value;
  const setStep = (step, pg = page) =>
    pg.request.patch(`${BASE}/api/w/${ada.ws}/onboarding`, {
      data: { step },
      headers: { 'X-CSRF-Token': decodeURIComponent(csrf ?? '') },
    });
  await page.goto(`${BASE}/app/w/${ada.ws}`);
  await shot(
    page,
    'onboarding',
    'home-banner',
    'desktop',
    'Home nudges owners who haven’t finished setup',
  );
  const steps = [
    ['business', 'Step 1: tell us about your business'],
    ['website', 'Step 2: read my website'],
    [
      'brand',
      'Step 3: colour, greeting and quick replies (what we learned from the site at the top)',
    ],
    ['preview', 'Step 4: preview the assistant on a mock of their site'],
    ['install', 'Step 5: put it live, with WhatsApp and phone up next'],
  ];
  for (const [step, caption] of steps) {
    await setStep(step);
    await page.goto(`${BASE}/app/w/${ada.ws}/onboarding`);
    await page.getByRole('heading', { level: 1 }).waitFor();
    if (step === 'preview') await page.frameLocator('iframe').getByRole('dialog').first().waitFor();
    await shot(page, 'onboarding', `step-${step}`, 'desktop', caption);
  }
  await ctx.close();
  const m = await newContext('mobile', { storageState: adaState });
  const mp = await m.newPage();
  track(mp, 'onboarding mobile');
  await setStep('brand', mp);
  await mp.goto(`${BASE}/app/w/${ada.ws}/onboarding`);
  await mp.getByRole('heading', { level: 1 }).waitFor();
  await shot(mp, 'onboarding', 'step-brand', 'mobile', 'Setup wizard on a phone');
  await m.close();
}
