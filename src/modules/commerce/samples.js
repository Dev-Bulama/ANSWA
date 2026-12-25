/**
 * Sample products (D-201): a ready-made catalogue a new business can load to see how its store, product
 * cards and chat answers look, then edit into its own products or remove in one click.
 *
 * Samples are ordinary products marked `external_source = 'sample'`. Prices are written in naira and
 * converted roughly into the workspace currency. Pictures are illustrations served from
 * `/img/samples/<icon>.jpg` (made by `npm run samples:images`, committed).
 */
import { db } from '../../db/knex.js';
import { AppError } from '../../lib/errors.js';
import { scoped } from '../../lib/tenantRepo.js';
import { saveProduct } from './catalog.js';
import { commerceSettings } from './settings.js';

export const SAMPLE_SOURCE = 'sample';

/** Approximate value of ₦1 in other currencies (dummy prices only need to look sensible). */
const PER_NAIRA = {
  NGN: 1,
  GHS: 0.0095,
  KES: 0.085,
  UGX: 2.4,
  TZS: 1.7,
  RWF: 0.9,
  ZAR: 0.012,
  EGP: 0.032,
  XOF: 0.4,
  XAF: 0.4,
  USD: 0.00066,
  EUR: 0.0006,
  GBP: 0.00052,
  CAD: 0.0009,
  AUD: 0.001,
  INR: 0.055,
  AED: 0.0024,
};

/** ₦ amount → minor units in `currency`, rounded to a price that looks real. */
export function samplePrice(naira, currency = 'NGN') {
  const x = naira * (PER_NAIRA[currency] ?? PER_NAIRA.USD);
  let major;
  if (x >= 10000) major = Math.round(x / 500) * 500;
  else if (x >= 1000) major = Math.round(x / 50) * 50;
  else if (x >= 100) major = Math.round(x / 5) * 5;
  else if (x >= 10) major = Math.round(x) - 0.01;
  else major = Math.max(0.99, Math.round(x * 2) / 2 - 0.01);
  return Math.round(major * 100);
}

const SIZES = ['S', 'M', 'L', 'XL'];

/**
 * Each sample: [name, category, naira price, compareAt naira | null, icon, description, extras].
 * extras: { stock, sizes, attributes, kind }.
 */
