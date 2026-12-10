/** Bank transfer captures (D-114): business settings, customer transfer page (manual + claim),
 * the business's confirm queue and order card, paying a platform invoice by transfer, and the admin
 * queue + "Record payment". */
import sharp from 'sharp';
import { db } from '../../src/db/knex.js';
import { createInvoice } from '../../src/modules/billing/service.js';

async function receiptPng(amount, account, code) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="360" height="520">
  <rect width="100%" height="100%" fill="#ffffff"/>
  <rect width="100%" height="70" fill="#0f766e"/>
  <text x="20" y="44" font-family="sans-serif" font-size="22" fill="#fff">Transfer successful</text>
  <g font-family="sans-serif" font-size="15" fill="#111">
    <text x="20" y="120">Amount</text><text x="340" y="120" text-anchor="end" font-weight="bold">${amount}</text>
    <text x="20" y="170">To</text><text x="340" y="170" text-anchor="end">GreenBasket Supermarket</text>
    <text x="20" y="200">Account</text><text x="340" y="200" text-anchor="end">${account}</text>
    <text x="20" y="250">From</text><text x="340" y="250" text-anchor="end">KEMI BELLO</text>
    <text x="20" y="300">Narration</text><text x="340" y="300" text-anchor="end">${code}</text>
    <text x="20" y="350">Date</text><text x="340" y="350" text-anchor="end">${new Date().toISOString().slice(0, 10)}</text>
    <text x="20" y="400">Status</text><text x="340" y="400" text-anchor="end" fill="#059669">Successful</text>
  </g></svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

