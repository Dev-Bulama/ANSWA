/**
 * Phase 4 demo data per showcase business: contacts (Nigerian or US names,
 * fictional +234 / +1 555 numbers, @mail.example emails), multi-turn
 * conversations across channels in every inbox state, notes with @mentions,
 * tags, custom fields, consents, a sales pipeline with deals, tasks, saved
 * replies, routing rules, a webhook with delivery history and a demo Google
 * Sheets connection. Deterministic and idempotent (skips workspaces with tags).
 */
import { newPublicId } from '../../lib/ids.js';
import { encrypt } from '../../lib/crypto.js';
import { DEFAULT_STAGES } from '../../modules/crm/pipeline.js';

const NG_FIRST = [
  'Adaobi',
  'Chinedu',
  'Folake',
  'Ifeanyi',
  'Kemi',
  'Bola',
  'Emeka',
  'Zainab',
  'Tolu',
  'Uche',
  'Halima',
  'Segun',
  'Amaka',
  'Ibrahim',
  'Funmi',
  'Obinna',
  'Yetunde',
  'Musa',
  'Ngozi',
  'Tobi',
  'Aisha',
  'Femi',
  'Chioma',
  'Kunle',
  'Blessing',
  'Dayo',
  'Hauwa',
  'Nnamdi',
  'Ronke',
  'Gbenga',
  'Ifeoma',
  'Sadiq',
  'Bimpe',
  'Ikechukwu',
  'Lola',
  'Abubakar',
];
const NG_LAST = [
  'Okafor',
  'Adeyemi',
  'Bello',
  'Eze',
  'Ogunleye',
  'Ibrahim',
  'Nwosu',
  'Balogun',
  'Okonkwo',
  'Afolabi',
  'Abubakar',
  'Chukwu',
  'Olawale',
  'Mohammed',
  'Okeke',
  'Adebayo',
  'Uzor',
  'Lawal',
  'Onyeka',
  'Akande',
];
const US_FIRST = [
  'Jordan',
  'Ashley',
  'Marcus',
  'Brittany',
  'Tyler',
  'Kayla',
  'Daniel',
  'Megan',
  'Andre',
  'Jasmine',
  'Kevin',
  'Rachel',
  'Luis',
  'Amanda',
  'Brandon',
  'Nicole',
  'Carlos',
  'Heather',
  'Derek',
  'Tiffany',
  'Ryan',
  'Lauren',
  'Trevor',
  'Monica',
];
const US_LAST = [
  'Johnson',
  'Williams',
  'Garcia',
  'Martinez',
  'Davis',
  'Rodriguez',
  'Wilson',
  'Anderson',
  'Thomas',
  'Taylor',
  'Moore',
  'Jackson',
  'Lee',
  'Harris',
  'Clark',
  'Lewis',
  'Walker',
  'Hall',
  'Young',
  'King',
];

