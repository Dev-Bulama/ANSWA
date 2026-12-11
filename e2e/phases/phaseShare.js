/** D-120 captures: reference uploads in Content Studio, the share dialog, the public share page. */
import sharp from 'sharp';
import { db } from '../../src/db/knex.js';

export default async function phaseShare({ BASE, env, newContext, track, shot, apiLogin }) {
  const ws = await db('workspaces').where({ slug: 'adaeze-couture' }).first('public_id');
  const ada = await apiLogin(
    await newContext('mobile'),
    'adaeze@adaezecouture.ng',
    env.SEED_DEMO_PASSWORD,
  );
  const photo = await sharp({
    create: { width: 600, height: 600, channels: 3, background: '#d97706' },
  })
    .jpeg()
    .toBuffer();
  const ctx = await newContext('mobile', { storageState: ada });
  const page = await ctx.newPage();
  track(page, 'share mobile');
  // Phones can share files (WhatsApp status, stories): show that option like a real phone would.
  await page.addInitScript(() => {
    navigator.canShare = () => true;
    navigator.share = async () => {};
  });
  await page.goto(`${BASE}/app/w/${ws.public_id}/content`);
  await page.getByRole('heading', { name: 'Describe your image' }).waitFor();
  await page.getByLabel('What should it show?').fill('Weekend sale flyer, "30% OFF"');
  await page.locator('input[type=file][accept^="image/png"]').setInputFiles({
    name: 'dress.jpg',
    mimeType: 'image/jpeg',
    buffer: photo,
  });
  await page.getByRole('combobox', { name: /How to use dress/ }).waitFor();
  await shot(page, 'content', 'studio-references', 'mobile', 'Upload your own photos and logo');
  await page.getByRole('button', { name: 'Create images' }).click();
  await page.locator('figure img').first().waitFor();
  await page
    .getByRole('button', { name: /^Share/ })
    .first()
    .click();
  // The network icons show straight away; tapping one makes the link on the spot.
  await page.getByRole('button', { name: 'Share on WhatsApp' }).waitFor();
  await shot(page, 'content', 'share-dialog', 'mobile', 'Share dialog');
  await page.getByRole('button', { name: 'Copy a share link' }).click();
  await page.getByText('Stop sharing').waitFor();
  await shot(page, 'content', 'share-dialog-link', 'mobile', 'Share dialog with link');
  const url = await page.locator('code').first().textContent();
  await page.goto(url.replace(/^https?:\/\/[^/]+/, BASE));
  await page.locator('img.share-img').waitFor();
  await page.waitForTimeout(300);
  await shot(page, 'content', 'share-page', 'mobile', 'Public share page');
  await ctx.close();
}
