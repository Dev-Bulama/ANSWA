/**
 * Phase 8 demo data:
 *  - GreenBasket Supermarket: sent, scheduled and draft broadcasts (one A/B test) with
 *    delivery/read/click/reply funnels, skipped recipients and orders attributed to
 *    campaigns; a welcome drip and a re-order drip.
 *  - Summit Air + Harbor Family Dental: review settings, review requests after jobs
 *    and appointments, public reviews with reply drafts, and private feedback.
 *  - Adaeze Couture: brand kit, generated images (demo artwork), copy in several
 *    languages, a planned content month, and a link-in-bio page.
 *  - Iya Bisi's Kitchen: a link-in-bio page.
 * Fictional people and businesses only. Idempotent: skipped when campaigns exist.
 */
import crypto from 'node:crypto';
import { newPublicId } from '../../lib/ids.js';

const rng = (seed) => () => {
  seed = (seed * 16807) % 2147483647;
  return (seed - 1) / 2147483646;
};
const DAY = 86400_000;
const ago = (days, hours = 0) => new Date(Date.now() - days * DAY - hours * 3600_000);
const token = () => crypto.randomBytes(12).toString('base64url').slice(0, 16);
const json = (v) => (typeof v === 'string' ? JSON.parse(v) : (v ?? null));

async function owner(knex, ws) {
  const m = await knex('workspace_members')
    .where({ workspace_id: ws.id, role: 'owner' })
    .first('user_id');
  return knex('users').where({ id: m.user_id }).first();
}

async function mergeSettings(knex, ws, patch) {
  const cur =
    json((await knex('workspaces').where({ id: ws.id }).first('settings')).settings) ?? {};
  await knex('workspaces')
    .where({ id: ws.id })
    .update({ settings: JSON.stringify({ ...cur, ...patch }) });
  return { ...ws, settings: JSON.stringify({ ...cur, ...patch }) };
}

// ---------------------------------------------------------------- campaigns
const CAMPAIGNS = [
  {
    name: 'Weekend fresh produce deals',
    type: 'sms',
    days: 12,
    variants: [
      {
        key: 'A',
        body: 'Hi {{first_name|there}}, fresh tomatoes, peppers & plantain are 15% off at {{business}} this weekend only. Order: https://greenbasket.example/deals Reply STOP to opt out',
      },
    ],
    rates: { delivered: 0.93, read: 0, click: 0.17, reply: 0.05 },
  },
  {
    name: 'Back-to-school bulk buys',
    type: 'whatsapp',
    days: 26,
    ab: 50,
    variants: [
      { key: 'A', template: 'weekly_deals', vars: ['{{first_name}}', 'school snacks & cereal'] },
      { key: 'B', template: 'weekly_deals', vars: ['{{first_name}}', '20% off lunchbox packs'] },
    ],
    link: 'https://greenbasket.example/school',
    rates: { delivered: 0.96, read: 0.78, click: 0.22, reply: 0.11 },
    rateB: { read: 0.81, click: 0.31, reply: 0.14 },
  },
  {
    name: 'Rice & oil price drop',
    type: 'sms',
    days: 4,
    variants: [
      {
        key: 'A',
        body: '{{business}}: 50kg rice now ₦72,000 and 5L groundnut oil ₦9,800 while stocks last. Order on WhatsApp or online: https://greenbasket.example/staples',
      },
    ],
    rates: { delivered: 0.91, read: 0, click: 0.12, reply: 0.04 },
  },
];