/** Per business: cities, channels, tags, fields, saved replies, deal names, and conversation scripts. */
const BIZ = {
  'iya-bisis-kitchen': {
    country: 'NG',
    contacts: 96,
    conversations: 64,
    cities: ['Surulere', 'Yaba', 'Ikeja', 'Lekki', 'Gbagada', 'Ikoyi'],
    channels: ['whatsapp', 'whatsapp', 'whatsapp', 'web', 'sms'],
    tags: [
      ['Regular', 'green'],
      ['Party order', 'violet'],
      ['Corporate', 'blue'],
      ['Complaint', 'red'],
      ['Lekki', 'amber'],
    ],
    fields: [
      ['allergies', 'Allergies', 'text', []],
      [
        'favourite_dish',
        'Favourite dish',
        'select',
        ['Jollof & chicken', 'Pounded yam & egusi', 'Pepper soup', 'Fried rice'],
      ],
    ],
    canned: [
      [
        'delivery',
        'Delivery fees',
        'Delivery: Surulere & Yaba ₦1,500 · Ikeja ₦2,000 · Lekki & VI ₦2,500. We deliver 10am–10pm daily.',
      ],
      [
        'bank',
        'Bank details',
        'Please pay to Iya Bisi’s Kitchen, GTBank 0123456789 (demo account), and send your receipt here.',
      ],
      [
        'party',
        'Party trays',
        'Small chops for 50 guests ₦85,000 · Jollof tray for 50 ₦120,000. We need 48 hours’ notice.',
      ],
      ['thanks', 'Thank you', 'Thank you for ordering from Iya Bisi’s Kitchen! Enjoy your meal 🙏'],
    ],
    deals: [
      ['Wedding catering, 200 guests', 1_450_000],
      ['Office lunch, weekly contract', 380_000],
      ['Birthday party small chops', 85_000],
      ['Church harvest, 300 plates', 1_050_000],
      ['Naming ceremony jollof trays', 240_000],
      ['Corporate end-of-year party', 2_100_000],
      ['Weekend family pack subscription', 64_000],
    ],
    scripts: [
      [
        ['c', 'Good afternoon, una dey deliver to Ikeja today?'],
        ['b', 'Good afternoon! Yes, we deliver to Ikeja for ₦2,000 and it takes about an hour.'],
        ['c', 'Ok. 2 jollof and chicken, 1 pounded yam and egusi'],
        [
          'b',
          '2 × Jollof Rice & Chicken (₦7,000) + 1 × Pounded Yam & Egusi (₦4,500) = ₦11,500, plus ₦2,000 delivery. Shall I send a payment link?',
        ],
        ['c', 'Yes please'],
      ],
      [
        ['c', 'How much is small chops for 50 people?'],
        ['b', 'Our small chops party tray for 50 guests is ₦85,000 and needs 48 hours’ notice.'],
        ['c', 'Can I speak to someone to confirm for Saturday?'],
        ['s', 'I’ve let the team know. Someone will reply right here shortly.'],
        ['a', 'Hello! This is Tunde. Saturday is available. What time is the party and where?'],
        ['c', 'Gbagada, 4pm'],
      ],
      [
        ['c', 'My food came cold and the plantain was missing'],
        [
          'b',
          'I’m really sorry about that. I’m bringing in a member of our team to put this right.',
        ],
        [
          'a',
          'So sorry about this! We’ll send the plantain and a free drink right away. Can you confirm your address?',
        ],
      ],
      [
        ['c', 'Una open for Sunday?'],
        ['b', 'Yes, we’re open on Sundays from 12pm to 9pm.'],
      ],
      [
        ['c', 'Do you have pepper soup today?'],
        ['b', 'Yes! Goat meat pepper soup is ₦4,000 and catfish pepper soup is ₦5,500.'],
        ['c', 'Catfish 2 portions to Yaba'],
        [
          'b',
          '2 × Catfish Pepper Soup = ₦11,000 plus ₦1,500 delivery to Yaba. I’ll send a payment link now.',
        ],
      ],
      [
        ['c', 'We need lunch for 40 staff every Friday. Can you do a monthly price?'],
        [
          'b',
          'That sounds great! A member of our team will put together a corporate offer for you.',
        ],
        [
          'a',
          'Hi, Bisi here. Happy to! I’ll send a proposal by email today. What’s the best email?',
        ],
        ['c', 'procurement@company.example'],
      ],
    ],
  },
  'greenbasket-supermarket': {
    country: 'NG',
    contacts: 110,
    conversations: 70,
    cities: ['Wuse 2', 'Maitama', 'Garki', 'Jabi', 'Gwarinpa', 'Asokoro'],
    channels: ['whatsapp', 'whatsapp', 'web', 'web', 'sms'],
    tags: [
      ['Wholesale', 'green'],
      ['Loyalty', 'violet'],
      ['Same-day', 'blue'],
      ['Restaurant', 'amber'],
    ],
    fields: [
      ['loyalty_card', 'Loyalty card no.', 'text', []],
      [
        'delivery_area',
        'Delivery area',
        'select',
        ['Wuse', 'Maitama', 'Garki', 'Jabi', 'Gwarinpa'],
      ],
    ],
    canned: [
      [
        'delivery',
        'Delivery fees',
        'Same-day delivery in Wuse, Maitama and Garki is ₦1,500 (free over ₦50,000). Order before 2pm.',
      ],
      ['hours', 'Opening hours', 'We’re open 8am–9pm Monday to Saturday and 12pm–7pm on Sunday.'],
      ['stock', 'Checking stock', 'Let me check the shelf for you and come right back 🙏'],
    ],
    deals: [
      ['Restaurant weekly supply', 950_000],
      ['Hotel monthly groceries', 3_200_000],
      ['Office pantry restock', 180_000],
      ['School canteen contract', 2_400_000],
      ['Wholesale rice, 40 bags', 1_920_000],
    ],
    scripts: [
      [
        ['c', 'Do you have Golden Penny semovita 5kg?'],
        ['b', 'Yes, Golden Penny Semovita 5kg is in stock at ₦8,900.'],
        ['c', 'Ok I want 3 and 2 crates of eggs'],
        [
          'b',
          '3 × Semovita 5kg (₦26,700) + 2 crates of eggs (₦9,800) = ₦36,500, plus ₦1,500 delivery. Shall I send a payment link?',
        ],
      ],
      [
        ['c', 'I want to buy 40 bags of rice for my restaurant. Do you give wholesale price?'],
        ['b', 'Thanks! Wholesale orders get special pricing. I’m bringing in our sales team.'],
        [
          'a',
          'Hello, this is Chiamaka. For 40 bags we can do ₦48,000 per bag delivered. Shall I prepare an invoice?',
        ],
      ],
      [
        ['c', 'What time do you close today?'],
        ['b', 'We’re open until 9pm today.'],
      ],
      [
        ['c', 'The milk I bought yesterday is expired!!'],
        ['b', 'I’m really sorry about that. I’m bringing in a member of our team to sort it out.'],
        [
          'a',
          'Very sorry! Please bring it in or we’ll pick it up and refund you today. Which do you prefer?',
        ],
      ],
    ],
  },
  'adaeze-couture': {
    country: 'NG',
    contacts: 54,
    conversations: 34,
    cities: ['GRA Phase 2', 'Trans Amadi', 'Rumuokoro', 'Old GRA'],
    channels: ['whatsapp', 'whatsapp', 'web'],
    tags: [
      ['Bride', 'pink'],
      ['Aso-ebi group', 'violet'],
      ['VIP', 'amber'],
    ],
    fields: [
      ['dress_size', 'Dress size', 'select', ['6', '8', '10', '12', '14', '16', '18']],
      ['event_date', 'Event date', 'date', []],
    ],
    canned: [
      [
        'fitting',
        'Book a fitting',
        'Fittings are Tuesday to Saturday, 10am–5pm at our GRA studio. Which day suits you?',
      ],
      [
        'asoebi',
        'Aso-ebi pricing',
        'Aso-ebi sewing starts from ₦45,000 per outfit; group discounts from 10 people.',
      ],
    ],
    deals: [
      ['Bridal gown + 2 reception dresses', 1_250_000],
      ['Aso-ebi for 25 bridesmaids', 1_875_000],
      ['Owambe outfit, custom', 180_000],
    ],
    scripts: [
      [
        ['c', 'Hello, how much to sew aso-ebi for 20 people?'],
        [
          'b',
          'Aso-ebi sewing starts from ₦45,000 per outfit, with group discounts from 10 people.',
        ],
        ['c', 'Can I book a fitting for the bride?'],
        ['a', 'Of course! This is Adaeze. Saturday at 11am works?'],
      ],
      [
        ['c', 'Do you make bridal gowns?'],
        ['b', 'Yes! Custom bridal gowns start from ₦650,000 and take 8–10 weeks.'],
      ],
    ],
  },
  'prime-realty-ng': {
    country: 'NG',
    contacts: 72,
    conversations: 46,
    cities: ['Lekki Phase 1', 'Ikoyi', 'Victoria Island', 'Ajah', 'Chevron'],
    channels: ['whatsapp', 'web', 'web', 'sms'],
    tags: [
      ['Buyer', 'green'],
      ['Tenant', 'blue'],
      ['Investor', 'violet'],
      ['Diaspora', 'amber'],
    ],
    fields: [
      ['budget', 'Budget (₦m/yr)', 'number', []],
      ['bedrooms', 'Bedrooms', 'select', ['1', '2', '3', '4', '5+']],
    ],
    canned: [
      [
        'inspection',
        'Book inspection',
        'Inspections run Monday to Saturday, 10am–4pm. Please share a day and time that suits you.',
      ],
      ['fees', 'Agency fees', 'Agency fee is 10% and legal fee 10% of the first year’s rent.'],
    ],
    deals: [
      ['3-bed flat, Lekki Phase 1 (rent)', 7_500_000],
      ['4-bed terrace, Ikoyi (sale)', 185_000_000],
      ['2-bed, Chevron (rent)', 4_200_000],
      ['Land, Ibeju-Lekki 600sqm', 22_000_000],
      ['Short-let management, VI', 3_600_000],
    ],
    scripts: [
      [
        ['c', 'Any 2-bedroom flats in Lekki Phase 1 under ₦6m a year?'],
        [
          'b',
          'We have two 2-bedroom flats in Lekki Phase 1 at ₦5.5m per year. Would you like to book an inspection?',
        ],
        ['c', 'Yes, Saturday morning'],
        ['a', 'Hi, Kemi here. Saturday 10am is confirmed. I’ll share the address shortly.'],
      ],
      [
        ['c', 'I’m in London and want to buy a house in Ikoyi. Can we do a video call?'],
        ['b', 'Absolutely. I’m bringing in one of our agents to arrange a video viewing.'],
        ['a', 'Hello! Femi here. Happy to. Does Thursday 5pm Lagos time work for you?'],
      ],
    ],
  },
  'summit-air-heating-cooling': {
    country: 'US',
    contacts: 84,
    conversations: 52,
    cities: ['Dallas', 'Plano', 'Irving', 'Garland', 'Frisco', 'Richardson'],
    channels: ['web', 'web', 'sms', 'sms', 'voice'],
    tags: [
      ['Maintenance plan', 'green'],
      ['Emergency', 'red'],
      ['Commercial', 'blue'],
      ['Warranty', 'amber'],
    ],
    fields: [
      ['system_age', 'System age (years)', 'number', []],
      ['unit_brand', 'Unit brand', 'text', []],
    ],
    canned: [
      [
        'diag',
        'Diagnostic fee',
        'Our diagnostic visit is $89, waived if you go ahead with the repair.',
      ],
      [
        'plan',
        'Maintenance plan',
        'The Comfort Club plan is $179/year: two tune-ups, priority service and 15% off repairs.',
      ],
    ],
    deals: [
      ['New 3-ton AC system install', 8_900_00],
      ['Commercial rooftop unit service', 4_200_00],
      ['Furnace replacement', 5_600_00],
      ['Comfort Club annual plan', 179_00],
      ['Duct cleaning, 2-story home', 649_00],
    ],
    scripts: [
      [
        ['c', 'My AC is blowing warm air and it’s 98 degrees'],
        [
          'b',
          'Sorry about that! We offer same-day emergency service. The diagnostic fee is $89, waived if you go ahead with the repair. Want a technician out today?',
        ],
        ['c', 'Yes please, Plano'],
        ['a', 'Hi, Jessica here. Darnell can be there between 2 and 4pm. Does that work?'],
      ],
      [
        ['c', 'How much is a new AC unit for a 2,000 sq ft house?'],
        [
          'b',
          'Most 2,000 sq ft homes need a 3–4 ton system; installed prices start around $7,500. We give free in-home estimates.',
        ],
        ['c', 'Can someone come Monday?'],
      ],
      [
        ['c', 'Do you service Frisco?'],
        ['b', 'Yes, Frisco is in our service area.'],
      ],
    ],
  },
  'harbor-family-dental': {
    country: 'US',
    contacts: 66,
    conversations: 40,
    cities: ['Tampa', 'Brandon', 'Riverview', 'Clearwater', 'Westchase'],
    channels: ['web', 'sms', 'sms', 'voice'],
    tags: [
      ['New patient', 'green'],
      ['Insurance: Delta', 'blue'],
      ['Recall due', 'amber'],
      ['Family', 'violet'],
    ],
    fields: [
      ['insurance', 'Insurance carrier', 'text', []],
      ['preferred_dentist', 'Preferred dentist', 'select', ['Dr. Chen', 'Dr. Patel']],
    ],
    canned: [
      ['hours', 'Office hours', 'We’re open Monday–Thursday 8am–5pm and Friday 8am–1pm.'],
      [
        'newpatient',
        'New patient',
        'Welcome! New patient visits include an exam, X-rays and cleaning. Please bring your insurance card and photo ID.',
      ],
    ],
    deals: [
      ['Invisalign treatment', 5_200_00],
      ['Family cleaning plan (4)', 1_100_00],
      ['Crown and implant consult', 3_800_00],
    ],
    scripts: [
      [
        ['c', 'Do you take Delta Dental?'],
        ['b', 'Yes, we’re in network with Delta Dental PPO. Would you like to book a cleaning?'],
        ['c', 'Yes, next Tuesday morning'],
        ['a', 'Hi, this is Maria. Tuesday at 9:30am is open. Shall I book it?'],
      ],
      [
        ['c', 'How much is a cleaning without insurance?'],
        ['b', 'A new-patient exam, X-rays and cleaning is $189 without insurance.'],
      ],
    ],
  },
};

