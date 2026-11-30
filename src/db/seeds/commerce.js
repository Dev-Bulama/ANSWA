/**
 * Phase 6 demo data per showcase business: catalogues (with options, stock,
 * one sold-out item), delivery zones, discount codes, ~3 weeks of orders in
 * every state with payments and timelines, services, staff with hours,
 * holidays, and bookings (past, upcoming, awaiting deposit, cancelled,
 * no-shows) plus a waitlist. Deterministic; skips workspaces with products.
 */
import crypto from 'node:crypto';
import { newPublicId, slugify } from '../../lib/ids.js';
import { formatMoney } from '../../lib/money.js';
import { zonedToUtc, addDays, todayIn, zonedParts } from '../../modules/bookings/time.js';

const N = (naira) => naira * 100;
const D = (dollars) => Math.round(dollars * 100);
const tok = () => crypto.randomBytes(18).toString('base64url');

const CATALOG = {
  'iya-bisis-kitchen': {
    zones: [
      ['Yaba & Surulere', N(1500), N(25000), 'Within 60 min'],
      ['Ikeja & Maryland', N(2500), null, '60–90 min'],
      ['Lekki & VI', N(3500), N(40000), '90 min'],
    ],
    pickup: '14 Herbert Macaulay Way, Yaba',
    coupons: [
      ['WELCOME10', 'percent', 10, 0],
      ['FREEDEL', 'free_delivery', 0, N(10000)],
    ],
    products: [
      [
        'Mains',
        'Smoky Party Jollof Rice',
        N(2500),
        'Firewood-smoked jollof with fried plantain and coleslaw.',
        { stock: 40 },
      ],
      [
        'Mains',
        'Ofada Rice & Ayamase',
        N(3500),
        'Local ofada rice with green pepper ayamase stew and assorted meat.',
      ],
      ['Mains', 'Fried Rice & Chicken', N(3200), 'Nigerian fried rice with a quarter chicken.'],
      [
        'Soups',
        'Egusi Soup & Pounded Yam',
        N(4500),
        'Rich egusi with spinach, beef and stockfish.',
      ],
      [
        'Soups',
        'Catfish Pepper Soup',
        N(5500),
        'Fresh point-and-kill catfish in spicy pepper soup.',
        { stock: 0 },
      ],
      ['Soups', 'Efo Riro & Amala', N(4000), 'Spinach stew with assorted meat and amala.'],
      [
        'Small chops',
        'Small Chops Platter',
        N(6000),
        'Puff-puff, samosa, spring rolls, peppered gizzard.',
        {
          options: ['Size', ['Small (10)', 'Medium (25)', 'Party (50)']],
          prices: [N(6000), N(14000), N(26000)],
        },
      ],
      ['Small chops', 'Peppered Gizzard', N(2500), 'Spicy peppered gizzard, a bowl.'],
      ['Drinks', 'Chapman', N(1500), 'Our house Chapman with fruit.', { stock: 60 }],
      [
        'Drinks',
        'Zobo (50cl)',
        N(800),
        'Chilled hibiscus drink with ginger and pineapple.',
        { stock: 80 },
      ],
      [
        'Drinks',
        'Fresh Palm Wine (1L)',
        N(2000),
        'Fresh from Ikorodu, served cold.',
        { status: 'draft' },
      ],
    ],
    services: [
      [
        'Party tray tasting',
        30,
        0,
        0,
        N(0),
        'Taste our party menu before you order for your event.',
      ],
    ],
    staff: [['Bisi Adeyemi', '#f97316']],
  },
  'greenbasket-supermarket': {
    zones: [
      ['Abuja Central (Wuse, Garki, Maitama)', N(1000), N(30000), 'Same day'],
      ['Gwarinpa & Kubwa', N(2000), N(50000), 'Same day if ordered by 2pm'],
      ['Lugbe & Airport Road', N(3000), null, 'Next day'],
    ],
    pickup: 'Plot 5, Aminu Kano Crescent, Wuse 2',
    coupons: [
      ['FRESH5', 'percent', 5, N(15000)],
      ['SAVE1000', 'fixed', N(1000), N(20000)],
    ],
    products: [
      ['Pantry', 'Rice (Local, 5kg)', N(8500), 'Stone-free local rice.', { stock: 35 }],
      ['Pantry', 'Garri (Ijebu, 2kg)', N(2800), 'Crispy white Ijebu garri.', { stock: 50 }],
      ['Pantry', 'Vegetable Oil (3L)', N(7200), 'Pure vegetable oil.', { stock: 4 }],
      ['Pantry', 'Spaghetti (500g)', N(950), 'Pack of spaghetti.', { stock: 120 }],
      ['Fresh', 'Tomatoes (basket)', N(6500), 'Fresh tomatoes, about 4kg.', { stock: 12 }],
      ['Fresh', 'Onions (1kg)', N(1500), 'Red onions.', { stock: 40 }],
      [
        'Fresh',
        'Plantain (bunch)',
        N(4500),
        'Ripe or unripe, about 6 fingers.',
        { options: ['Ripeness', ['Unripe', 'Ripe']], prices: [N(4500), N(4500)], stock: [10, 0] },
      ],
      ['Fresh', 'Eggs (crate of 30)', N(5800), 'Farm-fresh eggs.', { stock: 22 }],
      ['Household', 'Detergent (2kg)', N(4200), 'Washing powder.', { stock: 30 }],
      ['Household', 'Toilet Roll (12 pack)', N(5400), 'Soft 2-ply rolls.', { stock: 0 }],
      ['Drinks', 'Malt Drink (6 pack)', N(3300), 'Chilled on request.', { stock: 48 }],
      ['Drinks', 'Bottled Water (12 × 75cl)', N(2400), 'Table water pack.', { stock: 60 }],
    ],
    services: [],
    staff: [],
  },
  'adaeze-couture': {
    zones: [
      ['Port Harcourt (GRA, Trans-Amadi, Rumuola)', N(2500), null, '1–2 days'],
      ['Nationwide (GIG Logistics)', N(6000), N(150000), '3–5 days'],
    ],
    pickup: '22 Aba Road, Port Harcourt',
    coupons: [['ASOEBI15', 'percent', 15, N(200000)]],
    products: [
      [
        'Ready to wear',
        'Ankara Wrap Dress',
        N(45000),
        'Midi wrap dress in bold Ankara print.',
        {
          options: ['Size', ['S', 'M', 'L', 'XL']],
          prices: [N(45000), N(45000), N(45000), N(48000)],
          stock: [3, 5, 2, 0],
        },
      ],
      [
        'Ready to wear',
        'Adire Two-Piece Set',
        N(62000),
        'Hand-dyed adire top and wide-leg trousers.',
        {
          options: ['Size', ['S', 'M', 'L']],
          prices: [N(62000), N(62000), N(62000)],
          stock: [1, 3, 2],
        },
      ],
      [
        'Ready to wear',
        'Lace Peplum Top',
        N(38000),
        'Cord lace peplum with puff sleeves.',
        {
          options: ['Colour', ['Wine', 'Emerald', 'Gold']],
          prices: [N(38000), N(38000), N(38000)],
          stock: [4, 2, 0],
        },
      ],
      ['Accessories', 'Gele (auto-gele)', N(18000), 'Pre-tied gele, ready to wear.', { stock: 10 }],
      ['Accessories', 'Beaded Clutch', N(25000), 'Hand-beaded evening clutch.', { stock: 6 }],
      [
        'Bespoke',
        'Bespoke Asoebi Gown (deposit)',
        N(150000),
        'Deposit for a made-to-measure asoebi gown. Balance on fitting.',
        { kind: 'service' },
      ],
    ],
    services: [
      ['Fitting', 45, 15, N(0), N(10000), 'Measurements and fitting for bespoke and alterations.'],
      [
        'Bridal consultation',
        60,
        15,
        N(20000),
        N(20000),
        'Design consultation for brides and bridal party.',
      ],
    ],
    staff: [
      ['Adaeze Okafor', '#a855f7'],
      ['Chidinma Eze', '#ec4899'],
    ],
  },
  'prime-realty-ng': {
    zones: [],
    pickup: '',
    coupons: [],
    products: [
      [
        'For sale',
        '4-Bed Semi-Detached Duplex, Lekki Phase 1',
        N(185000000),
        'Fully serviced estate, BQ, 24h power.',
        {
          kind: 'listing',
          attributes: {
            Bedrooms: '4',
            Location: 'Lekki Phase 1',
            Title: 'C of O',
            Parking: '3 cars',
          },
        },
      ],
      [
        'For sale',
        '3-Bed Terrace, Ikate',
        N(120000000),
        'New build, smart home, gym in estate.',
        {
          kind: 'listing',
          attributes: { Bedrooms: '3', Location: 'Ikate, Lekki', Title: 'Governor’s consent' },
        },
      ],
      [
        'For rent',
        '2-Bed Apartment, Oniru',
        N(9500000),
        'Per year. Pool, gym, 24h security.',
        {
          kind: 'listing',
          attributes: { Bedrooms: '2', Location: 'Oniru, VI', Terms: '1 year upfront' },
        },
      ],
      [
        'For rent',
        'Studio Apartment, Yaba',
        N(3200000),
        'Per year. Close to UNILAG.',
        { kind: 'listing', attributes: { Bedrooms: 'Studio', Location: 'Akoka, Yaba' } },
      ],
      [
        'Land',
        '600sqm Plot, Ibeju-Lekki',
        N(18000000),
        'Dry land, registered survey, near the Dangote refinery.',
        { kind: 'listing', attributes: { Size: '600 sqm', Title: 'Registered survey' } },
      ],
    ],
    services: [
      ['Property viewing', 60, 30, N(0), N(0), 'An agent shows you the property in person.'],
      ['Video viewing', 30, 0, N(0), N(0), 'A live video walk-through on WhatsApp.'],
    ],
    staff: [
      ['Femi Balogun', '#0ea5e9'],
      ['Ngozi Nwosu', '#10b981'],
    ],
  },
  'summit-air-heating-cooling': {
    currency: 'USD',
    zones: [['Houston metro', D(0), null, 'Shipped with your next visit']],
    pickup: '4410 Westheimer Rd, Houston, TX',
    coupons: [['WINTER20', 'fixed', D(20), D(80)]],
    products: [
      [
        'Filters',
        'Pleated Air Filter 16×25×1 (6 pack)',
        D(42),
        'MERV 11 pleated filters.',
        { stock: 30 },
      ],
      [
        'Filters',
        'Pleated Air Filter 20×20×1 (6 pack)',
        D(42),
        'MERV 11 pleated filters.',
        { stock: 0 },
      ],
      [
        'Parts',
        'Smart Thermostat',
        D(189),
        'Wi-Fi thermostat, installation available.',
        { stock: 8 },
      ],
      [
        'Plans',
        'Comfort Club Membership (1 year)',
        D(149),
        'Two tune-ups a year, priority service, 15% off repairs.',
        { kind: 'service' },
      ],
    ],
    services: [
      ['AC tune-up', 90, 30, D(89), D(0), '21-point cooling system check and clean.'],
      ['Furnace safety inspection', 60, 30, D(79), D(0), 'Heat exchanger, CO and burner check.'],
      [
        'Repair diagnostic visit',
        60,
        30,
        D(79),
        D(29),
        'Diagnose any heating or cooling problem. Fee waived if you go ahead with the repair.',
      ],
      ['New system estimate', 60, 30, D(0), D(0), 'Free in-home estimate for a new AC or furnace.'],
    ],
    staff: [
      ['Mike Rodriguez', '#ef4444'],
      ['Darnell Brooks', '#0ea5e9'],
      ['Luis Herrera', '#f59e0b'],
    ],
  },
  'harbor-family-dental': {
    currency: 'USD',
    zones: [],
    pickup: '',
    coupons: [],
    products: [
      [
        'Products',
        'Whitening Take-Home Kit',
        D(199),
        'Custom trays and 4 weeks of gel.',
        { stock: 15 },
      ],
    ],
    services: [
      ['Cleaning & check-up', 60, 10, D(120), D(0), 'Hygienist cleaning, exam and X-rays if due.'],
      ['New patient exam', 90, 15, D(150), D(0), 'Full exam, X-rays and a treatment plan.'],
      [
        'Whitening consultation',
        30,
        10,
        D(0),
        D(50),
        'Is whitening right for you? $50 deposit, credited to treatment.',
      ],
      ['Emergency visit', 45, 15, D(95), D(0), 'Same-day appointments for pain or a broken tooth.'],
    ],
    staff: [
      ['Dr. Sarah Chen', '#14b8a6'],
      ['Dr. Michael Ortiz', '#4f46e5'],
      ['Jasmine Reyes (hygienist)', '#ec4899'],
    ],
  },
};

