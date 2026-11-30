/**
 * Phase 7 demo data for Summit Air (Dallas HVAC): a demo receptionist number
 * wired to the Phone + SMS channels, 40 calls over three weeks (booked,
 * answered, transferred emergencies, voicemails, missed calls with text-backs,
 * some recovered by text), lead sources with speed-to-lead submissions, and a
 * small do-not-contact list. Fictional people and 555 numbers only.
 */
import { newPublicId } from '../../lib/ids.js';
import { encrypt } from '../../lib/crypto.js';

const rng = (seed) => () => {
  seed = (seed * 16807) % 2147483647;
  return (seed - 1) / 2147483646;
};
const SLUG = 'summit-air-heating-cooling';
const NUMBER = '+12145550142';
const T = (role, text) => ({ role, text });

/** Scripted calls: [outcome, minutes, urgency, sentiment, score, reason, transcript(name), summary(name), nextStep] */
const SCRIPTS = [
  [
    'booked',
    3,
    'normal',
    'positive',
    82,
    'AC tune-up before summer',
    (n) => [
      T(
        'ai',
        'Thanks for calling Summit Air Heating & Cooling! I’m the virtual assistant. How can I help you today?',
      ),
      T('caller', `Hi, this is ${n}. I'd like to get my AC tuned up before it gets hot.`),
      T(
        'ai',
        'Happy to help. An AC tune-up is $89 and takes about 90 minutes. I have tomorrow at 9 AM, tomorrow at 1 PM, or Thursday at 10 AM. Which works best?',
      ),
      T('caller', 'Tomorrow at 1 works.'),
      T(
        'ai',
        'You’re all set for AC tune-up tomorrow at 1 PM. I’m texting you the confirmation now. Anything else?',
      ),
      T('caller', 'No, that’s it. Thanks!'),
      T('ai', 'Thanks for calling Summit Air. Have a great day!'),
    ],
    (n) => `${n} booked an AC tune-up by phone. Friendly call, no issues reported with the system.`,
    'Confirm the appointment details and prepare for the visit.',
  ],
  [
    'booked',
    4,
    'normal',
    'neutral',
    88,
    'AC blowing warm air',
    (n) => [
      T(
        'ai',
        'Thanks for calling Summit Air Heating & Cooling! I’m the virtual assistant. How can I help you today?',
      ),
      T('caller', 'My AC is running but blowing warm air upstairs.'),
      T(
        'ai',
        'Sorry to hear that. A technician can diagnose it. The diagnostic visit is $89 and it’s waived if you go ahead with the repair. Would you like the next available time?',
      ),
      T('caller', 'Yes please, as soon as possible.'),
      T('ai', 'I have today at 3 PM or tomorrow at 8 AM. Which would you like?'),
      T('caller', 'Today at 3.'),
      T('ai', 'Great. Can I get your full name for the booking?'),
      T('caller', n),
      T(
        'ai',
        'You’re all set for a repair diagnostic visit today at 3 PM. I’m texting you the confirmation now.',
      ),
    ],
    (n) =>
      `${n} reported the AC blowing warm air upstairs and booked a same-day diagnostic visit ($89, waived with repair).`,
    'Technician to check refrigerant level and the upstairs damper; bring a capacitor.',
  ],
  [
    'booked',
    5,
    'normal',
    'positive',
    92,
    'Quote for a new system',
    (_n) => [
      T(
        'ai',
        'Thanks for calling Summit Air Heating & Cooling! I’m the virtual assistant. How can I help you today?',
      ),
      T('caller', 'Our AC is 17 years old. We want a quote for replacing the whole system.'),
      T(
        'ai',
        'We offer a free in-home estimate for new systems, and financing at 0% APR for 18 months with approved credit. Would you like to book the estimate?',
      ),
      T('caller', 'Yes. Is Saturday possible?'),
      T('ai', 'I have Saturday at 10 AM or 12 PM.'),
      T('caller', 'Ten is good.'),
      T(
        'ai',
        `Booked: new system estimate Saturday at 10 AM. I’m texting the confirmation to this number.`,
      ),
    ],
    (n) =>
      `${n} wants to replace a 17-year-old AC system and booked a free in-home estimate for Saturday. Interested in financing.`,
    'Prepare 3 options (good/better/best) with financing figures before the visit.',
  ],
  [
    'answered',
    2,
    'normal',
    'neutral',
    55,
    'Comfort Club price',
    (_n) => [
      T(
        'ai',
        'Thanks for calling Summit Air Heating & Cooling! I’m the virtual assistant. How can I help you today?',
      ),
      T('caller', 'How much is your maintenance plan?'),
      T(
        'ai',
        'The Comfort Club is $179 a year, or $15 a month. It includes two tune-ups a year, 15% off repairs, priority scheduling and no overtime fees.',
      ),
      T('caller', 'Okay, I’ll think about it. Thanks.'),
      T('ai', 'Of course. You can join any time online or just call back. Have a great day!'),
    ],
    (n) => `${n} asked about the Comfort Club maintenance plan ($179/year). Didn’t sign up yet.`,
    'Send a follow-up text about Comfort Club in a couple of days.',
  ],
  [
    'answered',
    1,
    'low',
    'neutral',
    30,
    'Service area',
    () => [
      T(
        'ai',
        'Thanks for calling Summit Air Heating & Cooling! I’m the virtual assistant. How can I help you today?',
      ),
      T('caller', 'Do you work in Frisco?'),
      T(
        'ai',
        'Yes, we serve Dallas, Plano, Richardson, Garland, Irving and Frisco. Is there something we can help you with?',
      ),
      T('caller', 'Just checking, thanks.'),
    ],
    () => 'Caller checked whether Summit Air serves Frisco (yes). No booking.',
    'No follow-up needed unless they ask.',
  ],
  [
    'transferred',
    2,
    'high',
    'negative',
    78,
    'No heat with kids at home',
    (n) => [
      T(
        'ai',
        'Thanks for calling Summit Air Heating & Cooling! I’m the virtual assistant. How can I help you today?',
      ),
      T(
        'caller',
        `This is ${n}. Our furnace stopped working, there's no heat and I have two small kids. It's urgent.`,
      ),
      T('ai', 'Of course. Let me connect you with someone now, please hold.'),
    ],
    (n) =>
      `${n} called with no heat and young children at home. Transferred to the on-call technician immediately.`,
    'Make sure the on-call tech reached them; check the furnace igniter.',
  ],
  [
    'transferred',
    1,
    'high',
    'negative',
    70,
    'Burning smell from vents',
    () => [
      T(
        'ai',
        'Thanks for calling Summit Air Heating & Cooling! I’m the virtual assistant. How can I help you today?',
      ),
      T('caller', 'There’s a burning smell coming from the vents when the heat runs.'),
      T(
        'ai',
        'For your safety, please turn the system off. Let me connect you with a technician right now.',
      ),
    ],
    () =>
      'Caller reported a burning smell from the vents. Advised to switch the system off and transferred to a technician.',
    'Confirm a technician visited; possible blower motor or wiring issue.',
  ],
  [
    'voicemail',
    1,
    'normal',
    'neutral',
    45,
    'Call back about invoice',
    (n) => [
      T(
        'ai',
        'Sorry we can’t take your call right now. Please leave your name, number and a short message after the tone.',
      ),
      T(
        'caller',
        `(voicemail) Hi, it's ${n}, I have a question about the invoice from last week's repair. Please call me back.`,
      ),
    ],
    (n) => `${n} left a voicemail asking about last week’s repair invoice.`,
    'Call the customer back and reply to their voicemail.',
  ],
  [
    'missed',
    0,
    'normal',
    'neutral',
    40,
    null,
    () => [],
    () => 'Caller hung up after a few rings. A text-back was sent within seconds.',
    'Watch for their reply to the text-back; call back if it’s urgent.',
  ],
  [
    'abandoned',
    0,
    'low',
    'neutral',
    15,
    null,
    () => [
      T(
        'ai',
        'Thanks for calling Summit Air Heating & Cooling! I’m the virtual assistant. How can I help you today?',
      ),
    ],
    () => 'Caller hung up during the greeting. Text-back sent.',
    'Call back: they hung up before saying anything useful.',
  ],
];
// 40 calls: weight the mix like a real HVAC line.
const MIX = [
  0, 1, 2, 0, 3, 4, 1, 5, 8, 0, 3, 7, 1, 9, 2, 6, 0, 8, 3, 1, 4, 0, 8, 5, 3, 1, 7, 0, 2, 9, 3, 8, 1,
  0, 4, 6, 3, 1, 8, 0,
];