function rng(seed) {
  let s = seed;
  return () => {
    s = (s * 1103515245 + 12345) % 2147483648;
    return s / 2147483648;
  };
}

export async function seedCrm(knex, { log = () => {} } = {}) {
  const totals = { contacts: 0, conversations: 0, deals: 0 };
  for (const [slug, biz] of Object.entries(BIZ)) {
    const ws = await knex('workspaces').where({ slug }).first();
    if (!ws || (await knex('tags').where({ workspace_id: ws.id }).first('id'))) continue;
    const r = rng(ws.id * 7919);
    const pick = (arr) => arr[Math.floor(r() * arr.length)];
    const ago = (days) => new Date(Date.now() - days * 86400_000);
    const members = await knex('workspace_members as wm')
      .join('users as u', 'u.id', 'wm.user_id')
      .where('wm.workspace_id', ws.id)
      .whereIn('wm.role', ['owner', 'admin', 'agent'])
      .select('u.id', 'u.public_id', 'u.name');
    const bot = await knex('bots').where({ workspace_id: ws.id }).orderBy('id').first();
    const ng = biz.country === 'NG';

    // Tags, fields, saved replies, routing rules.
    const tagIds = [];
    for (const [name, color] of biz.tags) {
      const [id] = await knex('tags').insert({
        public_id: newPublicId(),
        workspace_id: ws.id,
        name,
        color,
      });
      tagIds.push(id);
    }
    for (const [i, [key, label, type, options]] of biz.fields.entries())
      await knex('contact_fields').insert({
        public_id: newPublicId(),
        workspace_id: ws.id,
        key,
        label,
        type,
        options: JSON.stringify(options),
        sort: i,
      });
    for (const [shortcut, title, body] of biz.canned)
      await knex('canned_responses').insert({
        public_id: newPublicId(),
        workspace_id: ws.id,
        shortcut,
        title,
        body,
        uses: Math.floor(r() * 40),
        created_by: members[0]?.id,
      });
    const settings =
      typeof ws.settings === 'string' ? JSON.parse(ws.settings) : (ws.settings ?? {});
    settings.inbox = {
      assignment: slug === 'greenbasket-supermarket' ? 'round_robin' : 'manual',
      handoffKeywords: ng
        ? ['refund', 'wholesale', 'complaint']
        : ['refund', 'emergency', 'complaint'],
      handoffOnNegativeSentiment: true,
      handoffOnLowConfidence: true,
      autoCloseHours: 0,
    };
    await knex('workspaces')
      .where({ id: ws.id })
      .update({ settings: JSON.stringify(settings) });

    // Channels (WhatsApp/SMS/voice are demo rows until their phases connect them).
    const channelIds = {};
    for (const type of new Set(biz.channels)) {
      const existing = await knex('channels').where({ workspace_id: ws.id, type }).first('id');
      if (existing) channelIds[type] = existing.id;
      else {
        const [id] = await knex('channels').insert({
          public_id: newPublicId(),
          workspace_id: ws.id,
          type,
          provider: 'demo',
          name: `${type === 'sms' ? 'SMS' : type === 'voice' ? 'Phone' : 'WhatsApp'} (demo)`,
          bot_id: bot?.id ?? null,
          external_id: `demo-${type}-${ws.id}`,
          status: 'pending',
        });
        channelIds[type] = id;
      }
    }

    // Contacts.
    const contacts = [];
    const used = new Set();
    for (let i = 0; i < biz.contacts; i++) {
      const first = pick(ng ? NG_FIRST : US_FIRST);
      const last = pick(ng ? NG_LAST : US_LAST);
      const name = `${first} ${last}`;
      const key = `${first}.${last}`.toLowerCase();
      const email =
        r() < 0.6 && !used.has(key) ? `${key}${i % 7 === 0 ? i : ''}@mail.example` : null;
      used.add(key);
      const phone =
        r() < 0.85
          ? ng
            ? `+23480${3 + (i % 6)}555${String(1000 + i).slice(-4)}`
            : `+1${pick(slug === 'harbor-family-dental' ? ['813', '727'] : ['214', '469', '972'])}5550${String(100 + (i % 100)).slice(-3)}`
          : null;
      const created = ago(Math.floor(r() * 88) + 1);
      const lifecycle = r() < 0.35 ? 'customer' : email || phone ? 'lead' : 'visitor';
      const cf = {};
      const [fKey, , fType, fOpts] = biz.fields[0];
      if (r() < 0.5)
        cf[fKey] =
          fType === 'select'
            ? pick(fOpts)
            : fType === 'number'
              ? Math.floor(r() * 15) + 2
              : fType === 'date'
                ? ago(-Math.floor(r() * 120))
                    .toISOString()
                    .slice(0, 10)
                : pick([
                    'None',
                    'Peanuts',
                    'Shellfish',
                    'Carrier',
                    'Trane',
                    'Delta Dental',
                    'Cigna',
                    'LG-0042',
                  ]);
      const [id] = await knex('contacts').insert({
        public_id: newPublicId(),
        workspace_id: ws.id,
        name,
        email: email ? email.slice(0, 191) : null,
        phone_e164:
          phone &&
          !(await knex('contacts').where({ workspace_id: ws.id, phone_e164: phone }).first('id'))
            ? phone
            : null,
        city: pick(biz.cities),
        country: biz.country,
        company:
          r() < 0.15
            ? pick([
                'Zenith Events',
                'Bluewater Ltd',
                'Crestview Hotels',
                'Northgate Office Park',
                'Sunrise Schools',
              ])
            : null,
        lifecycle,
        custom_fields: JSON.stringify(cf),
        source: pick(['widget', 'widget', 'import', 'manual']),
        owner_user_id: r() < 0.5 ? pick(members).id : null,
        last_seen_at: ago(Math.floor(r() * 30)),
        created_at: created,
      });
      contacts.push({ id, name, created, lifecycle });
      if (r() < 0.45)
        await knex('contact_tags').insert({
          workspace_id: ws.id,
          contact_id: id,
          tag_id: pick(tagIds),
        });
      if (phone && r() < 0.4)
        await knex('consents').insert({
          workspace_id: ws.id,
          contact_id: id,
          channel: ng ? 'whatsapp' : 'sms',
          purpose: 'marketing',
          status: r() < 0.9 ? 'granted' : 'revoked',
          source: pick(['Website pre-chat form', 'In-store sign-up', 'Replied YES']),
          wording: ng
            ? 'Yes, send me offers on WhatsApp. Reply STOP to opt out.'
            : 'Yes, text me offers. Reply STOP to opt out.',
          created_at: created,
        });
      await knex('activities').insert({
        workspace_id: ws.id,
        contact_id: id,
        type: 'contact_created',
        summary: 'Contact created from website chat',
        created_at: created,
      });
    }
    totals.contacts += contacts.length;

    // Conversations in every state.
    for (let i = 0; i < biz.conversations; i++) {
      const c = contacts[i % contacts.length];
      const type = pick(biz.channels);
      const script = biz.scripts[i % biz.scripts.length];
      const start = new Date(Date.now() - (i < 10 ? r() * 2 : 2 + r() * 60) * 86400_000);
      const roll = r();
      const status =
        i < 6
          ? 'open'
          : roll < 0.62
            ? 'closed'
            : roll < 0.84
              ? 'open'
              : roll < 0.94
                ? 'pending'
                : 'snoozed';
      const hasAgent = script.some(([f]) => f === 'a');
      const handoff = script.some(([f]) => f === 's')
        ? 'asked'
        : hasAgent
          ? pick(['high_value', 'sentiment', 'manual'])
          : null;
      const assignee = hasAgent || r() < 0.3 ? pick(members) : null;
      const lastFromContact = script.at(-1)[0] === 'c';
      const end = new Date(start.getTime() + script.length * 90_000);
      const [convId] = await knex('conversations').insert({
        public_id: newPublicId(),
        workspace_id: ws.id,
        channel_id: channelIds[type] ?? channelIds.web ?? Object.values(channelIds)[0],
        contact_id: c.id,
        bot_id: bot?.id ?? null,
        status,
        assigned_user_id: assignee?.id ?? null,
        bot_paused: Boolean(hasAgent && status !== 'closed'),
        handoff_reason: status !== 'closed' ? handoff : null,
        unread: status !== 'closed' && lastFromContact ? 1 + Math.floor(r() * 2) : 0,
        rating: status === 'closed' && r() < 0.4 ? pick([5, 5, 4, 5, 3, 5, 2, 4]) : null,
        priority: handoff === 'high_value' && status !== 'closed' ? 'high' : 'normal',
        snoozed_until:
          status === 'snoozed' ? new Date(Date.now() + (1 + r() * 48) * 3600_000) : null,
        last_message_at: end,
        last_inbound_at: end,
        first_response_at: hasAgent ? new Date(start.getTime() + 4 * 60_000) : null,
        closed_at: status === 'closed' ? end : null,
        contact_last_read_at: r() < 0.6 ? end : null,
        created_at: start,
      });
      // Ratings carry their time; low ones a comment (D-140).
      await knex('conversations')
        .where({ id: convId })
        .whereNotNull('rating')
        .update({
          rating_at: end,
          rating_comment: knex.raw(
            "IF(rating <= 2, 'Took too long to get a delivery date for my order.', NULL)",
          ),
        });
      if (!channelIds.web && type === 'web') continue;
      for (const [j, [from, text]] of script.entries()) {
        const at = new Date(start.getTime() + j * 90_000);
        const agent = from === 'a' ? (assignee ?? pick(members)) : null;
        await knex('messages').insert({
          public_id: newPublicId(),
          workspace_id: ws.id,
          conversation_id: convId,
          direction: from === 'c' ? 'in' : 'out',
          sender: { c: 'contact', b: 'bot', a: 'agent', s: 'system' }[from],
          sender_user_id: agent?.id ?? null,
          body: text,
          payload: agent ? JSON.stringify({ agentName: agent.name.split(' ')[0] }) : null,
          ai_confidence: from === 'b' ? Math.round((0.55 + r() * 0.4) * 100) / 100 : null,
          created_at: at,
        });
      }
      if (assignee && i % 5 === 0 && members.length > 1) {
        const other = members.find((m) => m.id !== assignee.id) ?? assignee;
        await knex('messages').insert({
          public_id: newPublicId(),
          workspace_id: ws.id,
          conversation_id: convId,
          direction: 'out',
          sender: 'agent',
          sender_user_id: assignee.id,
          type: 'note',
          body: `@[${other.name}](${other.public_id}) can you follow up on this one tomorrow?`,
          mentions: JSON.stringify([{ id: other.public_id, name: other.name }]),
          created_at: end,
        });
      }
      if (handoff)
        await knex('handoffs').insert({
          workspace_id: ws.id,
          conversation_id: convId,
          reason: handoff,
          resolved_at: status === 'closed' ? end : null,
          created_at: start,
        });
      if (i % 4 === 0)
        await knex('conversation_tags')
          .insert({ workspace_id: ws.id, conversation_id: convId, tag_id: pick(tagIds) })
          .onConflict()
          .ignore();
      await knex('activities').insert({
        workspace_id: ws.id,
        contact_id: c.id,
        type: status === 'closed' ? 'conversation_closed' : 'handoff',
        summary: status === 'closed' ? 'Conversation closed' : 'Handed to the team',
        created_at: end,
      });
    }
    totals.conversations += biz.conversations;

    // Pipeline + deals.
    const [pid] = await knex('pipelines').insert({
      public_id: newPublicId(),
      workspace_id: ws.id,
      name: ng ? 'Sales' : 'Jobs & sales',
      is_default: true,
    });
    const stages = [];
    for (const [i, s] of DEFAULT_STAGES.entries()) {
      const [sid] = await knex('pipeline_stages').insert({
        public_id: newPublicId(),
        workspace_id: ws.id,
        pipeline_id: pid,
        sort: i,
        ...s,
      });
      stages.push({ id: sid, ...s });
    }
    const dealCount = Math.min(22, biz.deals.length * 3);
    for (let i = 0; i < dealCount; i++) {
      const [title, value] = biz.deals[i % biz.deals.length];
      const stage = stages[i < 4 ? i % 3 : Math.floor(r() * stages.length)];
      const c = contacts[(i * 7) % contacts.length];
      const variant = i >= biz.deals.length ? ` (${c.name.split(' ')[1]})` : '';
      const created = ago(Math.floor(r() * 60) + 1);
      const [dealId] = await knex('deals').insert({
        public_id: newPublicId(),
        workspace_id: ws.id,
        pipeline_id: pid,
        stage_id: stage.id,
        contact_id: c.id,
        owner_user_id: pick(members).id,
        title: `${title}${variant}`.slice(0, 160),
        value_minor: Math.round(value * (0.8 + r() * 0.4)) * 100,
        currency: ws.currency,
        position: i,
        expected_close_at: stage.kind === 'open' ? ago(-Math.floor(r() * 30) + 3) : null,
        closed_at: stage.kind === 'open' ? null : ago(Math.floor(r() * 20)),
        created_at: created,
      });
      await knex('activities').insert({
        workspace_id: ws.id,
        contact_id: c.id,
        deal_id: dealId,
        type: 'deal_created',
        summary: `Deal “${title}” created in New lead`,
        created_at: created,
      });
      if (stage.kind === 'won')
        await knex('contacts').where({ id: c.id }).update({ lifecycle: 'customer' });
    }
    totals.deals += dealCount;

    // Tasks: overdue, today, upcoming and done.
    const taskTitles = ng
      ? [
          'Call back about the party order',
          'Send price list on WhatsApp',
          'Confirm delivery address',
          'Follow up on unpaid invoice',
          'Send proposal for weekly contract',
          'Ask for a review after delivery',
        ]
      : [
          'Call back about the estimate',
          'Send financing options',
          'Confirm appointment time',
          'Follow up on quote',
          'Email warranty details',
          'Ask for a Google review',
        ];
    for (let i = 0; i < 10; i++) {
      const due =
        i < 2 ? ago(1 + i) : i < 4 ? new Date(Date.now() + (2 + i) * 3600_000) : ago(-(i - 2));
      await knex('tasks').insert({
        public_id: newPublicId(),
        workspace_id: ws.id,
        title: taskTitles[i % taskTitles.length],
        due_at: due,
        remind_at: i >= 4 && i < 8 ? due : null,
        reminded_at: null,
        completed_at: i >= 8 ? ago(1) : null,
        assignee_id: members[i % members.length].id,
        created_by: members[0].id,
        contact_id: contacts[(i * 11) % contacts.length].id,
      });
    }

    // A webhook with delivery history, and a demo Google Sheet for GreenBasket.
    if (slug === 'iya-bisis-kitchen' || slug === 'summit-air-heating-cooling') {
      const [hookId] = await knex('webhooks').insert({
        public_id: newPublicId(),
        workspace_id: ws.id,
        url: `https://hooks.zapier.example/hooks/catch/${ws.id}482/leads/`,
        description: 'New leads to Zapier → Google Sheets',
        events: JSON.stringify(['lead.captured', 'deal.won']),
        secret_enc: encrypt(`whsec_demo_${ws.id}`),
        last_delivery_at: ago(0.1),
      });
      for (let i = 0; i < 12; i++) {
        const ok = i !== 3 && i !== 7;
        const c = contacts[i * 3];
        await knex('webhook_deliveries').insert({
          public_id: newPublicId(),
          workspace_id: ws.id,
          webhook_id: hookId,
          event: i % 5 === 4 ? 'deal.won' : 'lead.captured',
          payload: JSON.stringify({ event: 'lead.captured', data: { contact: { name: c.name } } }),
          status: ok ? 'succeeded' : i === 7 ? 'failed' : 'succeeded',
          attempts: ok ? 1 : i === 7 ? 6 : 2,
          response_status: ok ? 200 : 502,
          response_body: ok ? '{"status":"success"}' : 'Bad gateway',
          duration_ms: 120 + Math.floor(r() * 400),
          created_at: ago(i * 0.7),
        });
      }
    }
    if (slug === 'greenbasket-supermarket') {
      await knex('integrations').insert({
        workspace_id: ws.id,
        provider: 'google_sheets',
        status: 'connected',
        config: JSON.stringify({
          spreadsheetId: 'demoGreenBasketLeads01',
          sheetName: 'Leads',
          events: ['lead.captured', 'deal.won'],
          title: 'GreenBasket leads (demo sheet)',
          demo: true,
        }),
        credentials_enc: encrypt(JSON.stringify({ demo: true })),
        last_synced_at: ago(0.2),
      });
    }
  }

  // Last seen = latest conversation (or when the contact was created).
  await knex.raw(
    `UPDATE contacts c LEFT JOIN (SELECT contact_id, MAX(last_message_at) m FROM conversations GROUP BY contact_id) x ON x.contact_id = c.id
     SET c.last_seen_at = COALESCE(x.m, c.created_at) WHERE c.deleted_at IS NULL`,
  );
  // Lead scores from the real scoring rules.
  const { scoreContact } = await import('../../modules/crm/scoring.js');
  const ids = await knex('contacts').whereNull('deleted_at').pluck('id');
  for (const id of ids) await scoreContact(id);
  log(
    `CRM & inbox: ${totals.contacts} contacts, ${totals.conversations} conversations, ${totals.deals} deals`,
  );
}