export const CATALOGUES = {
  fashion: {
    label: 'Fashion & clothing',
    items: [
      [
        'Ankara Wrap Dress',
        'Women',
        28000,
        35000,
        'shirt',
        'Midi wrap dress in a bold Ankara print. Soft cotton, adjustable waist tie and side pockets.',
        { sizes: SIZES, attributes: { Material: '100% cotton', Care: 'Hand wash cold' } },
      ],
      [
        'Adire Two-Piece Set',
        'Women',
        32000,
        null,
        'shirt',
        'Hand-dyed adire top and wide-leg trousers. Every set has a slightly different pattern.',
        { sizes: SIZES, stock: 12 },
      ],
      [
        'Men’s Kaftan Set',
        'Men',
        38000,
        45000,
        'shirt',
        'Two-piece kaftan with embroidered neckline. Breathable fabric for church, events and Fridays.',
        { sizes: ['M', 'L', 'XL', 'XXL'] },
      ],
      [
        'Classic Denim Jacket',
        'Men',
        24000,
        null,
        'shirt',
        'Mid-wash denim jacket with metal buttons. Layers over anything all year round.',
        { sizes: SIZES },
      ],
      [
        'Leather Slide Sandals',
        'Shoes',
        15000,
        18000,
        'footprints',
        'Handmade leather slides with a cushioned sole. Sizes 38 to 45.',
        { attributes: { Material: 'Genuine leather', Sizes: '38–45' } },
      ],
      [
        'White Canvas Sneakers',
        'Shoes',
        21000,
        null,
        'footprints',
        'Low-top canvas sneakers with a rubber sole. Easy to clean and goes with everything.',
        { stock: 20 },
      ],
      [
        'Beaded Statement Necklace',
        'Accessories',
        9500,
        null,
        'gem',
        'Layered glass-bead necklace in coral and gold tones. Perfect for owambe and weddings.',
        {},
      ],
      [
        'Gele Headtie (auto-gele)',
        'Accessories',
        12000,
        14000,
        'crown',
        'Pre-tied gele that sits perfectly in seconds. Adjustable band at the back.',
        { stock: 15 },
      ],
      [
        'Leather Tote Bag',
        'Accessories',
        42000,
        null,
        'shopping-bag',
        'Roomy tote with an inner zip pocket. Fits a 14-inch laptop.',
        { stock: 6 },
      ],
      [
        'Silk Scarf',
        'Accessories',
        7500,
        null,
        'sparkles',
        'Printed satin-silk scarf. Wear it on your hair, neck or bag.',
        {},
      ],
      [
        'Polarised Sunglasses',
        'Accessories',
        11000,
        15000,
        'glasses',
        'UV400 polarised lenses in a light frame. Comes with a case and cloth.',
        {},
      ],
      [
        'Kids’ Party Dress',
        'Kids',
        16500,
        null,
        'baby',
        'Tulle party dress with a satin bow. Ages 3 to 10.',
        { sizes: ['3–4y', '5–6y', '7–8y', '9–10y'], stock: 0 },
      ],
    ],
  },
  electronics: {
    label: 'Phones & electronics',
    items: [
      [
        'Smartphone 128GB',
        'Phones',
        245000,
        275000,
        'smartphone',
        '6.6-inch display, 50MP camera, 5000mAh battery and dual SIM. One-year warranty.',
        { attributes: { Storage: '128GB', RAM: '6GB', Warranty: '12 months' }, stock: 8 },
      ],
      [
        'Wireless Earbuds',
        'Audio',
        28000,
        35000,
        'headphones',
        'Bluetooth 5.3 earbuds with noise reduction and up to 24 hours with the case.',
        { stock: 25 },
      ],
      [
        'Bluetooth Speaker',
        'Audio',
        36000,
        null,
        'speaker',
        'Splash-proof speaker with deep bass and 12-hour battery. Pairs two for stereo.',
        {},
      ],
      [
        'Power Bank 20000mAh',
        'Accessories',
        19500,
        24000,
        'battery-full',
        'Charges a phone about four times. Fast charging over USB-C and two USB ports.',
        { stock: 30 },
      ],
      [
        'Fast Charger (USB-C, 25W)',
        'Accessories',
        8500,
        null,
        'plug',
        'Wall charger with a 1-metre USB-C cable. Safe for phones, earbuds and tablets.',
        {},
      ],
      [
        'Smart Watch',
        'Wearables',
        42000,
        52000,
        'watch',
        'Tracks steps, heart rate and sleep. Shows calls and WhatsApp messages.',
        {},
      ],
      [
        'Laptop 14" (8GB / 256GB SSD)',
        'Computers',
        520000,
        null,
        'laptop',
        'Light everyday laptop for work and school. Full HD screen and all-day battery.',
        { attributes: { RAM: '8GB', Storage: '256GB SSD' }, stock: 4 },
      ],
      [
        'Wireless Keyboard & Mouse',
        'Computers',
        22000,
        null,
        'keyboard',
        'Quiet keys and a comfortable mouse on one USB receiver.',
        {},
      ],
      [
        '43" Smart LED TV',
        'TV & Home',
        310000,
        345000,
        'tv',
        'Full HD smart TV with YouTube and Netflix built in. Wall bracket included.',
        { stock: 3 },
      ],
      [
        'Gaming Controller',
        'Gaming',
        26000,
        null,
        'gamepad-2',
        'Wireless controller for PC and Android with vibration and a rechargeable battery.',
        {},
      ],
      [
        'Action Camera 4K',
        'Cameras',
        68000,
        79000,
        'camera',
        'Waterproof 4K camera with a mount kit. Great for travel and content.',
        {},
      ],
      [
        'Phone Case & Screen Guard',
        'Accessories',
        6500,
        null,
        'smartphone',
        'Shock-proof case plus tempered-glass screen guard. Tell us your phone model.',
        { stock: 0 },
      ],
    ],
  },
  beauty: {
    label: 'Beauty & personal care',
    items: [
      [
        'Raw Shea Butter (250g)',
        'Skincare',
        4500,
        null,
        'droplet',
        'Unrefined shea butter for skin and hair. Rich, natural moisture.',
        { stock: 40 },
      ],
      [
        'African Black Soap',
        'Skincare',
        3500,
        4500,
        'droplet',
        'Traditional black soap for clear, soft skin. Gentle enough for daily use.',
        {},
      ],
      [
        'Vitamin C Glow Serum',
        'Skincare',
        12500,
        15000,
        'sparkles',
        'Brightening serum for dark spots and an even tone. Use in the morning.',
        { stock: 18 },
      ],
      [
        'Hydrating Face Cream',
        'Skincare',
        9800,
        null,
        'droplet',
        'Light daily moisturiser with hyaluronic acid. Non-greasy.',
        {},
      ],
      [
        'Lip Gloss Set (4 shades)',
        'Makeup',
        7500,
        null,
        'heart',
        'Four shiny, non-sticky glosses from nude to berry.',
        {},
      ],
      [
        'Matte Foundation',
        'Makeup',
        11000,
        13500,
        'palette',
        'Long-wear matte foundation in shades made for darker skin tones.',
        { attributes: { Shades: '12' } },
      ],
      [
        'Makeup Brush Set (12 pcs)',
        'Makeup',
        9000,
        null,
        'brush',
        'Soft synthetic brushes for face and eyes, with a travel pouch.',
        {},
      ],
      [
        'Growth Hair Oil',
        'Hair',
        6500,
        null,
        'leaf',
        'Rosemary and castor oil blend for edges and scalp.',
        { stock: 25 },
      ],
      [
        'Leave-in Conditioner',
        'Hair',
        5500,
        6500,
        'droplet',
        'Detangles and softens natural and relaxed hair.',
        {},
      ],
      [
        'Eau de Parfum (50ml)',
        'Fragrance',
        24000,
        30000,
        'flower',
        'Warm floral scent with vanilla and oud notes. Lasts all day.',
        {},
      ],
      [
        'Body Scrub (Coffee)',
        'Body',
        6000,
        null,
        'coffee',
        'Coffee and brown sugar scrub for smooth, glowing skin.',
        {},
      ],
      [
        'Nail Polish Trio',
        'Makeup',
        4500,
        null,
        'sparkles',
        'Three quick-dry, chip-resistant colours.',
        { stock: 0 },
      ],
    ],
  },
  food: {
    label: 'Food, drinks & groceries',
    items: [
      [
        'Jollof Rice & Chicken',
        'Meals',
        4500,
        null,
        'soup',
        'Smoky party jollof with grilled chicken and fried plantain.',
        { attributes: { Serves: '1' } },
      ],
      [
        'Small Chops Platter',
        'Meals',
        15000,
        18000,
        'sandwich',
        'Puff-puff, samosa, spring rolls and peppered chicken for 10 people.',
        {},
      ],
      [
        'Fresh Fruit Salad Bowl',
        'Meals',
        3500,
        null,
        'cherry',
        'Seasonal fruits cut fresh daily: pineapple, watermelon, pawpaw and more.',
        {},
      ],
      [
        'Chocolate Celebration Cake',
        'Bakery',
        25000,
        null,
        'cake',
        'Moist chocolate cake with ganache. Order two days ahead; tell us the message.',
        { sizes: ['6 inch', '8 inch', '10 inch'] },
      ],
      [
        'Banana Bread Loaf',
        'Bakery',
        5000,
        null,
        'wheat',
        'Soft banana bread baked every morning.',
        {},
      ],
      [
        'Chin Chin (500g jar)',
        'Snacks',
        3000,
        3500,
        'cookie',
        'Crunchy, lightly sweet chin chin made the traditional way.',
        { stock: 50 },
      ],
      [
        'Plantain Chips (pack of 6)',
        'Snacks',
        2400,
        null,
        'leaf',
        'Thin, crispy plantain chips, lightly salted.',
        {},
      ],
      [
        'Zobo Drink (1L)',
        'Drinks',
        1800,
        null,
        'cup-soda',
        'Chilled hibiscus drink with ginger and pineapple. No added colour.',
        {},
      ],
      [
        'Fresh Orange Juice (1L)',
        'Drinks',
        2500,
        3000,
        'citrus',
        'Freshly squeezed, nothing added.',
        {},
      ],
      [
        'Local Rice (5kg)',
        'Groceries',
        9500,
        null,
        'wheat',
        'Stone-free, parboiled local rice.',
        { stock: 20 },
      ],
      ['Pure Honey (500ml)', 'Groceries', 4500, null, 'droplet', 'Raw honey from local farms.', {}],
      [
        'Suya Spice Mix',
        'Groceries',
        1500,
        null,
        'flame',
        'Our house yaji blend for suya, chicken and fish.',
        { stock: 0 },
      ],
    ],
  },
  books: {
    label: 'Books & stationery',
    items: [
      [
        'The River at Dawn (novel)',
        'Fiction',
        7500,
        9000,
        'book-open',
        'A family saga across three generations in a riverside town. Paperback, 320 pages.',
        { attributes: { Pages: '320', Format: 'Paperback' } },
      ],
      [
        'City of Small Lights (novel)',
        'Fiction',
        6500,
        null,
        'book-open',
        'A young woman builds a business in a fast, noisy city. Paperback.',
        {},
      ],
      [
        'Short Stories for the Road',
        'Fiction',
        5000,
        null,
        'book',
        'Twelve short stories, each one a quick read for the bus or a break.',
        {},
      ],
      [
        'Money Basics for Small Business',
        'Business',
        8500,
        null,
        'book-bookmark',
        'A plain guide to pricing, cash flow and saving for a small business.',
        {},
      ],
      [
        'Learn to Code in 30 Days',
        'Business',
        12000,
        15000,
        'laptop',
        'Hands-on beginner guide with daily exercises. Paperback with online examples.',
        {},
      ],
      [
        'ABC Picture Book',
        'Children',
        3500,
        null,
        'baby',
        'Bright pictures and simple words for ages 2 to 5.',
        {},
      ],
      [
        'My First Story Book',
        'Children',
        4000,
        null,
        'book-heart',
        'Five bedtime stories with colourful illustrations.',
        { stock: 15 },
      ],
      [
        'A5 Hardcover Notebook',
        'Stationery',
        2500,
        null,
        'notebook',
        '200 lined pages, ribbon marker and elastic band.',
        { stock: 60 },
      ],
      [
        'Gel Pen Set (10 colours)',
        'Stationery',
        1800,
        2200,
        'pen',
        'Smooth gel pens for notes, journals and colouring.',
        {},
      ],
      [
        'Weekly Planner 2027',
        'Stationery',
        5500,
        null,
        'calendar',
        'Week-on-two-pages planner with goals and habit trackers.',
        {},
      ],
      [
        'School Bag',
        'School',
        14000,
        null,
        'backpack',
        'Strong school bag with padded straps and a bottle pocket.',
        {},
      ],
      [
        'Exam Past Questions Pack',
        'School',
        6000,
        null,
        'graduation-cap',
        'Past questions with answers for the main subjects.',
        { stock: 0 },
      ],
    ],
  },
  home: {
    label: 'Home & furniture',
    items: [
      [
        '3-Seater Fabric Sofa',
        'Living room',
        450000,
        520000,
        'sofa',
        'Deep-seat sofa in grey fabric with removable covers. Delivery in Lagos and Abuja.',
        { attributes: { Width: '210 cm' }, stock: 3 },
      ],
      [
        'Coffee Table (wood)',
        'Living room',
        85000,
        null,
        'table',
        'Solid wood coffee table with a lower shelf.',
        {},
      ],
      [
        'Floor Lamp',
        'Lighting',
        38000,
        45000,
        'lamp',
        'Tall reading lamp with a warm LED bulb.',
        {},
      ],
      [
        'Rechargeable LED Lamp',
        'Lighting',
        12000,
        null,
        'lamp-desk',
        'Bright light for up to 8 hours when there’s no power.',
        { stock: 30 },
      ],
      [
        'Queen Bedsheet Set',
        'Bedroom',
        22000,
        28000,
        'bed',
        'Bedsheet, duvet cover and 4 pillowcases in soft cotton.',
        {},
      ],
      [
        'Orthopaedic Pillow (pair)',
        'Bedroom',
        16000,
        null,
        'bed',
        'Firm memory-foam pillows for neck support.',
        {},
      ],
      [
        'Non-stick Pot Set (5 pcs)',
        'Kitchen',
        48000,
        56000,
        'cooking-pot',
        'Five non-stick pots with glass lids. Works on gas and electric.',
        {},
      ],
      [
        'Electric Kettle (1.8L)',
        'Kitchen',
        15000,
        null,
        'coffee',
        'Fast-boil kettle with auto shut-off.',
        {},
      ],
      [
        'Blender (1.5L)',
        'Kitchen',
        32000,
        null,
        'cup-soda',
        'Strong blender for smoothies, pepper and beans.',
        {},
      ],
      [
        'Indoor Plant (snake plant)',
        'Decor',
        9000,
        null,
        'leaf',
        'Easy-care plant in a ceramic pot. Cleans the air.',
        {},
      ],
      ['Wall Clock', 'Decor', 11000, null, 'clock', 'Silent modern wall clock, 35 cm.', {}],
      [
        'Bathroom Towel Set',
        'Bathroom',
        14500,
        17000,
        'droplet',
        'Two bath towels and two hand towels in thick cotton.',
        { stock: 0 },
      ],
    ],
  },
  general: {
    label: 'General store (a bit of everything)',
    items: [
      [
        'Ankara Wrap Dress',
        'Fashion',
        28000,
        35000,
        'shirt',
        'Midi wrap dress in a bold Ankara print with side pockets.',
        { sizes: SIZES },
      ],
      [
        'White Canvas Sneakers',
        'Fashion',
        21000,
        null,
        'footprints',
        'Low-top canvas sneakers with a rubber sole.',
        {},
      ],
      [
        'Wireless Earbuds',
        'Electronics',
        28000,
        35000,
        'headphones',
        'Bluetooth earbuds with up to 24 hours of battery with the case.',
        { stock: 25 },
      ],
      [
        'Power Bank 20000mAh',
        'Electronics',
        19500,
        null,
        'battery-full',
        'Charges a phone about four times. Fast charging over USB-C.',
        {},
      ],
      [
        'Smart Watch',
        'Electronics',
        42000,
        52000,
        'watch',
        'Tracks steps, heart rate and sleep, and shows notifications.',
        {},
      ],
      [
        'Vitamin C Glow Serum',
        'Beauty',
        12500,
        null,
        'sparkles',
        'Brightening serum for an even skin tone.',
        {},
      ],
      [
        'Eau de Parfum (50ml)',
        'Beauty',
        24000,
        30000,
        'flower',
        'Warm floral scent that lasts all day.',
        {},
      ],
      [
        'Non-stick Pot Set (5 pcs)',
        'Home',
        48000,
        null,
        'cooking-pot',
        'Five non-stick pots with glass lids.',
        {},
      ],
      [
        'Rechargeable LED Lamp',
        'Home',
        12000,
        15000,
        'lamp-desk',
        'Bright light for up to 8 hours when there’s no power.',
        { stock: 30 },
      ],
      [
        'Chin Chin (500g jar)',
        'Food',
        3000,
        null,
        'cookie',
        'Crunchy, lightly sweet chin chin.',
        {},
      ],
      [
        'A5 Hardcover Notebook',
        'Stationery',
        2500,
        null,
        'notebook',
        '200 lined pages with a ribbon marker.',
        { stock: 60 },
      ],
      [
        'Leather Tote Bag',
        'Fashion',
        42000,
        null,
        'shopping-bag',
        'Roomy tote that fits a 14-inch laptop.',
        { stock: 0 },
      ],
    ],
  },
};