async function seedCampaigns(knex, ws, log) {
  if (await knex('campaigns').where({ workspace_id: ws.id }).first('id')) return 0;
  const r = rng(ws.id * 7919);
  const user = await owner(knex, ws);
  const channels = await knex('channels')
    .where({ workspace_id: ws.id, status: 'active' })
    .whereIn('type', ['sms', 'whatsapp']);
  const templates = await knex('wa_templates').where({ workspace_id: ws.id, status: 'approved' });
  const contacts = await knex('contacts')
    .where({ workspace_id: ws.id })
    .whereNull('deleted_at')
    .whereNotNull('phone_e164')
    .select('id', 'phone_e164', 'name');
  // Most shoppers signed up for SMS offers at the till (fictional consent records).
  const revoked = new Set(
    await knex('consents')
      .where({ workspace_id: ws.id, channel: 'sms', status: 'revoked' })
      .pluck('contact_id'),
  );
  for (const c of contacts)
    if (!revoked.has(c.id) && r() < 0.8)
      await knex('consents').insert({
        workspace_id: ws.id,
        contact_id: c.id,
        channel: 'sms',
        purpose: 'marketing',
        status: 'granted',
        source: 'In-store sign-up',
        wording: 'Yes, text me GreenBasket offers. Reply STOP to opt out.',
        created_at: ago(60),
      });
  const orders = await knex('orders')
    .where({ workspace_id: ws.id })
    .whereNotNull('contact_id')
    .whereNotIn('status', ['pending_payment', 'cancelled', 'refunded'])
    .select('contact_id', 'created_at');
  let n = 0;
  for (const spec of CAMPAIGNS) {
    const ch = channels.find((c) => c.type === spec.type);
    if (!ch) continue;
    const start = ago(spec.days, 7);
    const [id] = await knex('campaigns').insert({
      public_id: newPublicId(),
      workspace_id: ws.id,
      name: spec.name,
      channel_type: spec.type,
      channel_id: ch.id,
      status: 'sent',
      audience: JSON.stringify({ filters: { hasPhone: true } }),
      ab_split: spec.ab ?? 0,
      throttle_per_minute: 120,
      respect_quiet_hours: true,
      attribution_days: 7,
      started_at: start,
      finished_at: new Date(start.getTime() + 40 * 60_000),
      created_by: user?.id ?? null,
      created_at: ago(spec.days + 1),
    });
    const tpl = templates.find((t) => t.name === spec.variants[0].template) ?? templates[0];
    for (const v of spec.variants)
      await knex('campaign_variants').insert({
        workspace_id: ws.id,
        campaign_id: id,
        key: v.key,
        body: v.body ?? null,
        template_id: v.template ? (tpl?.id ?? null) : null,
        template_vars: JSON.stringify(v.vars ?? []),
      });
    const links = spec.link
      ? [spec.link]
      : [...new Set((spec.variants[0].body ?? '').match(/https?:\/\/\S+/g) ?? [])];
    for (const [i, url] of links.entries())
      await knex('campaign_links').insert({ workspace_id: ws.id, campaign_id: id, idx: i, url });

    // Recipients: buyers in the following week are included, so revenue is attributed.
    const end = new Date(start.getTime() + 7 * DAY);
    const buyers = new Set(
      orders
        .filter((o) => new Date(o.created_at) > start && new Date(o.created_at) < end)
        .map((o) => o.contact_id),
    );
    const audience = contacts.filter((c) => buyers.has(c.id) || r() < 0.7);
    for (const [i, c] of audience.entries()) {
      const variant = spec.ab && r() * 100 < spec.ab ? 'B' : 'A';
      const rates = { ...spec.rates, ...(variant === 'B' ? spec.rateB : {}) };
      const sentAt = new Date(start.getTime() + Math.floor(i / 2) * 60_000);
      const skip = !buyers.has(c.id) && r() < 0.07;
      const failed = !skip && r() < 1 - rates.delivered - 0.01;
      const read = !skip && !failed && rates.read && r() < rates.read;
      const clicked = !skip && !failed && (buyers.has(c.id) || r() < rates.click);
      const replied = !skip && !failed && r() < rates.reply;
      const status = skip ? 'skipped' : failed ? 'failed' : read ? 'read' : 'delivered';
      await knex('campaign_recipients').insert({
        campaign_id: id,
        workspace_id: ws.id,
        contact_id: c.id,
        variant,
        address: c.phone_e164,
        status,
        skip_reason: skip
          ? r() < 0.6
            ? 'No marketing consent on this channel'
            : 'Opted out (STOP)'
          : null,
        error: failed ? 'Handset unreachable' : null,
        token: token(),
        sent_at: skip ? null : sentAt,
        delivered_at: skip || failed ? null : new Date(sentAt.getTime() + 20_000),
        read_at: read ? new Date(sentAt.getTime() + 3600_000 * (1 + r() * 5)) : null,
        clicked_at: clicked && links.length ? new Date(sentAt.getTime() + 3600_000 * 2) : null,
        clicks: clicked && links.length ? 1 + Math.floor(r() * 2) : 0,
        replied_at: replied ? new Date(sentAt.getTime() + 3600_000 * 3) : null,
      });
    }
    n++;
  }
  // A scheduled one and a draft.
  const sms = channels.find((c) => c.type === 'sms');
  if (sms) {
    for (const [name, status, when, body] of [
      [
        'Christmas hamper pre-orders',
        'scheduled',
        new Date(Date.now() + 5 * DAY),
        'Hi {{first_name|there}}! Christmas hampers from {{business}} are here, from ₦35,000 with free delivery in Lagos. Pre-order: https://greenbasket.example/hampers',
      ],
      [
        'New year restock reminder',
        'draft',
        null,
        'Happy new year from {{business}}, {{first_name|friend}}! Time to restock the pantry? ',
      ],
    ]) {
      const [id] = await knex('campaigns').insert({
        public_id: newPublicId(),
        workspace_id: ws.id,
        name,
        channel_type: 'sms',
        channel_id: sms.id,
        status,
        audience: JSON.stringify({ filters: { hasPhone: true, lifecycle: 'customer' } }),
        scheduled_at: when,
        created_by: user?.id ?? null,
      });
      await knex('campaign_variants').insert({
        workspace_id: ws.id,
        campaign_id: id,
        key: 'A',
        body,
        template_vars: '[]',
      });
      n++;
    }
  }

  // Drips
  const wa = channels.find((c) => c.type === 'whatsapp');
  const drips = [
    {
      name: 'Welcome new shoppers',
      trigger: 'contact_created',
      ch: sms,
      active: true,
      steps: [
        [
          0,
          'Welcome to {{business}}, {{first_name|there}}! Order groceries on WhatsApp and get them same day in Lagos.',
        ],
        [
          2 * 1440,
          'Tip: our weekend deals drop every Friday at 9am. Reply DEALS to get them first.',
        ],
        [
          5 * 1440,
          'Here’s ₦1,000 off your first order over ₦15,000 with code WELCOME1K. Happy shopping!',
        ],
      ],
    },
    {
      name: 'Re-order reminder',
      trigger: 'order_paid',
      ch: wa ?? sms,
      active: false,
      steps: [
        [
          14 * 1440,
          'Hi {{first_name|there}}, running low on anything? Reply with your list and we’ll deliver today.',
        ],
      ],
    },
  ];
  for (const d of drips) {
    if (!d.ch) continue;
    const [sid] = await knex('drip_sequences').insert({
      public_id: newPublicId(),
      workspace_id: ws.id,
      name: d.name,
      trigger: d.trigger,
      channel_type: d.ch.type,
      channel_id: d.ch.id,
      stop_on_reply: true,
      active: d.active,
    });
    for (const [i, [delay, body]] of d.steps.entries())
      await knex('drip_steps').insert({
        workspace_id: ws.id,
        sequence_id: sid,
        position: i,
        delay_minutes: delay,
        body: d.ch.type === 'whatsapp' ? null : body,
        template_id: d.ch.type === 'whatsapp' ? (templates[0]?.id ?? null) : null,
        template_vars: JSON.stringify(d.ch.type === 'whatsapp' ? ['{{first_name}}'] : []),
      });
    if (d.active)
      for (const c of contacts.slice(0, 24)) {
        const step = Math.floor(r() * 4);
        const status = step >= 3 ? 'completed' : r() < 0.12 ? 'stopped' : 'active';
        await knex('drip_enrollments').insert({
          workspace_id: ws.id,
          sequence_id: sid,
          contact_id: c.id,
          step: Math.min(step, 3),
          status,
          stop_reason: status === 'stopped' ? 'Replied' : null,
          next_run_at: status === 'active' ? new Date(Date.now() + (1 + r() * 4) * DAY) : null,
          last_sent_at: step ? ago(Math.floor(r() * 5)) : null,
        });
      }
  }
  log(`  campaigns: ${n} broadcasts and ${drips.length} drips for ${ws.name}`);
  return n;
}