export async function seedReceptionist(knex, { log = () => {} } = {}) {
  const ws = await knex('workspaces').where({ slug: SLUG }).first();
  if (!ws || (await knex('phone_numbers').where({ workspace_id: ws.id }).first('id'))) return;
  const r = rng(ws.id * 4241);
  const pick = (a) => a[Math.floor(r() * a.length)];
  const now = Date.now();

  // Number wired to the demo Phone + SMS channels.
  const bot = await knex('bots')
    .where({ workspace_id: ws.id })
    .whereNull('deleted_at')
    .orderBy('id')
    .first();
  const chan = async (type, name) => {
    let c = await knex('channels').where({ workspace_id: ws.id, type }).first();
    if (!c) {
      await knex('channels').insert({
        public_id: newPublicId(),
        workspace_id: ws.id,
        type,
        provider: 'demo',
        name,
        bot_id: bot?.id ?? null,
        external_id: `demo-${type}-${ws.id}`,
        status: 'active',
      });
      c = await knex('channels').where({ workspace_id: ws.id, type }).first();
    }
    await knex('channels')
      .where({ id: c.id })
      .update({ status: 'active', name, external_id: NUMBER });
    return c;
  };
  const voice = await chan(
    'voice',
    `Phone ${NUMBER.replace(/^\+1(\d{3})(\d{3})(\d{4})$/, '($1) $2-$3')}`,
  );
  const sms = await chan(
    'sms',
    `SMS ${NUMBER.replace(/^\+1(\d{3})(\d{3})(\d{4})$/, '($1) $2-$3')}`,
  );
  const [numberId] = await knex('phone_numbers').insert({
    public_id: newPublicId(),
    workspace_id: ws.id,
    e164: NUMBER,
    provider: 'demo',
    provider_sid: 'PNdemo-summit',
    type: 'local',
    country: 'US',
    locality: 'Dallas, TX',
    capabilities: JSON.stringify({ voice: true, sms: true }),
    monthly_price: 175,
    cost_price: 115,
    currency: 'USD',
    forwarded_from: '+12145550100',
    status: 'active',
    voice_channel_id: voice.id,
    sms_channel_id: sms.id,
    created_at: new Date(now - 24 * 86400_000),
  });

  const settings = typeof ws.settings === 'string' ? JSON.parse(ws.settings) : (ws.settings ?? {});
  settings.receptionist = {
    forwardTo: '+12145550100',
    whenOpen: 'ai',
    transfer: {
      enabled: true,
      number: '+12145550199',
      keywords: [
        'emergency',
        'urgent',
        'no heat',
        'gas',
        'burning',
        'manager',
        'a person',
        'real person',
      ],
      vipNumbers: ['+12145550188'],
    },
    alerts: { email: true, push: true, sms: '+12145550100' },
    avgJobValue: 38_500,
  };
  settings.compliance = {
    quietHours: { enabled: true, start: '21:00', end: '08:00' },
    speedToLead: { enabled: true, channels: ['sms'], call: false },
  };
  await knex('workspaces')
    .where({ id: ws.id })
    .update({ settings: JSON.stringify(settings) });

  // Callers: existing contacts with US numbers, plus a few new ones.
  const contacts = await knex('contacts')
    .where({ workspace_id: ws.id })
    .whereNotNull('phone_e164')
    .whereNotNull('name')
    .whereNull('deleted_at')
    .orderBy('id')
    .limit(60);
  const bookings = await knex('bookings')
    .where({ workspace_id: ws.id })
    .whereNot('status', 'cancelled')
    .orderBy('starts_at', 'desc')
    .limit(20);
  let bookingIdx = 0;
  let calls = 0;
  let recovered = 0;
  for (let i = 0; i < 40; i++) {
    const [outcome, mins, urgency, sentiment, score, reason, script, summary, nextStep] =
      SCRIPTS[MIX[i]];
    const contact = contacts.length ? contacts[(i * 7 + 3) % contacts.length] : null;
    const name = contact?.name ?? 'Jordan Ellis';
    const from = contact?.phone_e164 ?? `+1214555${String(1000 + i).slice(-4)}`;
    // Spread over 21 days; more on weekdays mornings, some after hours.
    const day = Math.floor((i / 40) * 21);
    // Busy mornings and late afternoons, a few evenings.
    const hour = [8, 9, 10, 9, 11, 13, 14, 16, 17, 8, 19, 15, 10, 21, 12, 7][(i * 7 + day) % 16];
    const started = new Date(now - (21 - day) * 86400_000);
    started.setUTCHours(hour + 6, Math.floor(r() * 60), 0, 0); // Dallas = UTC-6 in winter
    if (started.getTime() > now - 3600_000) started.setTime(now - (2 + i) * 3600_000);
    const durationS = mins ? mins * 60 - 20 + Math.floor(r() * 40) : outcome === 'missed' ? 0 : 6;
    const transcript = script(name).map((t, k) => ({
      ...t,
      at: new Date(started.getTime() + k * 15_000).toISOString(),
    }));
    const afterHours = hour < 8 || hour >= 17 || [0, 6].includes(started.getUTCDay());
    let bookingId = null;
    if (outcome === 'booked' && bookings[bookingIdx]) {
      const b = bookings[bookingIdx++];
      bookingId = b.id;
      await knex('bookings')
        .where({ id: b.id })
        .update({
          channel: 'phone',
          contact_id: contact?.id ?? b.contact_id,
          customer_name: name,
          customer_phone: from,
        });
    }
    const textBack = ['missed', 'abandoned'].includes(outcome);
    const callPublic = newPublicId();
    const [callId] = await knex('calls').insert({
      public_id: callPublic,
      workspace_id: ws.id,
      phone_number_id: numberId,
      contact_id: contact?.id ?? null,
      direction: 'inbound',
      from_number: from,
      to_number: NUMBER,
      provider_sid: `CAdemo${ws.id}x${i}`,
      engine: i % 3 === 0 ? 'ivr' : 'realtime',
      status: outcome === 'missed' ? 'missed' : 'completed',
      outcome,
      after_hours: afterHours,
      started_at: started,
      answered_at: outcome === 'missed' ? null : started,
      ended_at: new Date(started.getTime() + durationS * 1000),
      duration_s: durationS,
      transcript: JSON.stringify(transcript),
      state: JSON.stringify({}),
      captured: JSON.stringify(reason ? { name, reason } : {}),
      summary: summary(name),
      sentiment,
      lead_score: score,
      next_step: nextStep,
      urgency,
      transferred_to: outcome === 'transferred' ? '+12145550199' : null,
      text_back_at: textBack ? new Date(started.getTime() + 20_000) : null,
      analyzed_at: new Date(started.getTime() + durationS * 1000 + 15_000),
      alerted_at: new Date(started.getTime() + durationS * 1000 + 16_000),
      cost_micros: mins ? Math.round(mins * 100_000) : 0,
      booking_id: bookingId,
    });
    calls++;
    if (!contact) continue;
    // One "event" line per call in the contact's history (Phone channel).
    const [convId] = await knex('conversations').insert({
      public_id: newPublicId(),
      workspace_id: ws.id,
      channel_id: textBack ? sms.id : voice.id,
      contact_id: contact.id,
      bot_id: bot?.id ?? null,
      status: textBack || urgency === 'high' ? 'open' : 'closed',
      last_message_at: new Date(started.getTime() + 60_000),
      meta: JSON.stringify({
        mode: textBack ? 'sms' : 'voice',
        from: textBack ? 'missed_call' : undefined,
      }),
      created_at: started,
    });
    await knex('calls').where({ id: callId }).update({ conversation_id: convId });
    const msgs = [
      {
        direction: 'out',
        sender: 'system',
        type: 'event',
        body: `📞 Call · ${durationS >= 60 ? `${Math.floor(durationS / 60)}m ` : ''}${durationS % 60}s · ${outcome}. ${summary(name)}`,
        at: 0,
      },
    ];
    if (textBack) {
      msgs.push({
        direction: 'out',
        sender: 'bot',
        type: 'text',
        body: 'Hi! Sorry we missed your call at Summit Air Heating & Cooling. How can we help? Reply here and we’ll get right back to you.',
        at: 20,
      });
      if (i % 2 === 0) {
        recovered++;
        msgs.push({
          direction: 'in',
          sender: 'contact',
          type: 'text',
          body: pick([
            'Hi, my AC isn’t cooling. Can someone come out this week?',
            'Do you have anything tomorrow morning for a furnace check?',
            'Yes, I need a quote for a new thermostat install.',
          ]),
          at: 300,
        });
        msgs.push({
          direction: 'out',
          sender: 'bot',
          type: 'text',
          body: 'Absolutely. I have tomorrow at 9 AM or 1 PM. Reply 1 or 2 and I’ll book it for you.',
          at: 310,
        });
      }
    }
    for (const m of msgs)
      await knex('messages').insert({
        public_id: newPublicId(),
        workspace_id: ws.id,
        conversation_id: convId,
        direction: m.direction,
        sender: m.sender,
        type: m.type,
        body: m.body,
        payload: JSON.stringify({ callId: callPublic }),
        status: 'delivered',
        created_at: new Date(started.getTime() + m.at * 1000),
      });
  }

  // Lead sources + speed-to-lead submissions.
  const src = async (type, name, extra = {}) => {
    const [id] = await knex('lead_sources').insert({
      public_id: newPublicId(),
      workspace_id: ws.id,
      type,
      name,
      token: newPublicId().toLowerCase() + 'lf',
      config: JSON.stringify(extra.config ?? {}),
      credentials_enc: extra.credential ? encrypt(extra.credential) : null,
      external_id: extra.externalId ?? null,
      active: true,
      created_at: new Date(now - 20 * 86400_000),
    });
    return id;
  };
  const sources = [
    await src('form', 'Website quote form', {
      config: {
        title: 'Get a free quote',
        fields: ['name', 'phone', 'email', 'service', 'message'],
      },
    }),
    await src('facebook', 'Facebook Lead Ads: Spring tune-up', {
      externalId: '100000000000042',
      credential: 'demo-page-token',
    }),
    await src('google', 'Google Ads: AC repair Dallas', { credential: 'demo-google-key' }),
  ];
  const LEADS = [
    ['Rachel Kim', 'AC tune-up', 'Can you come this week?', 'contacted', 9],
    ['Omar Haddad', 'New system estimate', 'Replacing a 20-year-old unit.', 'contacted', 14],
    ['Brittany Cole', 'Repair', 'Heat pump making a loud noise.', 'contacted', 11],
    ['Luis Ortega', 'AC tune-up', '', 'contacted', 23],
    ['Hannah Price', 'Comfort Club', 'Interested in the maintenance plan.', 'contacted', 7],
    ['Grace Liu', 'Thermostat install', 'Want a smart thermostat installed.', 'contacted', 18],
    ['Tyler Brooks', 'Repair', 'No cooling upstairs.', 'scheduled', null],
    ['Monique Davis', 'New system estimate', '', 'contacted', 31],
    ['Kevin Walsh', 'Duct cleaning', 'Do you clean ducts?', 'blocked', null],
    ['Priya Nair', 'AC tune-up', '', 'contacted', 12],
    ['Sam Whitaker', 'Repair', 'Furnace short-cycling.', 'contacted', 16],
    ['Erin Murphy', 'Estimate', '', 'failed', null],
  ];
  for (const [k, [name, service, message, status, secs]] of LEADS.entries()) {
    const phone = `+1469555${String(2100 + k)}`;
    const email = `${name.toLowerCase().replace(/[^a-z]+/g, '.')}@mail.example`;
    const [contactId] = await knex('contacts').insert({
      public_id: newPublicId(),
      workspace_id: ws.id,
      name,
      phone_e164: phone,
      email,
      source: 'lead_form',
      lifecycle: 'lead',
      created_at: new Date(now - (k + 1) * 36 * 3600_000),
    });
    const created = new Date(now - (k + 1) * 36 * 3600_000);
    if (status === 'blocked')
      await knex('dnc_entries').insert({
        public_id: newPublicId(),
        workspace_id: ws.id,
        value: phone,
        kind: 'phone',
        reason: 'Asked not to be contacted',
        source: 'manual',
      });
    await knex('lead_submissions').insert({
      public_id: newPublicId(),
      workspace_id: ws.id,
      source_id: sources[k % 3],
      contact_id: contactId,
      external_id: k % 3 ? `L${10000 + k}` : null,
      payload: JSON.stringify({
        fields: { name, phone, email, service, message: message || null },
      }),
      status,
      status_detail:
        status === 'blocked'
          ? 'On the do-not-contact list'
          : status === 'failed'
            ? 'sms: No reply possible: number not textable'
            : status === 'scheduled'
              ? 'Quiet hours: will reply at 8:00 AM their time'
              : null,
      channel: status === 'contacted' ? 'sms' : null,
      contact_at: status === 'contacted' ? new Date(created.getTime() + secs * 1000) : null,
      response_ms: status === 'contacted' ? secs * 1000 : null,
      created_at: created,
    });
    if (k % 3 === 0)
      for (const ch of ['sms', 'voice'])
        await knex('consents').insert({
          workspace_id: ws.id,
          contact_id: contactId,
          channel: ch,
          purpose: 'transactional',
          status: 'granted',
          source: 'lead_form',
          wording:
            'By submitting, you agree that Summit Air Heating & Cooling may contact you by phone, SMS or WhatsApp about your enquiry. Reply STOP to opt out.',
          created_at: created,
        });
  }
  for (const v of ['+12145550177', '+19725550160'])
    await knex('dnc_entries').insert({
      public_id: newPublicId(),
      workspace_id: ws.id,
      value: v,
      kind: 'phone',
      reason: 'Requested removal',
      source: 'manual',
    });
  log(
    `  receptionist: 1 number, ${calls} calls (${recovered} missed calls recovered by text), ${LEADS.length} leads`,
  );
}
