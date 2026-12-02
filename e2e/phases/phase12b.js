/** Addendum captures (D-079): billing alerts on the owner's phone, Admin → Billing → Reminders & calls. */
import { db } from '../../src/db/knex.js';

export default async function phase12b({ BASE, env, newContext, track, shot, apiLogin }) {
  const gb = await db('workspaces').where({ slug: 'greenbasket-supermarket' }).first('public_id');
  const musa = await apiLogin(
    await newContext('desktop'),
    'musa@greenbasket.ng',
    env.SEED_DEMO_PASSWORD,
  );
  const admin = await apiLogin(
    await newContext('desktop'),
    env.SEED_ADMIN_EMAIL,
    env.SEED_ADMIN_PASSWORD,
    'admin',
  );
  const settings = `${BASE}/app/w/${gb.public_id}/settings/notifications`;

  // The owner verifies a number (Demo Mode fills in the code).
  let ctx = await newContext('desktop', { storageState: musa });
  let page = await ctx.newPage();
  track(page, 'alerts verify');
  await page.goto(settings);
  const card = page.getByRole('heading', { name: 'Billing alerts on your phone' });
  await card.waitFor();
  await card.scrollIntoViewIfNeeded();
  await shot(
    page,
    'settings',
    'billing-alerts-new',
    'desktop',
    'Owner: billing alerts, no number yet',
    {
      fullPage: false,
    },
  );
  await page.getByLabel('Your mobile number').fill('0803 555 0100');
  await page.getByRole('button', { name: 'Send code' }).click();
  await page.getByLabel(/Code sent to/).waitFor();
  await shot(
    page,
    'settings',
    'billing-alerts-code',
    'desktop',
    'Verification code (filled in by Demo Mode)',
    {
      fullPage: false,
    },
  );
  await page.getByRole('button', { name: 'Verify' }).click();
  await page.getByText('Verified', { exact: true }).waitFor();
  await ctx.close();

  for (const vp of ['desktop', 'mobile']) {
    for (const dark of vp === 'desktop' ? [false, true] : [false]) {
      const sfx = dark ? `${vp}-dark` : vp;
      const d = dark ? ' · dark mode' : '';
      ctx = await newContext(vp, { dark, storageState: musa });
      page = await ctx.newPage();
      track(page, `alerts ${sfx}`);
      await page.goto(settings);
      await page.getByText('Verified', { exact: true }).waitFor();
      await shot(
        page,
        'settings',
        'billing-alerts',
        sfx,
        `Settings → Notifications: verified phone, WhatsApp / SMS / AI call switches${d}`,
      );
      await ctx.close();

      ctx = await newContext(vp, { dark, storageState: admin });
      page = await ctx.newPage();
      track(page, `admin outreach ${sfx}`);
      await page.goto(`${BASE}/app/admin/billing`);
      await page.getByRole('tab', { name: 'Reminders & calls' }).click();
      await page.getByRole('heading', { name: 'Messages and calls' }).waitFor();
      await page.getByText('Answered;').first().waitFor();
      if (vp === 'desktop' && !dark) {
        await page.getByRole('button', { name: 'Transcript' }).first().click();
        await page.getByText('Why did it fail?').waitFor();
      }
      await shot(
        page,
        'admin',
        'billing-outreach',
        sfx,
        `Admin → Billing → Reminders & calls: senders, AI calls, templates, log with spend${d}`,
      );
      await ctx.close();
    }
  }
}