// ---------------------------------------------------------------- reviews
const REVIEW_TEXT = {
  5: [
    'Fast, friendly and fair price. Booked online in a minute and they showed up on time.',
    'Absolutely brilliant service. Explained everything and cleaned up after.',
    'The assistant answered at 10pm and had someone booked for the next morning. Impressed!',
    'Professional from start to finish. Highly recommend.',
    'Best experience I’ve had. Will definitely use again.',
  ],
  4: [
    'Great work, just a little late arriving, but they texted ahead.',
    'Very good overall. Price was what they quoted.',
  ],
  3: ['Job got done but I had to reschedule once. Communication could be better.'],
  2: ['Took two visits to fix. Friendly staff though.'],
};
const NAMES = [
  'Jordan Miles',
  'Priya Nair',
  'Marcus Bell',
  'Elena Ruiz',
  'Tom Becker',
  'Aisha Khan',
  'Grace Liu',
  'Daniel Ortiz',
  'Hannah Cole',
  'Sam Patel',
  'Olivia Grant',
  'Chris Young',
  'Megan Shaw',
  'Leo Fischer',
  'Nina Park',
  'Ben Carter',
  'Zara Ahmed',
  'Ryan Moore',
];

async function seedReviews(knex, ws, links, log) {
  if (await knex('reviews').where({ workspace_id: ws.id }).first('id')) return;
  const r = rng(ws.id * 3301);
  await mergeSettings(knex, ws, {
    reviews: {
      enabled: true,
      links,
      afterOrder: true,
      afterBooking: true,
      delayHours: 3,
      channel: 'auto',
      message:
        'Hi {{first_name}}, thanks for choosing {{business}}! Would you share a quick review? It really helps us: {{link}}',
      privateFeedback: true,
    },
  });
  const contacts = await knex('contacts')
    .where({ workspace_id: ws.id })
    .whereNull('deleted_at')
    .limit(40)
    .select('id', 'name');
  const bookings = await knex('bookings')
    .where({ workspace_id: ws.id, status: 'completed' })
    .whereNotNull('contact_id')
    .limit(30)
    .select('id', 'contact_id', 'starts_at');
  const sites = Object.entries(links)
    .filter(([, u]) => u)
    .map(([k]) => k);
  // Requests after completed appointments.
  const reqs = [];
  for (const [i, b] of bookings.entries()) {
    const sent = new Date(new Date(b.starts_at).getTime() + 3 * 3600_000);
    if (sent > new Date()) continue;
    const opened = r() < 0.62;
    const clicked = opened && r() < 0.7;
    const [id] = await knex('review_requests').insert({
      public_id: newPublicId(),
      workspace_id: ws.id,
      contact_id: b.contact_id,
      booking_id: b.id,
      channel: i % 3 ? 'sms' : 'email',
      token: token(),
      status: clicked ? 'clicked' : opened ? 'opened' : 'sent',
      send_at: sent,
      sent_at: sent,
      opened_at: opened ? new Date(sent.getTime() + 40 * 60_000) : null,
      clicked_at: clicked ? new Date(sent.getTime() + 42 * 60_000) : null,
      clicked_site: clicked ? sites[Math.floor(r() * sites.length)] : null,
    });
    reqs.push({ id, contact_id: b.contact_id, clicked, sent });
  }
  // A couple waiting to go out.
  for (const b of bookings.slice(0, 2))
    await knex('review_requests').insert({
      public_id: newPublicId(),
      workspace_id: ws.id,
      contact_id: b.contact_id,
      channel: 'sms',
      token: token(),
      status: 'scheduled',
      send_at: new Date(Date.now() + 2 * 3600_000),
    });
  // Public reviews (mostly from people who clicked) + a little private feedback.
  let n = 0;
  for (let i = 0; i < 18; i++) {
    const rating = r() < 0.72 ? 5 : r() < 0.7 ? 4 : r() < 0.6 ? 3 : 2;
    const pool = REVIEW_TEXT[rating];
    const posted = ago(Math.floor(r() * 75), Math.floor(r() * 12));
    const replied = posted < ago(5) && r() < 0.55;
    await knex('reviews').insert({
      public_id: newPublicId(),
      workspace_id: ws.id,
      source: sites[i % sites.length] ?? 'google',
      author: NAMES[(i + ws.id) % NAMES.length],
      rating,
      body: pool[i % pool.length],
      posted_at: posted,
      reply_draft: replied
        ? `Thank you, ${NAMES[(i + ws.id) % NAMES.length].split(' ')[0]}! We really appreciate you taking the time. See you next time at ${ws.name}.`
        : null,
      replied_at: replied ? new Date(posted.getTime() + DAY) : null,
    });
    n++;
  }
  for (const [i, q] of reqs
    .filter((x) => !x.clicked)
    .slice(0, 3)
    .entries()) {
    await knex('reviews').insert({
      public_id: newPublicId(),
      workspace_id: ws.id,
      source: 'private',
      request_id: q.id,
      contact_id: q.contact_id,
      author: contacts.find((c) => c.id === q.contact_id)?.name ?? null,
      rating: [3, 2, 4][i],
      body: [
        'The technician was great but the first appointment was moved without much notice.',
        'Waited a long time for a callback about the quote.',
        'All good, but parking instructions would have helped.',
      ][i],
      posted_at: new Date(q.sent.getTime() + 3600_000),
    });
  }
  log(`  reviews: ${n} reviews and ${reqs.length} requests for ${ws.name}`);
}

