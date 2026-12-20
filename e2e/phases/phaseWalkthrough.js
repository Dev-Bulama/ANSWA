/**
 * Walkthrough captures (D-172, D-174): an artist signs up and adds a song; the listen page and booking
 * email prospects get; the agency screens; the admin's USD gateway choice.
 * Run with the app in Demo Mode: npm run screenshots -- --phase Walkthrough
 */
import { db } from '../../src/db/knex.js';

const assert = (cond, msg) => {
  if (!cond) throw new Error(`E2E check failed: ${msg}`);
  process.stdout.write(`\n  ✓ ${msg}`);
};

/** A 70-second mono WAV: quiet verse, loud chorus from 28 s to 52 s, quiet outro. */
function demoSong() {
  const rate = 22050;
  const secs = 70;
  const n = rate * secs;
  const data = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) {
    const t = i / rate;
    const loud = t > 28 && t < 52;
    const amp = (loud ? 0.55 : 0.12) * (0.75 + 0.25 * Math.sin(t * 2.1));
    const v =
      amp *
      (Math.sin(2 * Math.PI * 220 * t) * 0.5 +
        Math.sin(2 * Math.PI * 277 * t) * 0.3 +
        Math.sin(2 * Math.PI * 330 * t) * 0.2);
    data.writeInt16LE(Math.round(v * 32767), i * 2);
  }
  const h = Buffer.alloc(44);
  h.write('RIFF', 0);
  h.writeUInt32LE(36 + data.length, 4);
  h.write('WAVE', 8);
  h.write('fmt ', 12);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24);
  h.writeUInt32LE(rate * 2, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write('data', 36);
  h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}

