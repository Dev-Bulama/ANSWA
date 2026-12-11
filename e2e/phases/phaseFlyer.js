/** D-121 captures: a flyer in Content Studio with an uploaded logo (pre-selected) and the contact bar switch. */
import sharp from 'sharp';
import { db } from '../../src/db/knex.js';

export default async function phaseFlyer({ BASE, env, newContext, track, shot, apiLogin }) {
  const ws = await db('workspaces').where({ slug: 'adaeze-couture' }).first('public_id');
  const ada = await apiLogin(
    await newContext('mobile'),
    'adaeze@adaezecouture.ng',
    env.SEED_DEMO_PASSWORD,
  );
  // A transparent two-colour logo.
  const logo = await sharp({
    create: { width: 300, height: 300, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
  })
    .composite([
      {
        input: Buffer.from(
          '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="300"><circle cx="150" cy="120" r="90" fill="#5a3a22"/><rect x="60" y="230" width="180" height="40" rx="12" fill="#c8945a"/></svg>',
        ),
      },
    ])
    .png()
    .toBuffer();
  const ctx = await newContext('mobile', { storageState: ada });
  const page = await ctx.newPage();
  track(page, 'flyer mobile');
  await page.goto(`${BASE}/app/w/${ws.public_id}/content/brand`);
  await page.getByLabel('Phone or WhatsApp for flyers').fill('0803 555 0101');
  await page.getByLabel('Location for flyers').fill('GRA Phase 2, Port Harcourt');
  await page.getByRole('button', { name: 'Save brand kit' }).click();
  await page.getByText('Brand kit saved').waitFor();
  await page.getByLabel('Location for flyers').scrollIntoViewIfNeeded();
  await shot(page, 'content', 'brand-kit-contact', 'mobile', 'Contact details for flyers');
  await page.goto(`${BASE}/app/w/${ws.public_id}/content`);
  await page.getByRole('heading', { name: 'Describe your image' }).waitFor();
  await page.getByLabel('What should it show?').fill('Bridal makeup and gele, weekend promo');
  await page.getByLabel('Type').selectOption('flyer');
  await page.locator('input[type=file][accept^="image/png"]').setInputFiles({
    name: 'mark.png',
    mimeType: 'image/png',
    buffer: logo,
  });
  const kind = page.getByRole('combobox', { name: /How to use mark/ });
  await kind.waitFor();
  if ((await kind.inputValue()) !== 'logo') throw new Error('uploaded logo was not pre-selected');
  await page.getByText('Put my contact details on it').first().scrollIntoViewIfNeeded();
  await shot(page, 'content', 'studio-flyer', 'mobile', 'Flyer with logo and contact bar');
  await ctx.close();
}