// ---------------------------------------------------------------- content
const ADAEZE_IMAGES = [
  [
    'Model in an emerald ankara wrap dress on a Lagos rooftop at golden hour',
    'social_post',
    'lifestyle',
    '4:5',
    { headline: 'The Emerald Wrap', sub: 'New in · Made to measure', position: 'bottom' },
  ],
  [
    'Flat lay of folded adire fabrics in indigo with gold accessories',
    'product_shot',
    'studio',
    '1:1',
    null,
  ],
  [
    'Bridal aso-ebi gele and lace set on a mannequin, soft studio light',
    'product_shot',
    'studio',
    '4:5',
    { headline: 'Bridal season', sub: 'Book a fitting', position: 'top' },
  ],
  [
    'Close-up of hand stitching on a beaded lace bodice',
    'social_post',
    'photo',
    '1:1',
    { headline: 'Handmade in Lagos', position: 'center' },
  ],
  [
    'Woman in a tailored ankara blazer walking through a busy market',
    'ad',
    'lifestyle',
    '9:16',
    { headline: '20% off blazers', sub: 'This weekend only', position: 'bottom' },
  ],
  [
    'Rail of colourful kaftans in a bright boutique',
    'flyer',
    'minimal',
    '16:9',
    { headline: 'Kaftan Fridays', sub: 'Order on WhatsApp', position: 'center' },
  ],
];

