/**
 * Captures for D-175 (payment received pop-up + its switch) and D-176 (individuals vs businesses in the
 * Growth Agent). Run after `--phase Growth` so Iya Bisi's agent has prospects:
 * npm run screenshots -- --phase Alerts
 */
import crypto from 'node:crypto';
import { db } from '../../src/db/knex.js';
import { newPublicId } from '../../src/lib/ids.js';

async function until(fn, msg, ms = 30_000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`Timed out: ${msg}`);
    await new Promise((r) => setTimeout(r, 500));
  }
}

const prospectsCard = (page) =>
  page
    .getByRole('group', { name: 'Individuals or businesses' })
    .locator('xpath=ancestor::div[contains(@class,"border")][1]');

export default async function phaseAlerts({ BASE, env, newContext, track, shot, apiLogin }) {
  // ------------------------------------------------------------ 1. a sale lands while nobody looks
  const shop = await db('workspaces').where({ slug: 'adaeze-couture' }).first();
  const product = await db('products')
    .where({ workspace_id: shop.id, status: 'active' })
    .whereNull('deleted_at')
    .where((q) => q.where('track_stock', false).orWhere('stock', '>', 2))
    .orderBy('id')
    .first();
  const req = await (await newContext('desktop')).request;
  const S = (p) => `${BASE}/s/adaeze-couture${p}`;
  const cart = (await (await req.post(S('/api/cart'))).json()).token;
  await req.post(S(`/api/cart/${cart}/items`), { data: { productId: product.public_id, qty: 1 } });
  const out = await req.post(S(`/api/cart/${cart}/checkout`), {
    data: { name: 'Chioma Nwosu', phone: '08035550166', fulfilment: 'pickup' },
  });
  const ref = (await out.json()).redirect.split('/').pop();
  await req.post(`${BASE}/pay/demo/${ref}`, { form: { action: 'pay' } });
  await until(async () => {
    const p = await db('payments')
      .where({ workspace_id: shop.id, status: 'succeeded' })
      .orderBy('id', 'desc')
      .first();
    const al = typeof p?.alerts === 'string' ? JSON.parse(p.alerts) : p?.alerts;
    return al?.succeeded;
  }, 'payment alert recorded');

  const ada = await apiLogin(
    await newContext('desktop'),
    'adaeze@adaezecouture.ng',
    env.SEED_DEMO_PASSWORD,
  );
  for (const vp of ['mobile', 'desktop']) {
    const c = await newContext(vp, { storageState: ada });
    const page = await c.newPage();
    track(page, `popup ${vp}`);
    await page.goto(`${BASE}/app/w/${shop.public_id}`);
    const alarm = page.getByRole('dialog', { name: 'Payment received' });
    await alarm.waitFor();
    await alarm.getByText('Chioma Nwosu').first().waitFor();
    await shot(
      page,
      'alerts',
      '01-payment-popup',
      vp,
      'A payment came in while the dashboard was closed: Dismiss or “I’ll attend to this customer”',
      { fullPage: false },
    );
    if (vp === 'desktop') {
      // Dismiss hides it for this person only; the switch lives in Settings → Payments.
      while (await alarm.isVisible()) {
        await alarm.getByRole('button', { name: 'Dismiss' }).click();
        await page.waitForTimeout(400);
      }
      await page.goto(`${BASE}/app/w/${shop.public_id}/settings/payments`);
      const sw = page.getByRole('switch', { name: '“Payment received” pop-up' });
      await sw.waitFor();
      await page.addStyleTag({ content: 'header{position:static!important}' });
      await shot(
        page,
        'alerts',
        '02-popup-switch',
        vp,
        'Settings → Payments → Payment alerts: turn the pop-up on or off',
        { element: sw.locator('xpath=ancestor::div[contains(@class,"rounded-xl")][1]') },
      );
    }
    await c.close();
  }

  // ------------------------------------------------------------ 2. individuals and businesses
  const ws = await db('workspaces').where({ slug: 'iya-bisis-kitchen' }).first();
  const agent = await db('growth_agents').where({ workspace_id: ws.id }).first();
  if (!agent) throw new Error('Run --phase Growth first');
  const people = [
    [
      'Funmi Adebayo',
      'social',
      'Looking for a caterer for my daughter’s birthday in Lekki, 60 guests',
    ],
    [
      'Tunde Bakare',
      'social',
      'Anyone know a good small chops vendor around Ajah? Need it Saturday',
    ],
    ['Chidi Eze', 'manual', null],
  ];
  for (const [name, source, text] of people) {
    const email = `${name.toLowerCase().replace(/\s+/g, '.')}@example.com`;
    if (await db('growth_prospects').where({ agent_id: agent.id, email }).first()) continue;
    await db('growth_prospects').insert({
      public_id: newPublicId(),
      workspace_id: ws.id,
      agent_id: agent.id,
      name,
      email,
      city: 'Lagos',
      country: 'NG',
      socials: '{}',
      signals: JSON.stringify(text ? { post: { text } } : {}),
      source,
      party: 'individual',
      status: 'qualified',
      fit_score: source === 'social' ? 86 : 60,
      token: crypto.randomBytes(18).toString('base64url'),
    });
  }
  const bisi = await apiLogin(
    await newContext('desktop'),
    'bisi@iyabisiskitchen.ng',
    env.SEED_DEMO_PASSWORD,
  );
  for (const vp of ['desktop', 'mobile']) {
    const c = await newContext(vp, { storageState: bisi });
    const page = await c.newPage();
    track(page, `growth ${vp}`);
    await page.goto(`${BASE}/app/w/${ws.public_id}/growth?tab=prospects`);
    await page.getByRole('button', { name: /^Individuals/ }).waitFor();
    await page.getByText('Funmi Adebayo').first().waitFor();
    await page.addStyleTag({ content: 'header{position:static!important}' });
    await shot(
      page,
      'alerts',
      '03-prospects-everyone',
      vp,
      'Growth Agent → Prospects: everyone, each marked Individual or Business',
      { element: prospectsCard(page) },
    );
    await page.getByRole('button', { name: /^Individuals/ }).click();
    await page.waitForLoadState('networkidle');
    await shot(
      page,
      'alerts',
      '04-prospects-individuals',
      vp,
      'Only individuals: people who asked publicly, sole traders, people you added',
      { element: prospectsCard(page) },
    );
    if (vp === 'desktop') {
      await page.getByRole('button', { name: /^Businesses/ }).click();
      await page.waitForLoadState('networkidle');
      await shot(page, 'alerts', '05-prospects-businesses', vp, 'Only businesses', {
        element: prospectsCard(page),
      });
      await page.goto(`${BASE}/app/w/${ws.public_id}/growth?tab=setup`);
      const who = page.getByLabel('Who to find');
      await who.waitFor();
      await page.addStyleTag({ content: 'header{position:static!important}' });
      await who.scrollIntoViewIfNeeded();
      await shot(
        page,
        'alerts',
        '06-who-to-find',
        vp,
        'Setup → “Who to find”: people and businesses, only people, or only businesses',
        { element: who.locator('xpath=..') },
      );
    }
    await c.close();
  }
}
