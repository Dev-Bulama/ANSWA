/**
 * Phase 3 demo data: widget settings per showcase business, install pings,
 * website-chat conversations (with leads, handoffs and ratings) and the
 * homepage demo bot. All people, numbers and domains are fictional.
 * Idempotent: skips workspaces that already have conversations.
 */
import { newPublicId } from '../../lib/ids.js';
import { DEFAULT_WIDGET } from '../../modules/widget/config.js';

const WEEKDAY = (a, b) => [[a, b]];
const BIZ = {
  'iya-bisis-kitchen': {
    description:
      'Home-style Nigerian food in Surulere: jollof, pepper soup and party trays, delivered across Lagos.',
    widget: {
      color: '#c2410c',
      launcherText: 'Order or ask',
      subtitle: 'Replies instantly, 7am–10pm',
      quickReplies: ['See the menu', 'Do you deliver to my area?', 'Party tray prices'],
      whatsappNumber: '+234 803 555 0142',
      phoneNumber: '+234 803 555 0142',
      language: 'auto',
      preChat: { enabled: false },
    },
    installs: [
      ['iyabisiskitchen.ng', 1840],
      ['order.iyabisiskitchen.ng', 312],
    ],
    step: 'done',
  },
  'greenbasket-supermarket': {
    description: 'Neighbourhood supermarket in Wuse 2, Abuja with same-day grocery delivery.',
    widget: {
      color: '#15803d',
      quickReplies: ['Is it in stock?', 'Delivery fees', 'Opening hours'],
      whatsappNumber: '+234 809 555 0177',
      preChat: { enabled: true, name: true, email: false, phone: true, required: false },
      businessHours: {
        enabled: true,
        timezone: 'Africa/Lagos',
        days: {
          mon: WEEKDAY('08:00', '21:00'),
          tue: WEEKDAY('08:00', '21:00'),
          wed: WEEKDAY('08:00', '21:00'),
          thu: WEEKDAY('08:00', '21:00'),
          fri: WEEKDAY('08:00', '21:00'),
          sat: WEEKDAY('09:00', '21:00'),
          sun: WEEKDAY('12:00', '19:00'),
        },
      },
      removeBranding: true,
    },
    installs: [['greenbasket.ng', 960]],
    step: 'done',
  },
  'adaeze-couture': {
    description: 'Bespoke aso-ebi and bridal fashion in Port Harcourt.',
    widget: { color: '#9d174d', quickReplies: ['Book a fitting', 'Aso-ebi prices'] },
    installs: [],
    step: 'brand',
  },
  'prime-realty-ng': {
    description: 'Lagos property agency: Lekki and Ikoyi rentals, sales and short-lets.',
    widget: {
      color: '#1d4ed8',
      quickReplies: ['Available 2-bed flats', 'Book an inspection', 'Agency fees'],
      preChat: { enabled: true, name: true, email: true, phone: true, required: true },
      whatsappNumber: '+234 802 555 0110',
    },
    installs: [['primerealty.ng', 410]],
    step: 'done',
  },
  'summit-air-heating-cooling': {
    description: 'Heating and AC repair in Dallas–Fort Worth with 24/7 emergency service.',
    widget: {
      color: '#0369a1',
      launcherIcon: 'help',
      quickReplies: ['My AC stopped working', 'Book a tune-up', 'Service area'],
      phoneNumber: '+1 214 555 0190',
      language: 'en',
    },
    installs: [['summitairdfw.com', 1220]],
    step: 'done',
  },
  'harbor-family-dental': {
    description: 'Family and cosmetic dentistry in Tampa, Florida.',
    widget: {
      color: '#0d9488',
      quickReplies: ['Book a cleaning', 'Do you take my insurance?', 'New patient forms'],
      phoneNumber: '+1 813 555 0124',
      allowUploads: false,
      businessHours: {
        enabled: true,
        timezone: 'America/New_York',
        days: {
          mon: WEEKDAY('08:00', '17:00'),
          tue: WEEKDAY('08:00', '17:00'),
          wed: WEEKDAY('08:00', '17:00'),
          thu: WEEKDAY('08:00', '17:00'),
          fri: WEEKDAY('08:00', '13:00'),
          sat: [],
          sun: [],
        },
      },
    },
    installs: [],
    step: 'install',
  },
};