/** Which sample set suits a business type. */
export function catalogueFor(industry) {
  const map = {
    fashion: 'fashion',
    electronics: 'electronics',
    salon: 'beauty',
    spa_beauty: 'beauty',
    pharmacy: 'beauty',
    restaurant: 'food',
    bakery: 'food',
    events: 'food',
    agriculture: 'food',
    hotel: 'food',
    bookstore: 'books',
    school: 'books',
    tutoring: 'books',
    printing: 'books',
    furniture: 'home',
    home_services: 'home',
    cleaning: 'home',
  };
  return map[industry] ?? 'general';
}

export const SAMPLE_ICONS = [
  ...new Set(
    Object.values(CATALOGUES)
      .flatMap((c) => c.items)
      .map((i) => i[4]),
  ),
];

/** Choices for the dashboard. */
export function sampleOptions(ws) {
  return {
    suggested: catalogueFor(ws.industry),
    catalogues: Object.entries(CATALOGUES).map(([key, c]) => ({
      key,
      label: c.label,
      count: c.items.length,
      categories: [...new Set(c.items.map((i) => i[1]))],
      preview: c.items.slice(0, 4).map((i) => i[0]),
    })),
  };
}

export async function sampleCount(ws) {
  const r = await db('products')
    .where({ workspace_id: ws.id, external_source: SAMPLE_SOURCE })
    .whereNot('status', 'archived')
    .count({ n: '*' })
    .first();
  return Number(r?.n ?? 0);
}