async function seedContent(knex, ws, log) {
  if (await knex('content_items').where({ workspace_id: ws.id }).first('id')) return;
  const user = await owner(knex, ws);
  ws = await mergeSettings(knex, ws, {
    brandKit: {
      colors: ['#0f766e', '#1f2937', '#d4a017'],
      font: 'serif',
      tone: 'luxury',
      applyLogo: false,
      logoPosition: 'top-right',
      tagline: 'Made to measure in Lagos',
    },
  });
  const { generateImages } = await import('../../modules/content/images.js');
  const { generateCopy } = await import('../../modules/content/copy.js');
  const { generateMonth } = await import('../../modules/content/calendar.js');
  const items = [];
  for (const [prompt, preset, style, format, overlay] of ADAEZE_IMAGES) {
    const out = await generateImages(ws, user, { prompt, preset, style, format, overlay, n: 1 });
    items.push(...out);
  }
  await knex('content_items').where({ id: items[0].id }).update({ favourite: true });
  for (const [kind, language, topic] of [
    ['caption', 'en', 'Our new emerald ankara wrap dress, made to measure, ready in 7 days'],
    ['caption', 'pcm', 'Bridal aso-ebi sets, book fitting this week'],
    ['ad_copy', 'en', 'Weekend sale: 20% off all tailored blazers'],
    ['promo_message', 'yo', 'Free delivery in Lagos on orders over ₦50,000'],
  ])
    await generateCopy(ws, user, { kind, language, topic, n: 1 });
  const now = new Date();
  const month = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
  const posts = await generateMonth(ws, user, {
    month,
    platforms: ['instagram', 'whatsapp_status'],
    weekdays: [1, 3, 5],
    language: 'en',
    time: '11:00',
  });
  // Attach images to some posts and mark earlier ones as posted.
  for (const [i, p] of posts.entries()) {
    const past = String(p.date).slice(0, 10) < now.toISOString().slice(0, 10);
    await knex('content_posts')
      .where({ id: p.id })
      .update({
        image_id: i % 2 === 0 ? items[i % items.length].id : null,
        status: past ? 'published' : i % 3 === 0 ? 'ready' : 'draft',
      });
  }
  log(
    `  content: ${items.length} images, 4 copy items, ${posts.length} planned posts for ${ws.name}`,
  );
}