// Fictional visitors and chats per business: [name, email, phone, [[from, text], ...], extras]
const CHATS = {
  'iya-bisis-kitchen': [
    [
      'Tunde Bakare',
      null,
      '+2348035550101',
      [
        ['v', 'Do you deliver to Yaba?'],
        ['b', 'Yes! We deliver to Yaba for ₦1,500 and it takes about 45 minutes.'],
        ['v', 'Great, I want 2 plates of jollof and chicken'],
        [
          'b',
          'Lovely choice. 2 × Jollof Rice & Chicken comes to ₦7,000 plus ₦1,500 delivery. Can I take your address?',
        ],
      ],
      { rating: 5 },
    ],
    [
      'Chioma Eze',
      'chioma.eze@mail.example',
      null,
      [
        ['v', 'How much is a party tray of small chops for 50 people?'],
        ['b', 'Our small chops party tray for 50 guests is ₦85,000 and needs 48 hours’ notice.'],
        ['v', 'Can I talk to someone to confirm a date?'],
        ['s', 'I’ve let the team know. Someone will reply right here shortly.'],
      ],
      { handoff: 'asked' },
    ],
    [
      null,
      null,
      null,
      [
        ['v', 'Are you open on Sunday?'],
        ['b', 'Yes, we’re open on Sundays from 12pm to 9pm.'],
      ],
      {},
    ],
    [
      'Ibrahim Musa',
      null,
      '+2348095550133',
      [
        ['v', 'Una get pepper soup?'],
        ['b', 'Yes o! Goat meat pepper soup is ₦4,000 and catfish pepper soup is ₦5,500.'],
      ],
      { rating: 4 },
    ],
  ],
  'greenbasket-supermarket': [
    [
      'Aisha Bello',
      null,
      '+2348065550144',
      [
        ['v', 'Do you have Golden Penny semovita 5kg?'],
        ['b', 'Yes, Golden Penny Semovita 5kg is in stock at ₦8,900.'],
      ],
      { rating: 5 },
    ],
    [
      null,
      null,
      null,
      [
        ['v', 'What time do you close today?'],
        ['b', 'We’re open until 9pm today.'],
      ],
      {},
    ],
  ],
  'prime-realty-ng': [
    [
      'Kemi Adeyemi',
      'kemi.adeyemi@mail.example',
      '+2348025550155',
      [
        ['v', 'Any 2-bedroom flats in Lekki Phase 1 under ₦6m a year?'],
        [
          'b',
          'We have two 2-bedroom flats in Lekki Phase 1 at ₦5.5m per year. Would you like to book an inspection?',
        ],
        ['v', 'Yes, Saturday morning please'],
      ],
      { handoff: 'high_value' },
    ],
  ],
  'summit-air-heating-cooling': [
    [
      'Jordan Miller',
      'jordan.miller@mail.example',
      '+12145550166',
      [
        ['v', 'My AC is blowing warm air and it’s 98 degrees'],
        [
          'b',
          'Sorry about that! We offer same-day emergency service across Dallas–Fort Worth. The diagnostic fee is $89, waived if you go ahead with the repair. Want me to get a technician out today?',
        ],
        ['v', 'Yes please'],
      ],
      { handoff: 'high_value', rating: 5 },
    ],
    [
      null,
      null,
      null,
      [
        ['v', 'Do you service Plano?'],
        ['b', 'Yes, Plano is in our service area.'],
      ],
      {},
    ],
  ],
};

const ago = (mins) => new Date(Date.now() - mins * 60_000);