export default async function phaseWalkthrough({ BASE, env, newContext, track, shot, apiLogin }) {
  // ------------------------------------------------------------ 1. artist signs up
  const ctx = await newContext('desktop');
  const page = await ctx.newPage();
  track(page, 'artist');
  const email = `grace.${Date.now()}@gracemelody.example`;
  await page.goto(`${BASE}/app/register`);
  await page.getByLabel('Your name').fill('Grace Melody');
  await page.getByLabel('Work email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill('grace-melody-2026');
  await page.getByLabel(/Business name/).fill('Grace Melody Music');
  await shot(page, 'artist', '01-sign-up', 'desktop', 'Step 1: create an account', {
    fullPage: false,
  });
  await page.getByRole('button', { name: 'Create my account' }).click();
  await page.waitForURL(/\/onboarding$/);
  await page.getByLabel('What kind of business is it?').selectOption('music_artist');
  await page
    .getByLabel(/What do you do/)
    .fill(
      'Gospel artist and worship leader. Live ministrations for churches, weddings and conferences.',
    );
  await shot(
    page,
    'artist',
    '02-business-type',
    'desktop',
    'Step 2: choose “Music Artist” and describe your music',
    { fullPage: false },
  );
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('link', { name: 'Skip for now' }).click();
  await page.waitForURL(/\/app\/w\/[0-9A-Z]{26}$/);
  const wsId = page.url().split('/').pop();
  const ws = await db('workspaces').where({ public_id: wsId }).first();
  assert(ws.industry === 'music_artist', 'the business type is saved as Music Artist');

  // ------------------------------------------------------------ 2. Music tab
  await page.goto(`${BASE}/app/w/${wsId}/growth?tab=music`);
  await page.getByRole('heading', { name: 'Growth Agent' }).waitFor();
  await page.getByText('Your songs').waitFor();
  await shot(page, 'artist', '03-music-tab', 'desktop', 'Step 3: Growth Agent → Music tab');

  await page.getByRole('button', { name: 'Add a song' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add a song' });
  await dialog.waitFor();
  await dialog
    .getByLabel('Song file')
    .setInputFiles({ name: 'Faithful God.wav', mimeType: 'audio/wav', buffer: demoSong() });
  await dialog.getByText(/^Preview:/).waitFor({ timeout: 20_000 });
  await dialog.getByLabel('Song title').fill('Faithful God');
  await dialog.getByLabel(/Genre/).fill('Gospel');
  await dialog
    .getByLabel(/About the song/)
    .fill('A joyful praise song for Sunday services, weddings and thanksgiving.');
  const start = await dialog.getByLabel('Where the preview starts').inputValue();
  assert(Number(start) >= 20 && Number(start) <= 30, `the loud chorus is picked (${start}s)`);
  await shot(
    page,
    'artist',
    '04-add-song',
    'desktop',
    'Step 4: upload the song; the strongest 30 seconds are picked for you (drag to change)',
    { fullPage: false },
  );
  await dialog.getByRole('button', { name: 'Save song' }).click();
  await dialog.waitFor({ state: 'hidden', timeout: 30_000 });
  await page.getByText('In emails').waitFor();
  await shot(
    page,
    'artist',
    '05-song-saved',
    'desktop',
    'Step 5: the song is saved; the starred one is used in your emails',
  );

  // ------------------------------------------------------------ 3. what prospects see
  const t = await db('growth_tracks').where({ workspace_id: ws.id }).first();
  assert(t.preview_file_id, 'the preview clip was uploaded');
  for (const vp of ['desktop', 'mobile']) {
    const c = await newContext(vp);
    const p = await c.newPage();
    track(p, `listen ${vp}`);
    await p.goto(`${BASE}/m/${t.share_token}`);
    await p.getByRole('heading', { name: 'Faithful God' }).waitFor();
    await shot(
      p,
      'artist',
      '06-listen-page',
      vp,
      'The page the email button opens: play, download, book',
    );
    await c.close();
  }

  const { writeEmail, renderHtml } = await import('../../src/modules/growth/compose.js');
  const settings = { offer: 'Gospel artist and worship leader', signature: 'Grace Melody' };
  const msg = await writeEmail(
    ws,
    {
      name: 'Living Faith Chapel',
      category: 'church',
      city: 'Abuja',
      signals: '{}',
      contact_name: 'Pastor Daniel Ade',
    },
    settings,
    1,
  );
  const html = renderHtml(msg, {
    clickUrl: `${BASE}/m/${t.share_token}`,
    unsubscribeUrl: `${BASE}/g/demo/unsubscribe`,
    settings,
    business: 'Grace Melody Music',
    label: '▶ Listen to “Faithful God”',
  });
  const mail = await (await newContext('desktop')).newPage();
  await mail.setContent(
    `<div style="font-family:Arial,sans-serif;max-width:620px;margin:32px auto;padding:24px;border:1px solid #e5e7eb;border-radius:12px"><p style="color:#6b7280;margin:0 0 4px">To: Pastor Daniel · Living Faith Chapel</p><h2 style="margin:0 0 16px">${msg.subject}</h2>${html}</div>`,
  );
  await shot(mail, 'artist', '07-booking-email', 'desktop', 'The booking email a church receives');
  await ctx.close();

  // ------------------------------------------------------------ 4. agency
  const sky = await db('workspaces').where({ slug: 'skyline-digital-agency' }).first();
  const tolu = await apiLogin(
    await newContext('desktop'),
    'tolu@skylinedigital.ng',
    env.SEED_DEMO_PASSWORD,
  );
  for (const vp of ['desktop', 'mobile']) {
    const c = await newContext(vp, { storageState: tolu });
    const p = await c.newPage();
    track(p, `agency ${vp}`);
    await p.goto(`${BASE}/app/w/${sky.public_id}/billing/plans`);
    await p.waitForLoadState('networkidle');
    if (vp === 'desktop')
      await shot(p, 'agency', '01-plans', vp, 'Step 1: pick the Agency plan (Billing → Plans)');
    await p.goto(`${BASE}/app/w/${sky.public_id}/billing/agency`);
    await p.getByRole('heading', { name: 'Clients' }).waitFor();
    await p.getByRole('row').nth(1).waitFor();
    await shot(
      p,
      'agency',
      '02-clients',
      vp,
      'Step 2: Billing → Agency: clients, what they pay you, your margin',
    );
    if (vp === 'desktop') {
      await p.getByRole('button', { name: 'Add client' }).first().click();
      await p.getByRole('dialog', { name: 'Add a client' }).waitFor();
      await shot(
        p,
        'agency',
        '03-add-client',
        vp,
        'Step 3: add a client: plan, your price, copy a setup',
        {
          fullPage: false,
        },
      );
      await p.keyboard.press('Escape');
      await p.getByText('White-label').first().scrollIntoViewIfNeeded();
      await shot(
        p,
        'agency',
        '04-white-label',
        vp,
        'Step 4: white-label: your logo, colours, domain and email server',
        {
          fullPage: false,
        },
      );
      await p.getByRole('row').nth(1).getByRole('link').first().click();
      await p.waitForURL(/\/app\/w\/[0-9A-Z]{26}$/);
      await p.waitForLoadState('networkidle');
      await shot(
        p,
        'agency',
        '05-open-client',
        vp,
        'Step 5: open a client’s dashboard to set it up for them',
        {
          fullPage: false,
        },
      );
    }
    await c.close();
  }

  // ------------------------------------------------------------ 5. admin: USD gateway
  const admin = await apiLogin(
    await newContext('desktop'),
    env.SEED_ADMIN_EMAIL,
    env.SEED_ADMIN_PASSWORD,
    'admin',
  );
  const c = await newContext('desktop', { storageState: admin });
  const p = await c.newPage();
  track(p, 'admin gateways');
  await p.goto(`${BASE}/app/admin/billing?tab=gateways`);
  await p.getByText('Which gateway takes each currency').waitFor();
  await shot(
    p,
    'admin',
    'usd-gateway',
    'desktop',
    'Admin → Billing → Gateways: Flutterwave for US dollars, settled to your Nigerian bank',
  );
  await c.close();
}
