/** D-178..D-181: quotes & invoices, website builder, LINE/Viber connect, WhatsApp calls card. */
import { db } from '../../src/db/knex.js';

export default async function phaseSellBuild({
  BASE,
  env,
  newContext,
  track,
  shot,
  settle,
  apiLogin,
}) {
  const ws = await db('workspaces').where({ slug: 'adaeze-couture' }).first('id', 'public_id');
  const W = (p) => `${BASE}/app/w/${ws.public_id}/${p}`;
  const ada = await apiLogin(
    await newContext('desktop'),
    'adaeze@adaezecouture.ng',
    env.SEED_DEMO_PASSWORD,
  );

  const ctx = await newContext('desktop', { storageState: ada });
  const page = await ctx.newPage();
  track(page, 'sell-build');

  // ---- Quote → detail → public page
  await page.goto(W('orders/documents'));
  await page.getByRole('button', { name: 'New quote' }).waitFor();
  await page.getByRole('button', { name: 'New quote' }).click();
  await page.waitForURL(/orders\/documents\/[0-9A-Z]{26}$/);
  await page.getByLabel('Name', { exact: true }).fill('Bola Adeyemi');
  await page.getByLabel(/^Email/).fill('bola@example.com');
  await page.getByLabel(/^Title/).fill('Wedding aso-ebi, 12 outfits');
  await page.getByLabel('Item', { exact: true }).fill('Aso-ebi outfit (custom fit)');
  await page.getByLabel('Qty').fill('12');
  await page.getByLabel('Price').fill('45000');
  await page.getByLabel('Tax %').fill('7.5');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.getByText('Saved', { exact: true }).first().waitFor();
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await page.getByText(/Sent by/).waitFor();
  await settle(page);
  await shot(
    page,
    'documents',
    'quote-detail',
    'desktop',
    'A quote with items, tax and signature, sent',
  );
  const doc = await db('sales_documents')
    .where({ workspace_id: ws.id })
    .orderBy('id', 'desc')
    .first('token');
  const pub = await ctx.newPage();
  track(pub, 'document public');
  await pub.goto(`${BASE}/d/${doc.token}`);
  await settle(pub);
  await shot(
    pub,
    'documents',
    'quote-public',
    'desktop',
    'What the customer sees: read, sign, accept',
  );
  await pub.close();
  await page.goto(W('orders/documents'));
  await page.getByRole('link', { name: /^Q-/ }).first().waitFor();
  await settle(page);
  await shot(page, 'documents', 'list', 'desktop', 'Quotes & invoices: what customers owe');

  // ---- Website builder
  await page.goto(W('sites'));
  await page
    .getByRole('button', { name: /New page|Write my first page/ })
    .first()
    .click();
  const dlg = page.getByRole('dialog', { name: 'New page' });
  await dlg.getByLabel('Page name').fill('Owambe collection');
  await dlg.getByLabel('What kind of page?').selectOption('sales');
  await dlg
    .getByLabel(/What should it say/)
    .fill('Ready-to-wear owambe outfits, delivery in Lagos within 48 hours');
  await shot(page, 'sites', 'new-page', 'desktop', 'Tell it what the page is for', {
    fullPage: false,
  });
  await dlg.getByRole('button', { name: /Write it for me/ }).click();
  await page.waitForURL(/\/sites\/[0-9A-Z]{26}$/);
  await page.getByTitle('Page preview').waitFor();
  await page.waitForTimeout(1500);
  await page.getByRole('button', { name: /^Header/ }).click();
  await settle(page);
  await shot(
    page,
    'sites',
    'editor',
    'desktop',
    'Editor: sections on the left, live preview on the right',
  );
  await page.getByRole('button', { name: 'Publish', exact: true }).click();
  await page.getByText('Your page is live').waitFor();
  const sp = await db('site_pages')
    .where({ workspace_id: ws.id })
    .orderBy('id', 'desc')
    .first('slug');
  for (const vp of ['desktop', 'mobile']) {
    const c = await newContext(vp);
    const p = await c.newPage();
    track(p, `site page ${vp}`);
    await p.goto(`${BASE}/p/${sp.slug}`);
    await settle(p);
    await shot(p, 'sites', 'public', vp, 'The published page');
    await c.close();
  }
  await page.goto(W('sites'));
  await settle(page);
  await shot(page, 'sites', 'list', 'desktop', 'Pages with views and leads');

  // ---- LINE connect dialog
  await page.goto(W('channels'));
  await page
    .getByText('LINE', { exact: true })
    .locator('xpath=ancestor::*[.//button][1]')
    .getByRole('button', { name: 'Connect' })
    .click();
  const line = page.getByRole('dialog');
  await line.waitFor();
  await line
    .getByText(/LINE Official Account/)
    .first()
    .click()
    .catch(() => {});
  await page.waitForTimeout(400);
  await shot(
    page,
    'channels',
    'connect-line',
    'desktop',
    'Connect LINE: paste the token and secret',
    { fullPage: false },
  );
  await ctx.close();
}
