/** D-128: Voicebip: admin provider card, and a business connecting its own Voicebip account. */
import { db } from '../../src/db/knex.js';
import { encrypt } from '../../src/lib/crypto.js';

export default async function phaseVoicebip({ BASE, env, newContext, track, shot, apiLogin }) {
  const admin = await apiLogin(
    await newContext('desktop'),
    env.SEED_ADMIN_EMAIL,
    env.SEED_ADMIN_PASSWORD,
    'admin',
  );
  {
    const ctx = await newContext('desktop', { storageState: admin });
    const page = await ctx.newPage();
    track(page, 'admin voicebip');
    await page.goto(`${BASE}/app/admin/voice`);
    const card = page.getByText('Webhook signing secret').first();
    await card.waitFor();
    await card.scrollIntoViewIfNeeded();
    await shot(page, 'admin', 'voice-voicebip', 'desktop', 'Admin: Voicebip provider card');
    const guards = page.getByText('Call cost guards');
    await guards.scrollIntoViewIfNeeded();
    await shot(page, 'admin', 'voice-cost-guards', 'desktop', 'Admin: call cost guards');
    await ctx.close();
  }

  const ws = await db('workspaces').where({ slug: 'adaeze-couture' }).first('id', 'public_id');
  const W = (p) => `${BASE}/app/w/${ws.public_id}/${p}`;
  const ada = await apiLogin(
    await newContext('desktop'),
    'adaeze@adaezecouture.ng',
    env.SEED_DEMO_PASSWORD,
  );
  for (const vp of ['desktop', 'mobile']) {
    const ctx = await newContext(vp, { storageState: ada });
    const page = await ctx.newPage();
    track(page, `voicebip own ${vp}`);
    await page.goto(W('receptionist/numbers'));
    await page
      .getByRole('button', { name: /Get my AI phone line/ })
      .first()
      .click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('button', { name: /Use my own Voicebip/ }).waitFor();
    await shot(page, 'receptionist', 'line-dialog', vp, 'Get a line: platform or own Voicebip');
    await dialog.getByRole('button', { name: /Use my own Voicebip/ }).click();
    await dialog.getByLabel('Voicebip API key').fill('vb_live_example_key_123456');
    await shot(page, 'receptionist', 'voicebip-key', vp, 'Own Voicebip: paste the API key');
    await ctx.close();
  }
  // Connected state (the real key check needs Voicebip itself, so store a connection directly).
  await db('integrations').where({ workspace_id: ws.id, provider: 'voicebip' }).delete();
  await db('integrations').insert({
    workspace_id: ws.id,
    provider: 'voicebip',
    status: 'connected',
    credentials_enc: encrypt(JSON.stringify({ apiKey: 'vb_example', signingSecret: 'x' })),
    config: JSON.stringify({ generatedSecret: true }),
  });
  {
    const ctx = await newContext('desktop', { storageState: ada });
    const page = await ctx.newPage();
    track(page, 'voicebip connected');
    await page.goto(W('receptionist/numbers'));
    await page.getByText('Your own Voicebip account is connected').waitFor();
    await page
      .getByRole('button', { name: /Get my AI phone line/ })
      .first()
      .click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('button', { name: /Use my own Voicebip/ }).click();
    await dialog.getByText('Your Voicebip account is connected').waitFor();
    await shot(page, 'receptionist', 'voicebip-connected', 'desktop', 'Own Voicebip connected');
    await ctx.close();
  }
}