async function seedBio(knex, ws, page) {
  if (await knex('bio_pages').where({ workspace_id: ws.id }).first('id')) return;
  await knex('bio_pages').insert({
    public_id: newPublicId(),
    workspace_id: ws.id,
    slug: ws.slug,
    title: ws.name,
    bio: page.bio,
    theme: JSON.stringify(page.theme),
    actions: JSON.stringify({ whatsapp: true, booking: true, shop: true, call: false, chat: true }),
    links: JSON.stringify(page.links),
    published: true,
    views: page.views,
    clicks: JSON.stringify(page.clicks),
  });
}

export async function seedGrowth(knex, { log = () => {} } = {}) {
  const by = async (slug) => knex('workspaces').where({ slug }).whereNull('deleted_at').first();
  const gb = await by('greenbasket-supermarket');
  if (gb) await seedCampaigns(knex, gb, log);
  const summit = await by('summit-air-heating-cooling');
  if (summit)
    await seedReviews(
      knex,
      summit,
      { google: 'https://g.page/r/summit-air-demo/review', facebook: '', trustpilot: '' },
      log,
    );
  const harbor = await by('harbor-family-dental');
  if (harbor)
    await seedReviews(
      knex,
      harbor,
      {
        google: 'https://g.page/r/harbor-dental-demo/review',
        facebook: 'https://facebook.example/harborfamilydental/reviews',
        trustpilot: '',
      },
      log,
    );
  const adaeze = await by('adaeze-couture');
  if (adaeze) {
    await seedContent(knex, adaeze, log);
    await seedBio(knex, adaeze, {
      bio: 'Made-to-measure ankara, adire and bridal wear. Lekki, Lagos. Fittings by appointment.',
      theme: { color: '#0f766e', style: 'solid', dark: false },
      links: [
        { id: 'lookbook1', label: 'Bridal lookbook 2026', url: 'https://adaeze.example/bridal' },
        { id: 'sizing01', label: 'How to measure yourself', url: 'https://adaeze.example/sizing' },
      ],
      views: 1284,
      clicks: { whatsapp: 212, shop: 148, booking: 57, lookbook1: 96, sizing01: 41 },
    });
  }
  const iya = await by('iya-bisis-kitchen');
  if (iya)
    await seedBio(knex, iya, {
      bio: 'Home-style Nigerian food, small chops & party trays in Surulere. Order by 6pm for next-day delivery.',
      theme: { color: '#c2410c', style: 'soft', dark: false },
      links: [
        { id: 'menu2026', label: 'Party tray menu (PDF)', url: 'https://iyabisi.example/menu' },
      ],
      views: 742,
      clicks: { whatsapp: 188, shop: 120, menu2026: 64 },
    });
}