const rng = (seed) => () => {
  seed = (seed * 16807) % 2147483647;
  return (seed - 1) / 2147483646;
};

export async function seedCommerce(knex, { log = () => {} } = {}) {
  let orders = 0;
  let bookings = 0;
  for (const [slug, biz] of Object.entries(CATALOG)) {
    const ws = await knex('workspaces').where({ slug }).first();
    if (!ws || (await knex('products').where({ workspace_id: ws.id }).first('id'))) continue;
    const r = rng(ws.id * 7907);
    const pick = (a) => a[Math.floor(r() * a.length)];
    const cur = biz.currency ?? ws.currency ?? 'NGN';
    const tz = ws.timezone || 'UTC';

    // Settings
    const settings =
      typeof ws.settings === 'string' ? JSON.parse(ws.settings) : (ws.settings ?? {});
    settings.commerce = {
      delivery: biz.zones.length > 0,
      pickup: {
        enabled: Boolean(biz.pickup),
        address: biz.pickup,
        note: 'We’ll message you when it’s ready.',
      },
      payOnDelivery: slug === 'greenbasket-supermarket',
      followUp: { enabled: true, hours: 4 },
      shopEnabled: biz.products.length > 0,
    };
    const us = cur === 'USD';
    settings.bookings = {
      enabled: biz.services.length > 0,
      hours: us
        ? {
            mon: [['08:00', '17:00']],
            tue: [['08:00', '17:00']],
            wed: [['08:00', '17:00']],
            thu: [['08:00', '17:00']],
            fri: [['08:00', '16:00']],
          }
        : {
            mon: [['09:00', '18:00']],
            tue: [['09:00', '18:00']],
            wed: [['09:00', '18:00']],
            thu: [['09:00', '18:00']],
            fri: [['09:00', '18:00']],
            sat: [['10:00', '15:00']],
          },
      slotStep: 30,
      minNoticeHours: 2,
      cancelUntilHours: us ? 24 : 12,
      intro: us
        ? 'Pick a time that works for you. We’ll text a reminder the day before.'
        : 'Pick a time that suits you. We’ll confirm on WhatsApp.',
    };
    await knex('workspaces')
      .where({ id: ws.id })
      .update({ settings: JSON.stringify(settings) });

    // Catalogue
    const catIds = {};
    const products = [];
    for (const [cat, name, price, desc, extra = {}] of biz.products) {
      if (!catIds[cat]) {
        const [cid] = await knex('product_categories').insert({
          public_id: newPublicId(),
          workspace_id: ws.id,
          name: cat,
          sort: Object.keys(catIds).length,
        });
        catIds[cat] = cid;
      }
      const hasVariants = Boolean(extra.options);
      const tracked = extra.stock !== undefined;
      const [pid] = await knex('products').insert({
        public_id: newPublicId(),
        workspace_id: ws.id,
        category_id: catIds[cat],
        name,
        slug: slugify(name, 200),
        description: desc,
        kind: extra.kind ?? 'physical',
        price,
        compare_at: name.includes('Jollof') ? N(3000) : null,
        currency: cur,
        sku: `${slug.slice(0, 3).toUpperCase()}-${String(products.length + 1).padStart(3, '0')}`,
        track_stock: tracked,
        stock: tracked && !hasVariants ? extra.stock : null,
        images: JSON.stringify([]),
        options: JSON.stringify(
          hasVariants ? [{ name: extra.options[0], values: extra.options[1] }] : [],
        ),
        attributes: JSON.stringify(extra.attributes ?? {}),
        status: extra.status ?? 'active',
      });
      const variants = [];
      if (hasVariants)
        for (const [i, v] of extra.options[1].entries()) {
          const [vid] = await knex('product_variants').insert({
            public_id: newPublicId(),
            workspace_id: ws.id,
            product_id: pid,
            name: v,
            values: JSON.stringify({ [extra.options[0]]: v }),
            price: extra.prices[i],
            stock: tracked ? (Array.isArray(extra.stock) ? extra.stock[i] : extra.stock) : null,
            sort: i,
          });
          variants.push({ id: vid, name: v, price: extra.prices[i] });
        }
      products.push({
        id: pid,
        name,
        price,
        variants,
        kind: extra.kind ?? 'physical',
        status: extra.status ?? 'active',
      });
    }
    const zoneIds = [];
    for (const [i, [name, fee, freeOver, eta]] of biz.zones.entries()) {
      const [zid] = await knex('delivery_zones').insert({
        public_id: newPublicId(),
        workspace_id: ws.id,
        name,
        fee,
        free_over: freeOver,
        eta,
        areas: JSON.stringify([]),
        sort: i,
      });
      zoneIds.push({ id: zid, fee, freeOver });
    }
    for (const [code, type, value, minOrder] of biz.coupons)
      await knex('coupons').insert({
        public_id: newPublicId(),
        workspace_id: ws.id,
        code,
        type,
        value,
        min_order: minOrder,
        used: Math.floor(r() * 12),
        active: true,
      });

    // The assistant's catalogue knowledge now comes from the real catalogue (D-061).
    const { catalogKbText } = await import('../../modules/commerce/catalog.js');
    const { addDocument } = await import('./ai.js');
    const shopText = await catalogKbText(ws.id);
    for (const src of await knex('kb_sources')
      .where({ workspace_id: ws.id, type: 'catalog' })
      .whereNull('deleted_at')) {
      await knex('kb_chunks').where({ source_id: src.id }).delete();
      await knex('kb_documents').where({ source_id: src.id }).delete();
      const title = 'Products & prices (from your catalogue)';
      await knex('kb_sources')
        .where({ id: src.id })
        .update({ title, options: JSON.stringify({ fromShop: true }) });
      const bot = await knex('bots').where({ id: src.bot_id }).first();
      await addDocument(knex, ws, bot, src, { title, text: shopText });
    }

    // Customers to attach orders/bookings to (contacts from the CRM seed).
    const contacts = await knex('contacts')
      .where({ workspace_id: ws.id })
      .whereNotNull('phone_e164')
      .whereNull('deleted_at')
      .orderBy('id')
      .limit(80);
    const convFor = async (c) =>
      knex('conversations')
        .where({ workspace_id: ws.id, contact_id: c.id })
        .orderBy('id', 'desc')
        .first('id');

    // Orders
    const sellable = products.filter((p) => p.status === 'active' && p.kind !== 'listing');
    const count = sellable.length
      ? slug === 'greenbasket-supermarket'
        ? 34
        : slug === 'iya-bisis-kitchen'
          ? 28
          : 9
      : 0;
    let number = 1000;
    for (let i = 0; i < count; i++) {
      const c = contacts[i % contacts.length];
      if (!c) break;
      const daysAgo = i < 6 ? r() * 1.5 : 1.5 + r() * 22;
      const at = new Date(Date.now() - daysAgo * 86400_000);
      const lines = [];
      for (let k = 0; k < 1 + Math.floor(r() * 3); k++) {
        const p = pick(sellable);
        const v = p.variants.length ? pick(p.variants) : null;
        const qty = 1 + Math.floor(r() * (slug === 'greenbasket-supermarket' ? 4 : 2));
        const unit = v?.price ?? p.price;
        lines.push({
          p,
          v,
          qty,
          unit,
          total: unit * qty,
          name: v ? `${p.name} (${v.name})` : p.name,
        });
      }
      const subtotal = lines.reduce((a, l) => a + l.total, 0);
      const delivery = zoneIds.length && r() < 0.7 && lines.some((l) => l.p.kind === 'physical');
      const zone = delivery ? pick(zoneIds) : null;
      const fee = zone ? (zone.freeOver != null && subtotal >= zone.freeOver ? 0 : zone.fee) : 0;
      const discount = r() < 0.15 ? Math.round(subtotal * 0.1) : 0;
      const roll = r();
      const status =
        i < 3
          ? 'pending_payment'
          : i < 6
            ? pick(['paid', 'processing', delivery ? 'out_for_delivery' : 'ready'])
            : roll < 0.78
              ? 'completed'
              : roll < 0.9
                ? 'cancelled'
                : roll < 0.95
                  ? 'refunded'
                  : 'paid';
      const pod = slug === 'greenbasket-supermarket' && status !== 'pending_payment' && r() < 0.25;
      const paid =
        !['pending_payment', 'cancelled'].includes(status) || (status === 'cancelled' && r() < 0.3);
      const conv = await convFor(c);
      const channel = conv ? pick(['whatsapp', 'whatsapp', 'widget', 'shop']) : 'shop';
      number++;
      const [oid] = await knex('orders').insert({
        public_id: newPublicId(),
        workspace_id: ws.id,
        number,
        token: tok(),
        contact_id: c.id,
        conversation_id: channel === 'shop' ? null : (conv?.id ?? null),
        channel,
        status,
        payment_status:
          status === 'refunded'
            ? 'refunded'
            : pod && status !== 'completed'
              ? 'pay_on_delivery'
              : paid
                ? 'paid'
                : 'unpaid',
        fulfilment: lines.some((l) => l.p.kind === 'physical')
          ? delivery
            ? 'delivery'
            : 'pickup'
          : 'none',
        delivery_zone_id: zone?.id ?? null,
        customer_name: c.name,
        customer_phone: c.phone_e164,
        customer_email: c.email,
        address: delivery
          ? `${10 + Math.floor(r() * 80)} ${pick(['Adeola Odeku St', 'Allen Avenue', 'Ozumba Mbadiwe Ave', 'Herbert Macaulay Way', 'Aminu Kano Cres', 'Westheimer Rd', 'Main St'])}`
          : null,
        subtotal,
        discount,
        delivery_fee: fee,
        total: subtotal - discount + fee,
        currency: cur,
        coupon_code: discount ? (biz.coupons[0]?.[0] ?? null) : null,
        paid_at: paid ? new Date(at.getTime() + 600_000) : null,
        completed_at: status === 'completed' ? new Date(at.getTime() + 4 * 3600_000) : null,
        cancelled_at: status === 'cancelled' ? new Date(at.getTime() + 3600_000) : null,
        created_at: at,
        updated_at: at,
      });
      for (const l of lines)
        await knex('order_items').insert({
          workspace_id: ws.id,
          order_id: oid,
          product_id: l.p.id,
          variant_id: l.v?.id ?? null,
          name: l.name,
          unit_price: l.unit,
          qty: l.qty,
          total: l.total,
          created_at: at,
        });
      const gateway = cur === 'USD' ? 'stripe' : pick(['paystack', 'paystack', 'flutterwave']);
      const ev = [['created', `${channel} · ${formatMoney(subtotal - discount + fee, cur)}`, 0]];
      if (paid && !pod)
        ev.push(
          ['payment', `${gateway} · ${formatMoney(subtotal - discount + fee, cur)}`, 10],
          ['status', 'Paid', 10],
        );
      if (['processing', 'ready', 'out_for_delivery', 'completed'].includes(status))
        ev.push(['status', 'Being prepared', 40]);
      if (['out_for_delivery', 'completed'].includes(status) && delivery)
        ev.push(['status', 'Out for delivery', 90]);
      if (status === 'ready') ev.push(['status', 'Ready for pickup', 70]);
      if (status === 'completed') ev.push(['status', 'Completed', 240]);
      if (status === 'cancelled') ev.push(['status', 'Cancelled: customer changed their mind', 60]);
      if (status === 'refunded')
        ev.push(['status', 'Completed', 240], ['status', 'Refunded', 2000]);
      for (const [type, detail, min] of ev)
        await knex('order_events').insert({
          workspace_id: ws.id,
          order_id: oid,
          type,
          detail,
          created_at: new Date(at.getTime() + min * 60_000),
        });
      if (paid && !pod)
        await knex('payments').insert({
          public_id: newPublicId(),
          workspace_id: ws.id,
          provider: gateway,
          reference: `ORD-${newPublicId()}`,
          purpose: 'order',
          order_id: oid,
          amount: subtotal - discount + fee,
          currency: cur,
          status: status === 'refunded' ? 'refunded' : 'succeeded',
          paid_at: new Date(at.getTime() + 600_000),
          created_at: at,
        });
      orders++;
    }
    // A customer waiting for the sold-out item.
    const soldOut = products.find(
      (p) => !p.variants.length && biz.products.find((x) => x[1] === p.name)?.[4]?.stock === 0,
    );
    if (soldOut && contacts[3]) {
      const conv = await convFor(contacts[3]);
      await knex('restock_requests').insert({
        workspace_id: ws.id,
        product_id: soldOut.id,
        contact_id: contacts[3].id,
        conversation_id: conv?.id ?? null,
      });
    }

    // Bookings
    if (!biz.services.length) continue;
    const staffIds = [];
    for (const [name, color] of biz.staff) {
      const [sid] = await knex('staff').insert({
        public_id: newPublicId(),
        workspace_id: ws.id,
        name,
        color,
        email: `${slugify(name, 30).replace(/-/g, '.')}@${slug}.example`,
        hours: null,
        active: true,
      });
      staffIds.push(sid);
    }
    // The hygienist works part-time.
    if (slug === 'harbor-family-dental')
      await knex('staff')
        .where({ id: staffIds[2] })
        .update({
          hours: JSON.stringify({
            tue: [['08:00', '16:00']],
            wed: [['08:00', '16:00']],
            thu: [['08:00', '16:00']],
          }),
        });
    const services = [];
    for (const [i, [name, dur, buffer, price, deposit, desc]] of biz.services.entries()) {
      const [sid] = await knex('services').insert({
        public_id: newPublicId(),
        workspace_id: ws.id,
        name,
        slug: slugify(name, 160),
        description: desc,
        duration_min: dur,
        buffer_min: buffer,
        price,
        deposit,
        currency: cur,
        location: biz.pickup || null,
        status: 'active',
        sort: i,
      });
      const who =
        slug === 'harbor-family-dental' && name.startsWith('Cleaning')
          ? [staffIds[2], staffIds[0]]
          : staffIds;
      for (const st of who)
        await knex('service_staff').insert({ workspace_id: ws.id, service_id: sid, staff_id: st });
      services.push({ id: sid, name, dur, price, deposit, staff: who });
    }
    // A public holiday next month and a staff day off.
    const today = todayIn(tz);
    const holiday = addDays(today, 18);
    await knex('time_off').insert({
      public_id: newPublicId(),
      workspace_id: ws.id,
      staff_id: null,
      starts_at: zonedToUtc(holiday, '00:00', tz),
      ends_at: zonedToUtc(holiday, '23:59', tz),
      reason: us ? 'Office closed' : 'Public holiday',
    });
    if (staffIds[1])
      await knex('time_off').insert({
        public_id: newPublicId(),
        workspace_id: ws.id,
        staff_id: staffIds[1],
        starts_at: zonedToUtc(addDays(today, 3), '00:00', tz),
        ends_at: zonedToUtc(addDays(today, 4), '23:59', tz),
        reason: 'Training',
      });
    const hours = settings.bookings.hours;
    const taken = new Set();
    const total =
      slug === 'harbor-family-dental' || slug === 'summit-air-heating-cooling' ? 46 : 22;
    for (let i = 0; i < total; i++) {
      const c = contacts[(i * 3 + 1) % contacts.length];
      if (!c) break;
      const offset = Math.round(-21 + r() * 35);
      const date = addDays(today, offset);
      const weekday = zonedParts(zonedToUtc(date, '12:00', tz), tz).weekday;
      const day = hours[weekday];
      if (!day || date === holiday) continue;
      const svc = pick(services);
      const st = pick(svc.staff);
      const [open, close] = day[0];
      const slots = [];
      for (
        let m = +open.slice(0, 2) * 60 + +open.slice(3);
        m + svc.dur <= +close.slice(0, 2) * 60 + +close.slice(3);
        m += 30
      )
        slots.push(m);
      const m = pick(slots);
      const start = zonedToUtc(
        date,
        `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`,
        tz,
      );
      const k = `${st}:${start.getTime()}`;
      if (taken.has(k) || (offset >= 0 && start < new Date(Date.now() + 2 * 3600_000))) continue;
      taken.add(k);
      const past = start < new Date();
      const roll = r();
      const status = past
        ? roll < 0.8
          ? 'completed'
          : roll < 0.9
            ? 'no_show'
            : 'cancelled'
        : roll < 0.85
          ? 'confirmed'
          : roll < 0.92 && svc.deposit
            ? 'pending_deposit'
            : 'cancelled';
      const conv = await convFor(c);
      const created = new Date(start.getTime() - (2 + r() * 10) * 86400_000);
      const [bid] = await knex('bookings').insert({
        public_id: newPublicId(),
        workspace_id: ws.id,
        token: tok(),
        service_id: svc.id,
        staff_id: st,
        contact_id: c.id,
        conversation_id: conv?.id ?? null,
        channel: pick(['whatsapp', 'page', 'widget', us ? 'sms' : 'whatsapp', 'dashboard']),
        starts_at: start,
        ends_at: new Date(start.getTime() + svc.dur * 60_000),
        status,
        price: svc.price,
        deposit: svc.deposit,
        currency: cur,
        deposit_status: svc.deposit
          ? status === 'pending_deposit'
            ? 'unpaid'
            : status === 'cancelled'
              ? 'unpaid'
              : 'paid'
          : 'none',
        customer_name: c.name,
        customer_phone: c.phone_e164,
        customer_email: c.email,
        notes:
          r() < 0.2
            ? pick([
                'First visit',
                'Prefers mornings',
                'Bring previous X-rays',
                'Gate code 4410',
                'Wedding on the 20th',
              ])
            : null,
        hold_expires_at: status === 'pending_deposit' ? new Date(Date.now() + 20 * 60_000) : null,
        reminded_24_at: past ? start : null,
        reminded_2_at: past ? start : null,
        cancelled_at: status === 'cancelled' ? new Date(start.getTime() - 86400_000) : null,
        cancel_reason:
          status === 'cancelled'
            ? pick(['Cancelled by the customer', 'Rescheduled to next week', 'Customer is unwell'])
            : null,
        created_at: created,
        updated_at: created,
      });
      if (svc.deposit && status !== 'pending_deposit' && status !== 'cancelled')
        await knex('payments').insert({
          public_id: newPublicId(),
          workspace_id: ws.id,
          provider: us ? 'stripe' : 'paystack',
          reference: `DEP-${newPublicId()}`,
          purpose: 'booking_deposit',
          booking_id: bid,
          amount: svc.deposit,
          currency: cur,
          status: 'succeeded',
          paid_at: created,
          created_at: created,
        });
      bookings++;
    }
    if (contacts[5])
      await knex('waitlist').insert({
        public_id: newPublicId(),
        workspace_id: ws.id,
        service_id: services[0].id,
        contact_id: contacts[5].id,
        date: addDays(today, 2),
      });
  }
  log(`  commerce & bookings: ${orders} orders, ${bookings} bookings`);
}
