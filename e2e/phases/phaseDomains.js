/** Domains & Hosting captures (D-116): the admin's ResellerClub setup guide, prices and orders; a business
 * searching, checking out, and managing its new domain + hosting; the marketing feature page. */
import { db } from '../../src/db/knex.js';
import { newPublicId } from '../../src/lib/ids.js';
import { markInvoicePaid } from '../../src/modules/billing/service.js';
import { provision } from '../../src/modules/domains/service.js';

const noTours = (ctx) =>
  ctx.addInitScript(() => {
    try {
      localStorage.setItem('tour.done.v1', '1');
    } catch {
      /* ignore */
    }
  });

export default async function phaseDomains({ BASE, env, newContext, track, shot, apiLogin }) {
  const DEMO = env.SEED_DEMO_PASSWORD;
  const gb = await db('workspaces').where({ slug: 'greenbasket-supermarket' }).first();
  const W = (p) => `${BASE}/app/w/${gb.public_id}/${p}`;
  const admin = await apiLogin(
    await newContext('desktop'),
    env.SEED_ADMIN_EMAIL,
    env.SEED_ADMIN_PASSWORD,
    'admin',
  );
  const musa = await apiLogin(await newContext('desktop'), 'musa@greenbasket.ng', DEMO);

  // ---- before launch: the business sees the waiting list ----
  {
    const ctx = await newContext('desktop', { storageState: musa });
    await noTours(ctx);
    const page = await ctx.newPage();
    track(page, 'domains waitlist');
    await page.goto(W('domains'));
    await page.getByText('Be first in line').waitFor();
    await shot(
      page,
      'domains',
      'waitlist',
      'desktop',
      'Before the admin opens sales: waiting list',
    );
    await ctx.close();
  }

  // ---- admin: setup guide, open sales, test, prices ----
  for (const vp of ['desktop', 'mobile']) {
    const ctx = await newContext(vp, { storageState: admin });
    const page = await ctx.newPage();
    track(page, `admin domains ${vp}`);
    await page.goto(`${BASE}/app/admin/domains`);
    await page.getByText('How to set up ResellerClub').waitFor();
    await shot(
      page,
      'admin',
      'domains-setup',
      vp,
      'Admin → Domains & Hosting: step-by-step ResellerClub setup with ticks, and the connection form',
    );
    if (vp === 'desktop') {
      await page.getByLabel('Registrar', { exact: true }).selectOption('resellerclub');
      await page.getByText('Use the test server', { exact: true }).waitFor();
      await shot(
        page,
        'admin',
        'domains-resellerclub',
        vp,
        'Choosing ResellerClub: Reseller ID, API key, test server, nameservers',
      );
      await page.getByLabel('Registrar', { exact: true }).selectOption('demo');
      await page.getByRole('switch', { name: 'Open sales' }).click();
      await page.getByRole('button', { name: 'Save', exact: true }).click();
      await page.getByText('Settings saved').first().waitFor();
      await page.getByLabel('Domain to check').fill('greenbasket.com');
      await page.getByRole('button', { name: 'Test', exact: true }).click();
      await page.getByText(/Connected \(demo\)/).waitFor();
      await shot(
        page,
        'admin',
        'domains-test',
        vp,
        'Sales open; the test shows the registrar balance and a name check',
      );
      await page.getByRole('tab', { name: 'Prices' }).click();
      await page.getByText('Domain prices (per year)').waitFor();
      await shot(
        page,
        'admin',
        'domains-prices',
        vp,
        'Selling prices per ending and hosting plans (with ResellerClub plan IDs)',
      );
    }
    await ctx.close();
  }

  // ---- the business buys a domain + hosting ----
  for (const vp of ['desktop', 'mobile']) {
    const ctx = await newContext(vp, { storageState: musa });
    await noTours(ctx);
    const page = await ctx.newPage();
    track(page, `domains buy ${vp}`);
    await page.goto(W('domains'));
    await page.getByText('Find your web address').waitFor();
    await page.getByLabel('Domain name').fill(vp === 'desktop' ? 'greenbasket' : 'greenbasketng');
    await page.getByRole('button', { name: 'Search' }).click();
    await page.getByRole('button', { name: 'Buy', exact: true }).first().waitFor();
    await shot(
      page,
      'domains',
      'search',
      vp,
      'Search: every ending we sell, with the price per year',
    );
    if (vp === 'desktop') {
      await page.getByRole('button', { name: 'Buy', exact: true }).first().click();
      const dlg = page.getByRole('dialog');
      await dlg.getByText('Owner details').waitFor();
      await dlg.getByRole('radio').nth(1).check();
      await dlg.getByLabel('Full name').fill('Musa Bello');
      await dlg.getByLabel('Business name').fill('GreenBasket Supermarket');
      await dlg.getByLabel('Email', { exact: true }).fill('musa@greenbasket.ng');
      await dlg.getByLabel('Phone', { exact: true }).fill('8035550123');
      await dlg.getByLabel('Street address').fill('12 Allen Avenue');
      await dlg.getByLabel('City').fill('Ikeja');
      await dlg.getByLabel('State').fill('Lagos');
      await dlg.getByLabel('Postcode').fill('100001');
      await shot(
        page,
        'domains',
        'checkout',
        vp,
        'Checkout: years, optional hosting, owner details, card or transfer',
        { fullPage: false },
      );
      await Promise.all([
        page.waitForURL((u) => !u.pathname.endsWith('/domains')),
        dlg.getByRole('button', { name: 'Continue to payment' }).click(),
      ]);
      // Pay the invoice the way the gateway webhook would, then let it provision.
      const rows = await db('domain_services').where({
        workspace_id: gb.id,
        status: 'pending_payment',
      });
      const inv = await db('invoices').where({ id: rows[0].invoice_id }).first();
      await markInvoicePaid(inv);
      for (const r of rows.sort((a, b) => (a.kind < b.kind ? -1 : 1))) await provision(r.id);
      await page.goto(W('domains?payment=paid'));
      await page.getByText('My domains & hosting').waitFor();
      await page.getByText('Active').first().waitFor();
      await page.waitForTimeout(400);
      await shot(
        page,
        'domains',
        'mine',
        vp,
        'After payment: the domain and hosting are active, with email, DNS and renewal controls',
      );
      await page.getByRole('button', { name: 'Add DNS record' }).click();
      await page.getByRole('dialog').getByText('Add a DNS record').waitFor();
      await shot(page, 'domains', 'dns-record', vp, 'Adding a DNS record', { fullPage: false });
    } else {
      await page.goto(W('domains'));
      await page.getByText('My domains & hosting').waitFor();
      await shot(page, 'domains', 'mine', vp, 'My domains on a phone');
    }
    await ctx.close();
  }

  // ---- an order waiting for the admin's balance ----
  await db('domain_services').insert({
    public_id: newPublicId(),
    workspace_id: gb.id,
    kind: 'domain',
    domain: 'greenbasketfresh.com',
    tld: 'com',
    term: 1,
    status: 'waiting_funds',
    provider: 'demo',
    price: 2500000,
    renew_price: 2500000,
    currency: 'NGN',
    last_error: 'Insufficient funds in your reseller account',
    next_attempt_at: new Date(Date.now() + 15 * 60_000),
  });
  {
    const ctx = await newContext('desktop', { storageState: admin });
    const page = await ctx.newPage();
    track(page, 'admin domain orders');
    await page.goto(`${BASE}/app/admin/domains`);
    await page.getByRole('tab', { name: /Orders/ }).click();
    await page.getByText(/waiting for your ResellerClub balance/).waitFor();
    await shot(
      page,
      'admin',
      'domains-orders',
      'desktop',
      'Orders: a paid order waits for a top-up; retry after topping up',
    );
    await ctx.close();
  }

  // ---- marketing feature page ----
  {
    const ctx = await newContext('desktop');
    const page = await ctx.newPage();
    track(page, 'marketing domains');
    await page.goto(`${BASE}/features/domains-hosting`);
    await page.getByRole('heading', { level: 1 }).waitFor();
    await shot(
      page,
      'marketing',
      'domains-hosting',
      'desktop',
      'Website: the Domains & hosting feature page (shown once sales open)',
    );
    await ctx.close();
  }
}