/** Build the product input for one sample row. */
export function sampleInput(item, currency) {
  const [name, category, price, compareAt, icon, description, extra = {}] = item;
  const input = {
    name,
    category,
    description,
    price: samplePrice(price, currency),
    compareAt: compareAt ? samplePrice(compareAt, currency) : null,
    currency,
    images: [{ url: `/img/samples/${icon}.jpg` }],
    attributes: extra.attributes ?? {},
    trackStock: extra.stock != null,
    stock: extra.stock ?? null,
    status: 'active',
  };
  if (extra.sizes) {
    input.options = [{ name: 'Size', values: extra.sizes }];
    input.variants = extra.sizes.map((s) => ({
      name: s,
      values: { Size: s },
      stock: extra.stock == null ? null : Math.ceil(extra.stock / extra.sizes.length),
    }));
  }
  return input;
}

/**
 * Load a sample catalogue. Products with the same name that already exist are skipped, so pressing it twice
 * doesn't double up. When the store is set up they are listed on it straight away.
 */
export async function addSamples(ws, key) {
  const cat = CATALOGUES[key ?? catalogueFor(ws.industry)];
  if (!cat) throw new AppError('VALIDATION_FAILED', 'Choose one of the sample sets', 422);
  const repo = scoped(db, ws.id);
  const existing = new Set(
    (
      await db('products')
        .where({ workspace_id: ws.id })
        .whereNot('status', 'archived')
        .pluck('name')
    ).map((n) => n.toLowerCase()),
  );
  const currency = ws.currency ?? 'NGN';
  const listed = Boolean(commerceSettings(ws).store?.setupAt);
  let added = 0;
  for (const item of cat.items) {
    if (existing.has(item[0].toLowerCase())) continue;
    const p = await saveProduct(repo, ws, sampleInput(item, currency));
    await db('products')
      .where({ workspace_id: ws.id, public_id: p.id })
      .update({
        external_source: SAMPLE_SOURCE,
        ...(listed ? { store_listed_at: new Date() } : {}),
      });
    added++;
  }
  return { added, skipped: cat.items.length - added, samples: await sampleCount(ws) };
}

