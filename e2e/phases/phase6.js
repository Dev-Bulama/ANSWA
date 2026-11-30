/** Phase 6 captures: orders, products, discounts, delivery, payments, bookings, chat selling, hosted shop/checkout/order/booking pages. */
import { db } from '../../src/db/knex.js';

export default async function phase6({ BASE, env, newContext, track, shot, apiLogin }) {
  const DEMO = env.SEED_DEMO_PASSWORD;
  const ws = (slug) => db('workspaces').where({ slug }).first('id', 'public_id');
  const bisiWs = await ws('iya-bisis-kitchen');
  const adaWs = await ws('adaeze-couture');
  const dentalWs = await ws('harbor-family-dental');
  const bisi = await apiLogin(await newContext('desktop'), 'bisi@iyabisiskitchen.ng', DEMO);
  const adaeze = await apiLogin(await newContext('desktop'), 'adaeze@adaezecouture.ng', DEMO);
  const sarah = await apiLogin(await newContext('desktop'), 'sarah@harborfamilydental.com', DEMO);
  const W = `${BASE}/app/w/${bisiWs.public_id}`;
  const A = `${BASE}/app/w/${adaWs.public_id}`;
  const H = `${BASE}/app/w/${dentalWs.public_id}`;
  const order = await db('orders')
    .where({ workspace_id: bisiWs.id, status: 'out_for_delivery' })
    .first('public_id', 'token');
  const anyOrder =
    order ??
    (await db('orders')
      .where({ workspace_id: bisiWs.id })
      .whereNot('status', 'pending_payment')
      .orderBy('id', 'desc')
      .first('public_id', 'token'));
  const dress = await db('products')
    .where({ workspace_id: adaWs.id, name: 'Ankara Wrap Dress' })
    .first('public_id');
  const booking = await db('bookings')
    .where({ workspace_id: dentalWs.id, status: 'confirmed' })
    .where('starts_at', '>', new Date(Date.now() + 2 * 86400_000))
    .orderBy('starts_at')
    .first('public_id', 'token');
  const bot = await db('bots').where({ workspace_id: bisiWs.id }).orderBy('id').first('public_id');

  // ---------------- dashboard ----------------
  for (const vp of ['desktop', 'mobile']) {
    for (const dark of vp === 'desktop' ? [false, true] : [false]) {
      const sfx = dark ? `${vp}-dark` : vp;
      const d = dark ? ' · dark mode' : '';
      const ctx = await newContext(vp, { dark, storageState: bisi });
      const page = await ctx.newPage();
      track(page, `orders ${sfx}`);
      await page.goto(`${W}/orders`);
      await page.getByRole('link', { name: /^#\d+/ }).first().waitFor();
      await shot(
        page,
        'orders',
        'list',
        sfx,
        `Orders: 30-day revenue, open orders, status tabs, search${d}`,
      );
      await page.goto(`${W}/orders/${anyOrder.public_id}`);
      await page.getByRole('heading', { name: 'Timeline' }).waitFor();
      await shot(
        page,
        'orders',
        'detail',
        sfx,
        `Order: items and totals, next-step buttons, timeline, customer, delivery, payments${d}`,
      );
      await page.goto(`${W}/orders/products`);
      await page.getByRole('list', { name: 'Products' }).waitFor();
      await shot(
        page,
        'products',
        'list',
        sfx,
        `Products with stock levels, options and sold-out badges${d}`,
      );
      await ctx.close();
    }
  }
  {
    const ctx = await newContext('desktop', { storageState: adaeze });
    const page = await ctx.newPage();
    track(page, 'product editor');
    await page.goto(`${A}/orders/products/${dress.public_id}`);
    await page.getByRole('heading', { name: 'Options' }).waitFor();
    await shot(
      page,
      'products',
      'editor',
      'desktop',
      'Product editor: photos, price, size options with per-option stock, details, category',
    );
    await page.goto(`${A}/orders/products`);
    await page.getByRole('button', { name: 'Import' }).first().click();
    await page.getByRole('dialog', { name: 'Import products' }).waitFor();
    await shot(
      page,
      'products',
      'import',
      'desktop',
      'Import from a website (Shopify, WooCommerce, schema.org) or a CSV, with a preview',
      { fullPage: false },
    );
    await page.keyboard.press('Escape');
    await page.goto(`${A}/orders/coupons`);
    await page.getByRole('heading', { name: 'Orders & Products' }).waitFor();
    await page.waitForTimeout(400);
    await shot(
      page,
      'products',
      'discounts',
      'desktop',
      'Discount codes with usage and on/off switches',
    );
    await ctx.close();
  }
  for (const vp of ['desktop', 'mobile']) {
    const ctx = await newContext(vp, { storageState: bisi });
    const page = await ctx.newPage();
    track(page, `commerce settings ${vp}`);
    await page.goto(`${W}/orders/settings`);
    await page.getByRole('heading', { name: 'Delivery areas & fees' }).waitFor();
    await page.waitForTimeout(400);
    await shot(
      page,
      'orders',
      'delivery-settings',
      vp,
      'Delivery areas and fees, pickup, pay on delivery, follow-ups, shop link',
    );
    await page.goto(`${W}/settings/payments`);
    await page.getByRole('heading', { name: 'Paystack' }).waitFor();
    await shot(
      page,
      'orders',
      'payments',
      vp,
      'Payments: connect Paystack, Flutterwave or Stripe with your own key (demo payments until then)',
    );
    await ctx.close();
  }
  {
    const ctx = await newContext('desktop', { storageState: bisi });
    const page = await ctx.newPage();
    track(page, 'new order');
    await page.goto(`${W}/orders`);
    await page.getByRole('button', { name: 'New order' }).click();
    const dlg = page.getByRole('dialog', { name: 'New order' });
    await dlg.getByRole('button', { name: 'Add' }).first().click();
    await dlg.getByLabel('Customer name').fill('Folake Bello');
    await shot(
      page,
      'orders',
      'new-order',
      'desktop',
      'Take a phone or walk-in order: pick products, customer, pickup/delivery, send a payment link',
      { fullPage: false },
    );
    await ctx.close();
  }
  for (const vp of ['desktop', 'mobile']) {
    for (const dark of vp === 'desktop' ? [false, true] : [false]) {
      const sfx = dark ? `${vp}-dark` : vp;
      const d = dark ? ' · dark mode' : '';
      const ctx = await newContext(vp, { dark, storageState: sarah });
      const page = await ctx.newPage();
      track(page, `bookings ${sfx}`);
      await page.goto(`${H}/bookings`);
      await page.getByRole('list', { name: 'Week' }).waitFor();
      await page.waitForTimeout(400);
      await shot(
        page,
        'bookings',
        'calendar',
        sfx,
        `Bookings week view, colour-coded by team member${d}`,
      );
      if (!dark) {
        await page.goto(`${H}/bookings/${booking.public_id}`);
        await page.getByRole('heading', { name: 'Details' }).waitFor();
        await shot(
          page,
          'bookings',
          'detail',
          sfx,
          'Booking: move, cancel (with a note to the customer), deposit, customer and conversation',
        );
        await page.goto(`${H}/bookings/team`);
        await page.getByRole('heading', { name: 'Days off & holidays' }).waitFor();
        await shot(
          page,
          'bookings',
          'team',
          sfx,
          'Team & hours: calendar connections, own working hours, days off and holidays',
        );
      }
      await ctx.close();
    }
  }
  {
    const ctx = await newContext('desktop', { storageState: sarah });
    const page = await ctx.newPage();
    track(page, 'booking setup');
    await page.goto(`${H}/bookings/services`);
    await page.getByRole('button', { name: 'Edit' }).first().waitFor();
    await shot(
      page,
      'bookings',
      'services',
      'desktop',
      'Services with duration, buffer, price, deposit and who does them',
    );
    await page.getByRole('button', { name: 'Edit' }).nth(2).click();
    await page.getByRole('dialog').waitFor();
    await shot(
      page,
      'bookings',
      'service-editor',
      'desktop',
      'Service editor: deposit to confirm, buffer, team members',
      { fullPage: false },
    );
    await page.keyboard.press('Escape');
    await page.goto(`${H}/bookings/settings`);
    await page.getByRole('heading', { name: 'Business hours' }).waitFor();
    await shot(
      page,
      'bookings',
      'settings',
      'desktop',
      'Business hours, booking rules, reminders and the booking page',
    );
    await page.goto(`${H}/bookings`);
    await page.getByRole('button', { name: 'New booking' }).click();
    await page
      .getByRole('dialog', { name: 'New booking' })
      .locator('button[aria-pressed]')
      .nth(10)
      .waitFor();
    await shot(
      page,
      'bookings',
      'new-booking',
      'desktop',
      'Book for a customer: service, team member, live availability',
      { fullPage: false },
    );
    await ctx.close();
  }

  // ---------------- customer pages ----------------
  for (const vp of ['desktop', 'mobile']) {
    const ctx = await newContext(vp);
    const page = await ctx.newPage();
    track(page, `shop ${vp}`);
    await page.goto(`${BASE}/s/iya-bisis-kitchen`);
    await page
      .locator('article', { hasText: 'Smoky Party Jollof Rice' })
      .getByRole('button', { name: 'Add' })
      .click();
    await page.getByText('1 item').waitFor();
    await shot(
      page,
      'shop',
      'storefront',
      vp,
      'Hosted shop: categories, prices, options, sold-out items and the cart bar',
    );
    await page.getByRole('link', { name: 'Checkout' }).click();
    await page.getByRole('heading', { name: 'Checkout' }).waitFor();
    await page.getByLabel('Delivery area').selectOption({ index: 1 });
    await page.waitForTimeout(600);
    await shot(
      page,
      'shop',
      'checkout',
      vp,
      'Checkout: quantities, discount code, delivery area fee or pickup, details',
    );
    await page.goto(`${BASE}/o/${anyOrder.token}`);
    await page.getByRole('heading', { name: /Order #/ }).waitFor();
    await shot(
      page,
      'shop',
      'order-status',
      vp,
      'Order status page with progress, receipt download and a link back to chat',
    );
    await page.goto(`${BASE}/book/harbor-family-dental`);
    await page.getByRole('button', { name: /Cleaning & check-up/ }).click();
    await page.locator('#days button:not([disabled])').nth(2).click();
    await page.locator('#slots button').nth(1).click();
    await page.getByLabel('Full name').waitFor();
    await shot(
      page,
      'shop',
      'booking-page',
      vp,
      'Hosted booking page: service, day, time and details',
    );
    await page.goto(`${BASE}/b/${booking.token}`);
    await page.getByText('Confirmed', { exact: true }).waitFor();
    await shot(
      page,
      'shop',
      'manage-booking',
      vp,
      'Manage booking: add to calendar, pick a new time, cancel',
    );
    await ctx.close();
  }
  {
    const ctx = await newContext('desktop');
    const page = await ctx.newPage();
    track(page, 'demo pay');
    const cart = await (await ctx.request.post(`${BASE}/s/adaeze-couture/api/cart`)).json();
    const gele = await db('products')
      .where({ workspace_id: adaWs.id, name: 'Gele (auto-gele)' })
      .first('public_id');
    await ctx.request.post(`${BASE}/s/adaeze-couture/api/cart/${cart.token}/items`, {
      data: { productId: gele.public_id, qty: 1 },
    });
    const out = await (
      await ctx.request.post(`${BASE}/s/adaeze-couture/api/cart/${cart.token}/checkout`, {
        data: { name: 'Screenshot Buyer', phone: '08030001234', fulfilment: 'pickup' },
      })
    ).json();
    await page.goto(out.redirect);
    await page.getByText('Demo payment: no real money').waitFor();
    await shot(
      page,
      'shop',
      'demo-payment',
      'desktop',
      'Demo gateway used until the business connects Paystack, Flutterwave or Stripe',
      { fullPage: false },
    );
    await ctx.close();
  }

  // ---------------- chat selling ----------------
  for (const vp of ['desktop', 'mobile']) {
    const ctx = await newContext(vp);
    const page = await ctx.newPage();
    track(page, `chat selling ${vp}`);
    await page.goto(
      `${BASE}/c/${(await db('bots').where({ public_id: bot.public_id }).first('slug')).slug}`,
    );
    const chat = page.getByRole('dialog').first();
    const box = chat.getByRole('textbox', { name: 'Type your message…' });
    await box.waitFor();
    await box.fill('How much is the jollof rice?');
    await box.press('Enter');
    const item = chat.getByRole('listitem').filter({ hasText: 'Smoky Party Jollof Rice' });
    await item.waitFor({ timeout: 20_000 });
    await shot(page, 'chat', 'product-cards', vp, 'Product cards in chat with Add to cart', {
      fullPage: false,
    });
    await item.getByRole('button', { name: 'Add to cart' }).click();
    await chat.getByText(/Added Smoky Party Jollof Rice/).waitFor();
    await chat.getByRole('button', { name: 'Checkout', exact: true }).click();
    await chat.getByRole('link', { name: 'Checkout & pay' }).waitFor();
    await shot(page, 'chat', 'cart-checkout', vp, 'Cart in chat, then a checkout & pay link', {
      fullPage: false,
    });
    await box.fill('I want to book a tasting');
    await box.press('Enter');
    await chat
      .getByRole('button')
      .filter({ hasText: /\d{1,2}:\d{2}/ })
      .first()
      .waitFor({ timeout: 20_000 });
    await shot(
      page,
      'chat',
      'booking-slots',
      vp,
      'Booking in chat: the next free times as buttons',
      { fullPage: false },
    );
    await ctx.close();
  }
}
