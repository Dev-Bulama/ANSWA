/** Phase 7 captures: AI receptionist calls, call detail, test call, numbers, leads, insights, settings, hosted lead form, admin voice. */
import { db } from '../../src/db/knex.js';

export default async function phase7({ BASE, env, newContext, track, shot, apiLogin }) {
  const DEMO = env.SEED_DEMO_PASSWORD;
  const ws = await db('workspaces')
    .where({ slug: 'summit-air-heating-cooling' })
    .first('id', 'public_id');
  const mike = await apiLogin(await newContext('desktop'), 'mike@summitairhvac.com', DEMO);
  const W = `${BASE}/app/w/${ws.public_id}`;
  const booked = await db('calls')
    .where({ workspace_id: ws.id, outcome: 'booked' })
    .orderBy('started_at', 'desc')
    .first('public_id');
  const urgent = await db('calls')
    .where({ workspace_id: ws.id, outcome: 'transferred' })
    .orderBy('started_at', 'desc')
    .first('public_id');
  const form = await db('lead_sources').where({ workspace_id: ws.id, type: 'form' }).first('token');

  for (const vp of ['desktop', 'mobile']) {
    for (const dark of vp === 'desktop' ? [false, true] : [false]) {
      const sfx = dark ? `${vp}-dark` : vp;
      const d = dark ? ' · dark mode' : '';
      const ctx = await newContext(vp, { dark, storageState: mike });
      const page = await ctx.newPage();
      track(page, `receptionist ${sfx}`);
      await page.goto(`${W}/receptionist`);
      await page.getByText('Calls (30 days)').waitFor();
      await page.getByRole('row').nth(3).waitFor();
      await shot(
        page,
        'receptionist',
        'calls',
        sfx,
        `Calls: 30-day stats, revenue saved, search and outcome filter, call log${d}`,
      );
      await page.goto(`${W}/receptionist/calls/${booked.public_id}`);
      await page.getByRole('heading', { name: 'Transcript' }).waitFor();
      await shot(
        page,
        'receptionist',
        'call-booked',
        sfx,
        `Call detail: summary, next step, transcript, captured details, linked booking${d}`,
      );
      await page.goto(`${W}/receptionist/insights`);
      await page.getByRole('heading', { name: 'When customers call' }).waitFor();
      await shot(
        page,
        'receptionist',
        'insights',
        sfx,
        `Insights: answered/booked/recovered, revenue saved, call heatmap, outcomes, speed-to-lead${d}`,
      );
      await page.goto(`${W}/receptionist/leads`);
      await page.getByRole('heading', { name: 'Recent leads' }).waitFor();
      await page.getByRole('row').nth(3).waitFor();
      await shot(
        page,
        'receptionist',
        'leads',
        sfx,
        `Leads: sources (form, Facebook, Google), recent leads with response times, do-not-contact list${d}`,
      );
      if (!dark) {
        await page.goto(`${W}/receptionist/numbers`);
        await page.getByText('Keep your number: forward it').waitFor();
        await shot(
          page,
          'receptionist',
          'numbers',
          sfx,
          'Numbers: the receptionist number and carrier call-forwarding codes',
        );
        await page.goto(`${W}/receptionist/settings`);
        await page.getByRole('heading', { name: 'Routing' }).waitFor();
        await shot(
          page,
          'receptionist',
          'settings',
          sfx,
          'Settings: greeting, voice, disclosures, routing, transfers, text-back, alerts, speed-to-lead and quiet hours',
        );
      }
      if (vp === 'desktop' && !dark) {
        await page.goto(`${W}/receptionist/calls/${urgent.public_id}`);
        await page.getByRole('heading', { name: 'Transcript' }).waitFor();
        await shot(
          page,
          'receptionist',
          'call-urgent',
          sfx,
          'Call detail: an urgent no-heat call transferred to the on-call technician',
        );
        // Test call: book by "voice" (typed).
        await page.goto(`${W}/receptionist/test`);
        await page.getByRole('button', { name: 'Call', exact: true }).click();
        const t = page.getByRole('list', { name: 'Call transcript' });
        await t
          .getByText(/Summit Air/)
          .first()
          .waitFor();
        await shot(
          page,
          'receptionist',
          'test-call-start',
          sfx,
          'Test call: the greeting with the AI disclosure',
        );
        for (const line of [
          'Hi, how much is the Comfort Club plan?',
          'Great. Can I book an AC tune-up?',
          'The second one',
          'Jordan Ellis',
        ]) {
          await page.getByLabel('What you say').fill(line);
          await page.getByRole('button', { name: 'Send' }).click();
          await t.getByText(line).waitFor();
          await page.getByText('Assistant is thinking…').waitFor({ state: 'hidden' });
          if (await t.getByText(/You’re all set/).isVisible()) break;
        }
        await t.getByText(/You’re all set/).waitFor();
        await shot(
          page,
          'receptionist',
          'test-call-booked',
          sfx,
          'Test call: a question answered from the knowledge base, then a booking made by phone',
        );
        await page.getByLabel('What you say').fill('No thanks, bye');
        await page.getByRole('button', { name: 'Send' }).click();
        await page.getByRole('heading', { name: 'After the call' }).waitFor();
        await shot(
          page,
          'receptionist',
          'test-call-summary',
          sfx,
          'Test call: the post-call summary the owner receives',
        );
        // One-click phone line.
        await page.goto(`${W}/receptionist/numbers`);
        await page.getByRole('button', { name: 'Get my AI phone line' }).first().click();
        const dialog = page.getByRole('dialog', { name: 'Get your AI phone line' });
        await dialog.getByLabel('Area code').fill('214');
        await shot(
          page,
          'receptionist',
          'line-connect',
          sfx,
          'Get your AI phone line: one click, included in the plan',
          { fullPage: false },
        );
        await dialog.getByText('I’d like to pick the number myself').click();
        await dialog.getByRole('button', { name: 'Use this' }).first().waitFor();
        await shot(
          page,
          'receptionist',
          'line-pick',
          sfx,
          'Optional: pick a specific number (no prices shown)',
          { fullPage: false },
        );
        await page.keyboard.press('Escape');
        await page.goto(`${W}/receptionist/leads`);
        await page.getByRole('button', { name: 'Add lead source' }).first().click();
        await page.getByRole('dialog', { name: 'Add a lead source' }).waitFor();
        await page.getByRole('radio', { name: /Facebook Lead Ads/ }).click();
        await shot(
          page,
          'receptionist',
          'lead-source-new',
          sfx,
          'Add a lead source: form, webhook, Facebook Lead Ads, Google Ads',
          { fullPage: false },
        );
      }
      await ctx.close();
    }
  }
  // Clean up the screenshot booking.
  await db('bookings')
    .where({ workspace_id: ws.id, channel: 'phone', customer_name: 'Jordan Ellis' })
    .where('created_at', '>', new Date(Date.now() - 900_000))
    .update({ status: 'cancelled', cancel_reason: 'Screenshot test' });

  // ---------------- hosted lead form ----------------
  for (const vp of ['desktop', 'mobile']) {
    const ctx = await newContext(vp);
    const page = await ctx.newPage();
    track(page, `lead form ${vp}`, { expect4xx: vp === 'mobile' });
    await page.goto(`${BASE}/f/${form.token}`);
    await page.getByRole('heading', { name: 'Get a free quote' }).waitFor();
    await shot(
      page,
      'lead-form',
      'form',
      vp,
      'Hosted lead form with consent wording (also embeddable)',
    );
    if (vp === 'mobile') {
      await page.getByRole('button', { name: 'Send' }).click();
      await page.getByText('Please enter your name').waitFor();
      await shot(
        page,
        'lead-form',
        'errors',
        vp,
        'Lead form: validation and the required consent box',
      );
    }
    await ctx.close();
  }

  // ---------------- admin ----------------
  const admin = await apiLogin(
    await newContext('desktop'),
    env.SEED_ADMIN_EMAIL,
    env.SEED_ADMIN_PASSWORD,
    'admin',
  );
  for (const vp of ['desktop', 'mobile']) {
    for (const dark of vp === 'desktop' ? [false, true] : [false]) {
      const ctx = await newContext(vp, { dark, storageState: admin });
      const page = await ctx.newPage();
      const sfx = dark ? `${vp}-dark` : vp;
      track(page, `admin voice ${sfx}`);
      await page.goto(`${BASE}/app/admin/voice`);
      await page.getByRole('heading', { name: 'Natural real-time voice' }).waitFor();
      await shot(
        page,
        'admin',
        'voice',
        sfx,
        `Admin → Voice: Twilio account, number pricing and markup, realtime voice engine and gateway${dark ? ' · dark mode' : ''}`,
      );
      await ctx.close();
    }
  }
}
