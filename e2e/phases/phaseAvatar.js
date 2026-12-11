/** Profile picture upload on Settings → Profile. */
import sharp from 'sharp';
import { db } from '../../src/db/knex.js';

export default async function phaseAvatar({ BASE, env, newContext, track, shot, apiLogin }) {
  const ws = await db('workspaces').where({ slug: 'adaeze-couture' }).first('public_id');
  const ada = await apiLogin(
    await newContext('mobile'),
    'adaeze@adaezecouture.ng',
    env.SEED_DEMO_PASSWORD,
  );
  const photo = await sharp({
    create: { width: 800, height: 1000, channels: 3, background: '#7c3aed' },
  })
    .composite([
      {
        input: Buffer.from(
          '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="1000"><circle cx="400" cy="380" r="170" fill="#fcd34d"/><ellipse cx="400" cy="900" rx="320" ry="300" fill="#fcd34d"/></svg>',
        ),
      },
    ])
    .jpeg()
    .toBuffer();
  const ctx = await newContext('mobile', { storageState: ada });
  const page = await ctx.newPage();
  track(page, 'avatar mobile');
  await page.goto(`${BASE}/app/w/${ws.public_id}/settings/profile`);
  await page.getByRole('button', { name: 'Upload photo' }).waitFor();
  await page.getByLabel('Profile picture file').setInputFiles({
    name: 'me.jpg',
    mimeType: 'image/jpeg',
    buffer: photo,
  });
  await page.getByRole('button', { name: 'Change photo' }).waitFor();
  await page.waitForTimeout(400);
  await shot(page, 'settings', 'profile-photo', 'mobile', 'Profile picture');
  await ctx.close();
}