/**
 * Remove the samples still untouched (editing one makes it the owner's, see saveProduct). One that's in an
 * order is archived instead of deleted, so the order keeps its line.
 */
export async function removeSamples(ws) {
  const rows = await db('products')
    .where({ workspace_id: ws.id, external_source: SAMPLE_SOURCE })
    .select('id');
  const ids = rows.map((r) => r.id);
  if (!ids.length) return { removed: 0, archived: 0 };
  const ordered = new Set(
    (await db('order_items').whereIn('product_id', ids).distinct('product_id')).map((r) =>
      Number(r.product_id),
    ),
  );
  const del = ids.filter((id) => !ordered.has(Number(id)));
  const keep = ids.filter((id) => ordered.has(Number(id)));
  if (del.length) {
    await db('product_variants').whereIn('product_id', del).del();
    await db('products').whereIn('id', del).where({ workspace_id: ws.id }).del();
  }
  if (keep.length)
    await db('products')
      .whereIn('id', keep)
      .update({ status: 'archived', store_listed_at: null, external_source: null });
  // Empty categories with a sample-set name go too (never other categories the owner made).
  const names = [...new Set(Object.values(CATALOGUES).flatMap((c) => c.items.map((i) => i[1])))];
  await db('product_categories')
    .where({ workspace_id: ws.id })
    .whereIn('name', names)
    .whereNotExists(db('products').whereRaw('products.category_id = product_categories.id'))
    .del();
  return { removed: del.length, archived: keep.length };
}