export async function seedWidget(knex, { log = () => {} } = {}) {
  let convs = 0;
  for (const [slug, biz] of Object.entries(BIZ)) {
    const ws = await knex('workspaces').where({ slug }).first();
    const bot =
      ws &&
      (await knex('bots')
        .where({ workspace_id: ws.id })
        .whereNull('deleted_at')
        .orderBy('id')
        .first());
    if (!bot) continue;
    if (await knex('conversations').where({ workspace_id: ws.id }).first('id')) continue;

    const settings =
      typeof ws.settings === 'string' ? JSON.parse(ws.settings) : (ws.settings ?? {});
    settings.profile = { ...settings.profile, description: biz.description };
    const onboarding =
      biz.step === 'done'
        ? {
            step: 'done',
            completed: ['website', 'wizard', ...(biz.installs.length ? ['install'] : [])],
          }
        : { step: biz.step, completed: ['website'] };
    await knex('workspaces')
      .where({ id: ws.id })
      .update({ settings: JSON.stringify(settings), onboarding: JSON.stringify(onboarding) });
    const w = biz.widget;
    await knex('bots')
      .where({ id: bot.id })
      .update({
        widget: JSON.stringify({
          ...DEFAULT_WIDGET,
          ...w,
          preChat: { ...DEFAULT_WIDGET.preChat, ...w.preChat },
          businessHours: { ...DEFAULT_WIDGET.businessHours, ...w.businessHours },
          allowedDomains: biz.installs.map(([h]) => h),
        }),
      });

    const channelPublic = newPublicId();
    await knex('channels').insert({
      public_id: channelPublic,
      workspace_id: ws.id,
      type: 'web',
      provider: 'widget',
      name: `Website chat · ${bot.name}`,
      bot_id: bot.id,
      external_id: bot.public_id,
      status: 'active',
    });
    const channel = await knex('channels').where({ public_id: channelPublic }).first();

    for (const [i, [host, hits]] of biz.installs.entries()) {
      await knex('widget_installs').insert({
        workspace_id: ws.id,
        bot_id: bot.id,
        host,
        last_page_url: `https://${host}/`,
        hits,
        first_seen_at: ago(60 * 24 * (20 - i)),
        last_seen_at: ago(7 + i * 30),
      });
    }

    for (const [i, [name, email, phone, lines, extra]] of (CHATS[slug] ?? []).entries()) {
      const start = ago(60 * 24 * (i * 3 + 1) + i * 37);
      const contactPublic = newPublicId();
      await knex('contacts').insert({
        public_id: contactPublic,
        workspace_id: ws.id,
        name,
        email,
        phone_e164: phone,
        lifecycle: email || phone ? 'lead' : 'visitor',
        source: 'widget',
        last_seen_at: start,
        created_at: start,
      });
      const contact = await knex('contacts').where({ public_id: contactPublic }).first();
      await knex('contact_channels').insert({
        workspace_id: ws.id,
        contact_id: contact.id,
        type: 'web',
        address: `seedvisitor${ws.id}x${i}aa`,
      });
      const convPublic = newPublicId();
      const end = new Date(start.getTime() + lines.length * 40_000);
      await knex('conversations').insert({
        public_id: convPublic,
        workspace_id: ws.id,
        channel_id: channel.id,
        contact_id: contact.id,
        bot_id: bot.id,
        status: extra.handoff ? 'open' : 'closed',
        bot_paused: extra.handoff === 'asked',
        handoff_reason: extra.handoff ?? null,
        unread: extra.handoff ? 1 : 0,
        rating: extra.rating ?? null,
        meta: JSON.stringify({
          page: `https://${biz.installs[0]?.[0] ?? 'example.com'}/`,
          mode: 'widget',
        }),
        last_message_at: end,
        last_inbound_at: end,
        closed_at: extra.handoff ? null : end,
        created_at: start,
      });
      const conv = await knex('conversations').where({ public_id: convPublic }).first();
      for (const [j, [from, text]] of lines.entries()) {
        await knex('messages').insert({
          public_id: newPublicId(),
          workspace_id: ws.id,
          conversation_id: conv.id,
          direction: from === 'v' ? 'in' : 'out',
          sender: { v: 'contact', b: 'bot', s: 'system' }[from],
          body: text,
          ai_confidence: from === 'b' ? 0.82 : null,
          created_at: new Date(start.getTime() + j * 40_000),
        });
      }
      if (extra.handoff)
        await knex('handoffs').insert({
          workspace_id: ws.id,
          conversation_id: conv.id,
          reason: extra.handoff,
          created_at: end,
        });
      convs += 1;
    }
  }

  // Homepage live demo answers as Iya Bisi's assistant (unless an admin chose another bot).
  const row = await knex('platform_settings').where({ key: 'marketing' }).first();
  const marketing = row ? (typeof row.value === 'string' ? JSON.parse(row.value) : row.value) : {};
  if (!marketing.demoBotId) {
    const ws = await knex('workspaces').where({ slug: 'iya-bisis-kitchen' }).first('id');
    const bot =
      ws && (await knex('bots').where({ workspace_id: ws.id }).orderBy('id').first('public_id'));
    if (bot) {
      const value = JSON.stringify({ ...marketing, demoBotId: bot.public_id });
      if (row) await knex('platform_settings').where({ key: 'marketing' }).update({ value });
      else await knex('platform_settings').insert({ key: 'marketing', value });
    }
  }
  log(`Website chat: ${convs} demo conversations`);
}