export default async function phaseTransfers({ BASE, env, newContext, track, shot, apiLogin }) {
  const DEMO = env.SEED_DEMO_PASSWORD;
  const gb = await db('workspaces').where({ slug: 'greenbasket-supermarket' }).first();
  const W = (p) => `${BASE}/app/w/${gb.public_id}/${p}`;
  const musa = await apiLogin(await newContext('desktop'), 'musa@greenbasket.ng', DEMO);
  const init = (ctx) =>
    ctx.addInitScript(() => {
      try {
        localStorage.setItem('tour.done.v1', '1');
      } catch {
        /* ignore */
      }
    });

  // ---- the owner turns bank transfer on ----
  {
    const ctx = await newContext('desktop', { storageState: musa });
    await init(ctx);
    const page = await ctx.newPage();
    track(page, 'transfers settings');
    await page.goto(W('settings/payments'));
    const card = page.locator('div.rounded-xl', { hasText: 'Read receipts with AI' }).first();
    await card.getByRole('button', { name: 'Add a bank account' }).click();
    await card.getByLabel('Bank', { exact: true }).fill('GTBank');
    await card.getByLabel('Account number', { exact: true }).fill('0123456789');
    await card.getByLabel('Account name', { exact: true }).fill('GreenBasket Supermarket Ltd');
    await card
      .getByLabel('Instructions for customers')
      .fill('We confirm transfers within 30 minutes, 8am–8pm every day.');
    await card.getByRole('button', { name: 'Save bank transfer settings' }).click();
    await page.getByText('Bank transfer settings saved').waitFor();
    await card.getByRole('switch', { name: 'Accept bank transfers' }).click();
    await page.getByText('Bank transfer settings saved').first().waitFor();
    await card.scrollIntoViewIfNeeded();
    await shot(page, 'business', 'settings', 'desktop', 'Settings → Payments: bank transfer card');
    await ctx.close();
  }

  // ---- a customer checks out and pays by transfer ----
  const product = await db('products')
    .where({ workspace_id: gb.id, status: 'active' })
    .where('price', '>', 0)
    .first();
  const S = (p) => `${BASE}/s/${gb.slug}${p}`;
  const transferUrls = [];
  for (const name of ['Kemi Bello', 'Tunde Ade']) {
    const ctx = await newContext('desktop');
    const r = ctx.request;
    const cart = (await (await r.post(S('/api/cart'))).json()).token;
    await r.post(S(`/api/cart/${cart}/items`), { data: { productId: product.public_id, qty: 2 } });
    if (name === 'Kemi Bello') {
      const page = await ctx.newPage();
      track(page, 'checkout');
      await page.goto(S(`/checkout/${cart}`));
      await page.getByText('Bank transfer', { exact: true }).waitFor();
      await page.getByText('Bank transfer', { exact: true }).click();
      await shot(page, 'customer', 'checkout-choice', 'desktop', 'Checkout: card or bank transfer');
    }
    const out = await (
      await r.post(S(`/api/cart/${cart}/checkout`), {
        data: { name, phone: '08035550123', fulfilment: 'pickup', payWith: 'transfer' },
      })
    ).json();
    transferUrls.push(out.redirect);
    await ctx.close();
  }

  for (const vp of ['desktop', 'mobile']) {
    const ctx = await newContext(vp);
    const page = await ctx.newPage();
    track(page, `transfer page ${vp}`);
    await page.goto(transferUrls[vp === 'desktop' ? 1 : 0]);
    await page.getByRole('heading', { name: /^Pay / }).waitFor();
    await shot(page, 'customer', 'transfer-page', vp, 'Transfer page: account, amount, code, form');
    if (vp === 'mobile') {
      const row = await db('bank_transfers')
        .where({ token: transferUrls[0].split('/').pop() })
        .first();
      await page.getByLabel('Name on the account you paid from').fill('Kemi Bello');
      await page.getByLabel('Your bank (optional)').fill('Opay');
      await page.getByLabel(/Receipt or screenshot/).setInputFiles({
        name: 'receipt.png',
        mimeType: 'image/png',
        buffer: await receiptPng(
          `₦${(Number(row.amount) / 100).toLocaleString()}`,
          '0123456789',
          row.code,
        ),
      });
      await page.getByRole('button', { name: 'I’ve sent the money' }).click();
      await page.getByText('We’re checking for your transfer').waitFor();
      await shot(
        page,
        'customer',
        'transfer-claimed',
        vp,
        'Transfer page after “I’ve sent the money”',
      );
    }
    await ctx.close();
  }

  // ---- the team confirms (mobile first: the desktop pass confirms the transfer) ----
  for (const vp of ['mobile', 'desktop']) {
    const ctx = await newContext(vp, { storageState: musa });
    await init(ctx);
    const page = await ctx.newPage();
    track(page, `transfers queue ${vp}`);
    await page.goto(W('orders/transfers'));
    await page.getByText('Kemi Bello').first().waitFor();
    await page.getByText('Automatic checks').first().waitFor();
    await shot(page, 'business', 'queue', vp, 'Orders → Bank transfers: receipt, checks, confirm');
    if (vp === 'desktop') {
      await page.getByRole('button', { name: 'Not received' }).first().click();
      await page
        .getByLabel('What should we tell them?')
        .fill('We can’t see this transfer in our account yet.');
      await shot(page, 'business', 'reject', vp, 'Not received: the customer is told why', {
        fullPage: false,
      });
      await page.keyboard.press('Escape');
      await page
        .getByRole('link', { name: /Open Order #/ })
        .first()
        .click();
      await page.getByRole('heading', { name: 'Bank transfer' }).waitFor();
      await shot(page, 'business', 'order', vp, 'Order page: the bank transfer card');
      await page.getByRole('button', { name: 'Money received: confirm' }).click();
      await page.getByText('Payment confirmed').first().waitFor();
      await shot(
        page,
        'business',
        'order-confirmed',
        vp,
        'Order paid after confirming the transfer',
      );
    }
    await ctx.close();
  }

  // ---- platform invoices: admin adds an account, the business pays by transfer ----
  const admin = await apiLogin(
    await newContext('desktop'),
    env.SEED_ADMIN_EMAIL,
    env.SEED_ADMIN_PASSWORD,
    'admin',
  );
  {
    const ctx = await newContext('desktop', { storageState: admin });
    const page = await ctx.newPage();
    track(page, 'admin transfers');
    await page.goto(`${BASE}/app/admin/billing?tab=transfers`);
    const card = page.locator('div.rounded-xl', { hasText: 'Your bank accounts' }).first();
    await card.getByRole('button', { name: 'Add a bank account' }).click();
    await card.getByLabel('Bank', { exact: true }).fill('Zenith Bank');
    await card.getByLabel('Account number', { exact: true }).fill('1010101010');
    await card.getByLabel('Account name', { exact: true }).fill('Platform Technologies Ltd');
    await card.getByLabel('Instructions').fill('Use your invoice number as the narration.');
    await card.getByRole('switch').click();
    await card.getByRole('button', { name: 'Save' }).click();
    await page.getByText('Bank transfer settings saved').waitFor();
    await ctx.close();
  }
  const ws = await db('workspaces').where({ id: gb.id }).first();
  const plan = await db('plans').where({ code: 'growth' }).first();
  const inv1 = await createInvoice(ws, {
    kind: 'addon',
    currency: 'NGN',
    lines: [{ description: '1,000 AI messages', quantity: 1, unitAmount: 500000, amount: 500000 }],
    meta: { action: 'none' },
  });
  await createInvoice(ws, {
    kind: 'subscription',
    currency: 'NGN',
    lines: [
      { description: 'Growth plan (monthly)', quantity: 1, unitAmount: 1500000, amount: 1500000 },
    ],
    meta: { action: 'none', planId: plan.id },
  });
  {
    const ctx = await newContext('desktop', { storageState: musa });
    await init(ctx);
    const page = await ctx.newPage();
    track(page, 'billing transfer');
    await page.goto(W('billing'));
    await page.getByRole('button', { name: `Pay ${inv1.number} by bank transfer` }).waitFor();
    await page.getByRole('heading', { name: 'Invoices' }).scrollIntoViewIfNeeded();
    await shot(
      page,
      'billing',
      'invoices',
      'desktop',
      'Billing: pay an invoice by card or transfer',
    );
    await page.getByRole('button', { name: `Pay ${inv1.number} by bank transfer` }).click();
    await page.waitForURL(/\/t\//);
    await page.getByRole('heading', { name: /^Pay / }).waitFor();
    await shot(
      page,
      'billing',
      'transfer-page',
      'desktop',
      'Paying a platform invoice by transfer',
    );
    await page.getByLabel('Name on the account you paid from').fill('GreenBasket Supermarket Ltd');
    await page.getByRole('button', { name: 'I’ve sent the money' }).click();
    await page.getByText('We’re checking for your transfer').waitFor();
    await ctx.close();
  }
  {
    const ctx = await newContext('desktop', { storageState: admin });
    const page = await ctx.newPage();
    track(page, 'admin queue');
    await page.goto(`${BASE}/app/admin/billing?tab=transfers`);
    await page.getByText('GreenBasket Supermarket Ltd').first().waitFor();
    await shot(page, 'admin', 'transfers', 'desktop', 'Admin → Billing → Bank transfers');
    await page.getByRole('button', { name: 'Money received: confirm' }).first().click();
    await page.getByText(/confirmed: invoice paid/).waitFor();
    await page.getByRole('tab', { name: 'Invoices' }).click();
    await page.getByRole('button', { name: 'Record payment' }).first().click();
    const dlg = page.getByRole('dialog');
    await dlg.getByLabel('How they paid').selectOption('cash');
    await dlg.getByLabel('Reference (optional)').fill('RCPT-0042');
    await shot(
      page,
      'admin',
      'record-payment',
      'desktop',
      'Admin: record a cash/cheque/POS payment',
      {
        fullPage: false,
      },
    );
    await dlg.getByRole('button', { name: 'Mark paid' }).click();
    await page.getByText(/marked paid/).waitFor();
    await shot(page, 'admin', 'invoices', 'desktop', 'Admin invoices: how each was paid');
    await ctx.close();
  }
}
