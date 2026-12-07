/**
 * Phase 9B demo data (Professional Business Email). Every domain is `simulated`: its DNS answers come from
 * `sim_dns` (src/adapters/dns/index.js) and it uses the mock mail provider, so seeding, the DNS checker
 * and the dashboard never touch the real domains or send real email.
 *
 *  - iyabisiskitchen.ng (Iya Bisi's Kitchen): active Business Inbox, 5 addresses (shared, personal,
 *    alias, AI drafts for approval), ~30 threads: customers, a supplier, spam, labels, a draft, a
 *    scheduled email and AI replies waiting for approval.
 *  - summitairhvac.com (Summit Air): active, 4 addresses, service and quote threads.
 *  - primerealty.ng (Prime Realty NG): active but sending paused after complaints → admin review queue.
 *  - harborfamilydental.com (Harbor Family Dental): mid-setup. SPF and MX are published, DKIM is still
 *    propagating (one resolver sees it) and DMARC is missing: the DNS checker's three states.
 *
 * The domains go through the real wizard code (chooseOption → records → checkDomain), so the records,
 * statuses and notifications are exactly what customers see. Fictional businesses only. Idempotent:
 * skipped when any email domain exists.
 */
import crypto from 'node:crypto';
import { newPublicId } from '../../lib/ids.js';

const DAY = 86_400_000;
const HOUR = 3_600_000;
const ago = (ms) => new Date(Date.now() - ms);

/** DNS answers that publish what the wizard asked for ("TYPE fqdn" → answers). */
function zoneFor(records, { skip = [], partial = [] } = {}) {
  const zone = { _partial: [] };
  for (const r of records) {
    if (skip.includes(r.purpose)) continue;
    const fq = r.host === '@' ? r.domainName : `${r.host}.${r.domainName}`;
    const key = `${r.type} ${fq}`;
    const v = r.type === 'MX' ? `${r.priority ?? 10} ${r.value}` : r.value;
    zone[key] = [...new Set([...(zone[key] ?? []), v])];
    if (partial.includes(r.purpose)) zone._partial.push(key);
  }
  return zone;
}

async function setupDomain(knex, ws, domain, { zone = {}, age = 40 * DAY } = {}) {
  const { scoped } = await import('../../lib/tenantRepo.js');
  const { chooseOption, checkDomain } = await import('../../modules/email/domains.js');
  const repo = scoped(knex, Number(ws.id));
  const public_id = newPublicId();
  await repo.insert('email_domains', {
    public_id,
    domain,
    simulated: true,
    sim_dns: JSON.stringify({}),
    setup_step: 2,
    ownership_verified_at: ago(age),
    inbound_secret: crypto.randomBytes(24).toString('hex'),
    created_at: ago(age),
  });
  let d = await repo.table('email_domains').where({ public_id }).first();
  d = await chooseOption({ workspace: ws, repo }, d, { option: 'inbox' });
  // Keep the demo on the mock provider even if the platform later configures a real one.
  await knex('email_domains')
    .where({ id: d.id })
    .update({ sending_provider: 'mock', inbound_provider: 'mock' });
  const records = (await knex('email_dns_records').where({ domain_id: d.id })).map((r) => ({
    ...r,
    domainName: domain,
  }));
  await knex('email_domains')
    .where({ id: d.id })
    .update({ sim_dns: JSON.stringify(zone.build ? zone.build(records) : zoneFor(records)) });
  d = await knex('email_domains').where({ id: d.id }).first();
  await checkDomain(d);
  return { d: await knex('email_domains').where({ id: d.id }).first(), repo };
}

/** Make an active domain look like it has been running for a while. */
async function ageDomain(knex, d, age) {
  await knex('email_domains')
    .where({ id: d.id })
    .update({
      created_at: ago(age),
      dns_ok_at: ago(age - DAY),
      sending_verified_at: ago(age - DAY),
      warmup_started_at: ago(age - DAY),
      test_sent_at: ago(age - DAY),
      test_received_at: ago(age - DAY),
      setup_step: 5,
    });
  await knex('email_dns_records')
    .where({ domain_id: d.id })
    .update({ ok_at: ago(age - DAY) });
}

async function addAddresses(knex, ws, d, repo, specs) {
  const { createAddress } = await import('../../modules/email/addresses.js');
  const out = {};
  for (const s of specs) {
    const user = s.userEmail ? await knex('users').where({ email: s.userEmail }).first() : null;
    const a = await createAddress({ workspace: ws, repo }, d, {
      localPart: s.local,
      kind: s.kind ?? 'shared',
      displayName: s.name,
      signatureHtml: s.signature,
      ...(user ? { userId: user.public_id } : {}),
      ...(s.aliasOf ? { aliasOf: out[s.aliasOf].public_id } : {}),
      ...(s.autoReply ? { autoReply: s.autoReply } : {}),
    });
    out[s.local] = a;
  }
  return out;
}

const html = (paras) => paras.map((p) => `<p>${p}</p>`).join('');
const text = (paras) => paras.join('\n\n');

/**
 * One conversation: inbound messages go through the real receive pipeline (contacts, threading, the
 * unified inbox); our replies are stored as sent messages. Dates are then moved into the past.
 */
async function conversation(knex, ws, d, spec) {
  const { receiveEmail } = await import('../../modules/email/receive.js');
  const { mirrorToInbox, touchThread } = await import('../../modules/email/threads.js');
  const { scoped } = await import('../../lib/tenantRepo.js');
  const repo = scoped(knex, Number(ws.id));
  const to = `${spec.to}@${d.domain}`;
  const ids = [];
  let threadPublicId = null;
  const start = spec.at;
  for (const [i, m] of spec.messages.entries()) {
    // `after` is how long after the first message this one came (default: 3 hours apart).
    const t = Math.max(start - (m.after ?? i * 3 * HOUR), 60_000);
    const messageId = `${crypto.randomBytes(8).toString('hex')}@${m.out ? d.domain : spec.from.address.split('@')[1]}`;
    const subject = i === 0 ? spec.subject : `Re: ${spec.subject}`;
    if (!m.out) {
      const r = await receiveEmail({
        provider: 'mock',
        providerId: null,
        envelopeTo: [to],
        from: spec.from,
        to: [{ address: to, name: '' }],
        cc: [],
        replyTo: null,
        subject,
        messageId,
        inReplyTo: ids.at(-1) ?? null,
        references: [...ids],
        date: ago(t),
        text: text(m.body),
        html: html(m.body),
        headers: {},
        attachments: m.attachments ?? [],
        spamScore: spec.spamScore ?? null,
        auth: spec.auth ?? { spf: 'pass', dkim: 'pass', dmarc: 'pass' },
      });
      threadPublicId ??= r.threadId ?? null;
    } else {
      const thread = await repo.table('email_threads').where({ public_id: threadPublicId }).first();
      const user = m.by ? await knex('users').where({ email: m.by }).first() : null;
      const status = m.status ?? 'delivered';
      const public_id = newPublicId();
      const at = m.status === 'scheduled' ? new Date(Date.now() + 18 * HOUR) : ago(t);
      const [id] = await repo.insert('email_messages', {
        public_id,
        thread_id: thread.id,
        direction: 'out',
        status,
        message_id_header: messageId,
        in_reply_to: ids.at(-1) ?? null,
        references: ids.join(' ') || null,
        from_addr: to,
        from_name: m.fromName ?? spec.fromName ?? null,
        to: JSON.stringify([spec.from]),
        cc: JSON.stringify([]),
        subject,
        html: html(m.body),
        text: text(m.body),
        ai_generated: Boolean(m.ai),
        created_by: user?.id ?? null,
        provider_id: ['sent', 'delivered', 'bounced'].includes(status)
          ? `mock_${crypto.randomBytes(9).toString('hex')}`
          : null,
        sent_at: ['sent', 'delivered', 'bounced'].includes(status) ? at : null,
        scheduled_at: status === 'scheduled' ? at : null,
        size: Buffer.byteLength(html(m.body)),
        created_at: at,
      });
      if (status === 'pending_approval')
        await repo.table('email_threads').where({ id: thread.id }).update({ needs_approval: true });
      if (['sent', 'delivered'].includes(status)) {
        const em = await repo.table('email_messages').where({ id }).first();
        await mirrorToInbox(thread, em, { sender: m.ai ? 'bot' : 'agent', userId: user?.id });
      }
      await touchThread(thread.id);
    }
    ids.push(messageId);
  }
  if (!threadPublicId) return null;
  const thread = await repo.table('email_threads').where({ public_id: threadPublicId }).first();
  const patch = {
    created_at: ago(start),
    ...(spec.read !== false ? { unread: 0 } : {}),
    ...(spec.starred ? { starred: true } : {}),
    ...(spec.labels ? { labels: JSON.stringify(spec.labels) } : {}),
    ...(spec.folder ? { folder: spec.folder } : {}),
  };
  await repo.table('email_threads').where({ id: thread.id }).update(patch);
  if (thread.conversation_id) {
    const msgs = await knex('email_messages')
      .where({ thread_id: thread.id })
      .whereNotNull('message_id')
      .select('message_id', 'received_at', 'sent_at');
    for (const m of msgs)
      await knex('messages')
        .where({ id: m.message_id })
        .update({ created_at: m.received_at ?? m.sent_at });
    const last = msgs.map((m) => m.received_at ?? m.sent_at).sort((a, b) => b - a)[0];
    await knex('conversations')
      .where({ id: thread.conversation_id })
      .update({
        created_at: ago(start),
        last_message_at: last ?? ago(start),
        last_inbound_at: last ?? ago(start),
        ...(spec.read !== false ? { unread: 0 } : {}),
        ...(spec.closed ? { status: 'closed', closed_at: last } : {}),
      });
  }
  return thread;
}

// ---------------------------------------------------------------- content

const CUSTOMERS_NG = [
  ['Funmi Adebayo', 'funmi.adebayo@example.com'],
  ['Chinedu Okeke', 'chinedu.okeke@example.com'],
  ['Aisha Bello', 'aisha.bello@example.net'],
  ['Kunle Ogunleye', 'kunle.o@example.org'],
  ['Zainab Yusuf', 'zainab.yusuf@example.com'],
  ['Emeka Nwosu', 'emeka.nwosu@example.net'],
  ['Tobi Lawal', 'tobi.lawal@example.com'],
  ['Ifeoma Obi', 'ifeoma.obi@example.org'],
  ['Segun Ajayi', 'segun.ajayi@example.com'],
  ['Hauwa Musa', 'hauwa.musa@example.net'],
  ['Yemi Alade-Cole', 'yemi.cole@example.com'],
  ['Bola Fashola', 'bola.f@example.org'],
];

const KITCHEN_TOPICS = [
  {
    subject: 'Catering for 80 guests on the 20th',
    to: 'events',
    q: [
      'Good afternoon, we’re planning a naming ceremony for about 80 guests on the 20th. Do you cater for events that size?',
      'We’d like jollof, fried rice, small chops and a chapman bar. Please send a quote.',
    ],
    a: [
      'Thank you for thinking of us! Yes, we cater for up to 300 guests.',
      'For 80 guests with jollof, fried rice, small chops and a chapman bar it comes to ₦640,000 including servers. A 50% deposit secures the date.',
    ],
    labels: ['Catering'],
    starred: true,
    age: 36 * HOUR,
    more: [
      {
        after: 9 * HOUR,
        body: [
          'That works for us. How do we pay the deposit, and can we taste the small chops first?',
        ],
      },
      {
        out: true,
        by: 'bisi@iyabisiskitchen.ng',
        fromName: 'Iya Bisi’s Events',
        after: 10 * HOUR,
        body: [
          'Wonderful! I’ve sent a payment link for the ₦320,000 deposit by WhatsApp.',
          'Tastings are on Saturdays at 2pm at our Lekki kitchen: just let us know which Saturday suits you.',
        ],
      },
    ],
  },
  {
    subject: 'Order #1042 arrived cold',
    to: 'hello',
    q: [
      'Hi, my order arrived about 40 minutes late and the food was cold. Not what I expect from you.',
    ],
    a: [
      'We’re really sorry about that. The rider was held up on Third Mainland Bridge.',
      'We’ve refunded the delivery fee and added a free small chops pack to your next order.',
    ],
    labels: ['Complaint'],
  },
  {
    subject: 'Do you have vegan options?',
    to: 'hello',
    q: ['Hello! Does your menu have anything vegan? My sister is visiting next week.'],
    a: [
      'Yes! Our vegetable jollof, ofada sauce with mushrooms and plantain dishes are all vegan. Just mention it when you order.',
    ],
  },
  {
    subject: 'Invoice for October office lunches',
    to: 'accounts',
    q: [
      'Please send the invoice for October’s office lunches. We need it for our month-end close.',
    ],
    a: ['Attached is the October invoice (22 lunches, ₦198,000). Payment terms are 14 days.'],
    labels: ['Invoices'],
  },
  {
    subject: 'Weekly meal plan subscription',
    to: 'hello',
    q: [
      'I saw your weekly meal plan on Instagram. How does it work and can I pause it when I travel?',
    ],
    a: [
      'You choose five meals each Sunday and we deliver on Monday and Thursday. You can pause any week from the link in your confirmation email.',
    ],
  },
  {
    subject: 'Small chops for office party',
    to: 'events',
    q: ['We need 150 packs of small chops for Friday. Is that possible at short notice?'],
    a: ['Yes, we can do 150 packs for Friday. Delivery before 12pm costs ₦5,000.'],
    labels: ['Catering'],
  },
  {
    subject: 'Allergy question: groundnut oil',
    to: 'hello',
    q: ['Do you cook with groundnut oil? My son has a peanut allergy.'],
    a: [
      'We cook with vegetable oil, but our kitchen also handles groundnuts, so we can’t promise there’s no trace. We’d rather be honest than risk it.',
    ],
  },
  {
    subject: 'Collaboration request: food blog',
    to: 'hello',
    q: [
      'Hi, I run a Lagos food blog with 40k readers. Would you like to be featured? I’d love to taste your ofada.',
    ],
    a: ['Thanks for reaching out! Bisi would love to host you. Are you free next Tuesday at 2pm?'],
  },
  {
    subject: 'Wrong item in my order',
    to: 'hello',
    q: ['I ordered fried rice but got jollof. Can this be fixed?'],
    a: ['Apologies! A rider is on the way with fried rice now. Please keep the jollof on us.'],
    labels: ['Complaint'],
  },
  {
    subject: 'Opening hours on public holidays',
    to: 'hello',
    q: ['Are you open on Independence Day?'],
    a: ['Yes, we’re open 10am to 6pm on public holidays.'],
  },
];

const SUPPLIER = {
  subject: 'Price update: rice and palm oil',
  to: 'accounts',
  from: { name: 'Lagos Grains Wholesale', address: 'sales@lagosgrains.example.com' },
  q: [
    'Dear customer, from next month a 50kg bag of parboiled rice will be ₦78,000 and 25L palm oil ₦52,000. Orders placed this week keep the old price.',
  ],
  a: ['Thank you. Please put us down for 10 bags of rice and 4 jerrycans of palm oil this week.'],
};

const SPAM = [
  {
    from: { name: 'Prize Department', address: 'winner@lucky-prize.example.net' },
    subject: 'URGENT: You have WON $1,000,000!!! Claim now',
    body: [
      'Congratulations!!! You have been selected. Click here to claim your prize now, act now, limited time, wire transfer fee required.',
    ],
    spamScore: 9.1,
  },
  {
    from: { name: 'SEO Experts', address: 'rank@seo-guaranteed.example.org' },
    subject: 'Guaranteed #1 Google ranking in 7 days',
    body: [
      '100% guaranteed first page ranking. Buy now and get 10,000 backlinks free. Unsubscribe not available.',
    ],
    spamScore: 7.4,
  },
];

const SUMMIT_TOPICS = [
  {
    subject: 'AC not cooling upstairs',
    q: [
      'Our upstairs AC is blowing warm air since yesterday. Can someone come out this week? Address is 412 Maple Ridge Dr.',
    ],
    a: [
      'Sorry to hear that! Darnell can be there Thursday between 8 and 10am. The diagnostic visit is $89 and is waived if you go ahead with the repair.',
    ],
    labels: ['Service'],
  },
  {
    subject: 'Quote for new heat pump',
    q: [
      'We’re thinking of replacing our 15-year-old furnace with a heat pump. What would a 3-ton system cost installed?',
    ],
    a: [
      'Great timing: the federal tax credit covers 30% up to $2,000. A 3-ton variable-speed heat pump runs $11,500 to $14,000 installed. We’ll do a free load calculation first.',
    ],
    labels: ['Quotes'],
    starred: true,
  },
  {
    subject: 'Maintenance plan renewal',
    q: ['My Comfort Club membership expires next month. Is the price still $179 a year?'],
    a: [
      'Yes, still $179 for two tune-ups a year, 15% off repairs and priority scheduling. Reply “renew” and we’ll charge the card on file.',
    ],
  },
  {
    subject: 'Strange noise from the furnace',
    q: ['The furnace makes a loud bang when it starts up. Is that dangerous?'],
    a: [
      'A bang at startup is usually delayed ignition: gas builds up before it lights. It’s worth a look soon. Please turn the system off if you smell gas. We can come tomorrow at 1pm.',
    ],
    labels: ['Service'],
  },
  {
    subject: 'Invoice #SA-2291 question',
    q: ['The invoice shows two filter charges but you only replaced one filter.'],
    a: ['You’re right, that was our mistake. We’ve refunded $24 to your card.'],
    labels: ['Billing'],
  },
  {
    subject: 'Do you service ductless mini-splits?',
    q: ['We have a Mitsubishi mini-split in the garage. Do you work on those?'],
    a: ['Yes, we service all major mini-split brands, including Mitsubishi, Daikin and Fujitsu.'],
  },
];

const CUSTOMERS_US = [
  ['Laura Bennett', 'laura.bennett@example.com'],
  ['Kevin Walsh', 'kwalsh@example.net'],
  ['Priya Raman', 'priya.raman@example.org'],
  ['Tom Delgado', 'tom.delgado@example.com'],
  ['Angela Brooks', 'angela.b@example.net'],
  ['Ryan Mitchell', 'ryan.m@example.org'],
  ['Nina Castillo', 'nina.castillo@example.com'],
];

// ---------------------------------------------------------------- seeders

async function seedKitchen(knex, log) {
  const ws = await knex('workspaces').where({ slug: 'iya-bisis-kitchen' }).first();
  if (!ws) return;
  const { d, repo } = await setupDomain(knex, ws, 'iyabisiskitchen.ng');
  await ageDomain(knex, d, 45 * DAY);
  const sig = (name, role) => `<p>${name}<br>${role} · Iya Bisi’s Kitchen<br>+234 803 555 0142</p>`;
  const a = await addAddresses(knex, ws, d, repo, [
    { local: 'hello', name: 'Iya Bisi’s Kitchen', signature: sig('The Iya Bisi team', 'Hello') },
    { local: 'events', name: 'Iya Bisi’s Events', signature: sig('Bisi Adeyemi', 'Events') },
    { local: 'accounts', name: 'Accounts', signature: sig('Accounts team', 'Finance') },
    {
      local: 'bisi',
      kind: 'personal',
      name: 'Bisi Adeyemi',
      userEmail: 'bisi@iyabisiskitchen.ng',
      signature: sig('Bisi Adeyemi', 'Founder'),
    },
    { local: 'orders', kind: 'alias', aliasOf: 'hello' },
  ]);
  await knex('email_domains').where({ id: d.id }).update({ catch_all: true });

  let n = 0;
  for (let round = 0; round < 2; round++)
    for (const [i, topic] of KITCHEN_TOPICS.entries()) {
      const [name, address] = CUSTOMERS_NG[(i + round * 5) % CUSTOMERS_NG.length];
      const age = (round * 10 + i) * 0.9 * DAY + 2 * HOUR;
      const unanswered = round === 0 && [2, 6, 9].includes(i);
      await conversation(knex, ws, d, {
        to: topic.to,
        from: { name, address: round ? address.replace('@', `+${round}@`) : address },
        subject: round ? `${topic.subject} (follow-up)` : topic.subject,
        at: round === 0 && topic.age ? topic.age : age,
        read: !unanswered,
        starred: topic.starred && round === 0,
        labels: topic.labels,
        folder: round === 1 && i > 6 ? 'archive' : undefined,
        closed: round === 1,
        messages: [
          { body: topic.q },
          ...(unanswered
            ? []
            : [
                {
                  out: true,
                  by: 'tunde@iyabisiskitchen.ng',
                  fromName: 'Iya Bisi’s Kitchen',
                  body: topic.a,
                  after: (1 + ((i + round) % 4)) * HOUR,
                },
              ]),
          ...(topic.more && round === 0 ? topic.more : []),
        ],
      });
      n++;
    }

  // AI replies waiting for approval (the AI mode is switched on below, after seeding).
  const pending = [
    ['Can I pick up instead of delivery?', ['Hi, can I pick up my order from your Lekki kitchen?']],
    ['Price of a party tray of jollof', ['How much is a party tray of jollof rice?']],
  ];
  for (const [i, [subject, q]] of pending.entries()) {
    const [name, address] = CUSTOMERS_NG[(i + 7) % CUSTOMERS_NG.length];
    await conversation(knex, ws, d, {
      to: 'hello',
      from: { name, address: address.replace('@', '+ai@') },
      subject,
      at: (i + 1) * 40 * 60_000,
      read: false,
      messages: [
        { body: q },
        {
          out: true,
          ai: true,
          status: 'pending_approval',
          fromName: 'Iya Bisi’s Kitchen',
          after: (i + 1) * 40 * 60_000 - 5 * 60_000,
          body:
            i === 0
              ? [
                  'Yes! Pickup is free from our Lekki Phase 1 kitchen, 10am to 8pm daily. We’ll text you when your order is ready.',
                ]
              : [
                  'A party tray of jollof rice (serves 15–20) is ₦45,000. Add chicken for ₦30,000. Order 48 hours ahead.',
                ],
        },
      ],
    });
    n++;
  }

  // Supplier thread on accounts@, with a scheduled reply.
  await conversation(knex, ws, d, {
    to: SUPPLIER.to,
    from: SUPPLIER.from,
    subject: SUPPLIER.subject,
    at: 3 * DAY,
    labels: ['Suppliers'],
    messages: [
      { body: SUPPLIER.q },
      { out: true, by: 'bisi@iyabisiskitchen.ng', fromName: 'Accounts', body: SUPPLIER.a },
      { body: ['Noted. Delivery on Thursday morning. Invoice to follow.'], after: 2 * DAY },
      {
        out: true,
        by: 'bisi@iyabisiskitchen.ng',
        status: 'scheduled',
        fromName: 'Accounts',
        body: ['Payment for invoice LG-5521 (₦964,000) has been made. Please confirm receipt.'],
      },
    ],
  });
  n++;

  // Bisi's personal mailbox: private to her.
  await conversation(knex, ws, d, {
    to: 'bisi',
    from: { name: 'Lagos Food Festival', address: 'vendors@lagosfoodfest.example.org' },
    subject: 'Vendor application: Lagos Food Festival',
    at: 6 * DAY,
    starred: true,
    messages: [
      {
        body: [
          'Dear Bisi, thank you for applying. We’re pleased to offer you a stall at this year’s festival. Please confirm by Friday.',
        ],
      },
      {
        out: true,
        by: 'bisi@iyabisiskitchen.ng',
        fromName: 'Bisi Adeyemi',
        body: ['Wonderful news, thank you! Confirmed. Please send the stall layout.'],
      },
    ],
  });
  n++;

  for (const [i, s] of SPAM.entries()) {
    await conversation(knex, ws, d, {
      to: 'hello',
      from: s.from,
      subject: s.subject,
      spamScore: s.spamScore,
      at: (i + 1) * DAY,
      read: false,
      messages: [{ body: s.body }],
    });
    n++;
  }

  // A draft Bisi hasn't sent yet.
  const owner = await knex('users').where({ email: 'bisi@iyabisiskitchen.ng' }).first();
  const draftThread = newPublicId();
  const [tid] = await repo.insert('email_threads', {
    public_id: draftThread,
    domain_id: d.id,
    address_id: a.events.id,
    subject: 'Menu tasting for the Okafor wedding',
    counterpart: 'okafor.wedding@example.com',
    counterpart_name: 'Okafor Wedding',
    last_message_at: ago(5 * HOUR),
  });
  await repo.insert('email_messages', {
    public_id: newPublicId(),
    thread_id: tid,
    direction: 'out',
    status: 'draft',
    from_addr: `events@${d.domain}`,
    from_name: 'Iya Bisi’s Events',
    to: JSON.stringify([{ address: 'okafor.wedding@example.com', name: 'Okafor Wedding' }]),
    subject: 'Menu tasting for the Okafor wedding',
    html: html([
      'Hello Mrs Okafor,',
      'Thank you for choosing us for the wedding. We’d love to invite you for a menu tasting on',
    ]),
    text: 'Hello Mrs Okafor, Thank you for choosing us for the wedding.',
    created_by: owner.id,
    created_at: ago(5 * HOUR),
  });

  // Older sent mail for the deliverability numbers (a bounce, mostly delivered).
  await knex('email_messages')
    .where({ workspace_id: ws.id, direction: 'out', status: 'delivered' })
    .orderBy('sent_at')
    .limit(1)
    .update({ status: 'bounced', error: 'Mailbox does not exist (550 5.1.1)' });
  await repo.insert('email_suppressions', {
    address: 'old.customer@example.invalid',
    reason: 'bounce',
    detail: 'Mailbox does not exist (550 5.1.1)',
  });
  await repo.insert('email_sender_rules', { kind: 'block', pattern: '@lucky-prize.example.net' });
  await repo.insert('email_sender_rules', { kind: 'allow', pattern: '@lagosgrains.example.com' });

  await knex('email_addresses').where({ id: a.hello.id }).update({ ai_mode: 'approve' });
  await knex('email_addresses')
    .where({ id: a.events.id })
    .update({
      auto_reply: JSON.stringify({
        enabled: true,
        subject: 'Thanks: we’ll reply within a day',
        body: 'Thanks for your event enquiry! We reply to every request within one working day.',
        until: null,
      }),
    });
  log(`  email: ${d.domain} with ${Object.keys(a).length} addresses and ${n} threads`);
}

async function seedSummit(knex, log) {
  const ws = await knex('workspaces').where({ slug: 'summit-air-heating-cooling' }).first();
  if (!ws) return;
  const { d, repo } = await setupDomain(knex, ws, 'summitairhvac.com');
  await knex('email_domains').where({ id: d.id }).update({ dmarc_policy: 'quarantine' });
  await ageDomain(knex, d, 70 * DAY);
  const sig = (name) => `<p>${name}<br>Summit Air Heating &amp; Cooling<br>(555) 014-2290</p>`;
  const a = await addAddresses(knex, ws, d, repo, [
    { local: 'service', name: 'Summit Air Service', signature: sig('Service team') },
    { local: 'quotes', name: 'Summit Air Quotes', signature: sig('Jessica Torres') },
    { local: 'billing', name: 'Summit Air Billing', signature: sig('Billing') },
    {
      local: 'mike',
      kind: 'personal',
      name: 'Mike Reynolds',
      userEmail: 'mike@summitairhvac.com',
      signature: sig('Mike Reynolds, Owner'),
    },
  ]);
  let n = 0;
  for (let round = 0; round < 3; round++)
    for (const [i, topic] of SUMMIT_TOPICS.entries()) {
      const [name, address] = CUSTOMERS_US[(i + round * 3) % CUSTOMERS_US.length];
      const unanswered = round === 0 && i < 2;
      await conversation(knex, ws, d, {
        to: topic.labels?.includes('Quotes')
          ? 'quotes'
          : topic.labels?.includes('Billing')
            ? 'billing'
            : 'service',
        from: { name, address: round ? address.replace('@', `+${round}@`) : address },
        subject: round ? `${topic.subject} (#${round + 1})` : topic.subject,
        at: (round * 12 + i * 1.7) * DAY + 3 * HOUR,
        read: !unanswered,
        starred: topic.starred && round === 0,
        labels: topic.labels,
        folder: round === 2 ? 'archive' : undefined,
        closed: round > 0,
        messages: [
          { body: topic.q },
          ...(unanswered
            ? []
            : [{ out: true, by: 'jessica@summitairhvac.com', body: topic.a, after: 2 * HOUR }]),
        ],
      });
      n++;
    }
  await knex('email_addresses').where({ id: a.service.id }).update({ ai_mode: 'approve' });
  log(`  email: ${d.domain} with ${Object.keys(a).length} addresses and ${n} threads`);
}

/** Active, but sending paused after complaints: shows the admin review queue. */
async function seedPaused(knex, log) {
  const ws = await knex('workspaces').where({ slug: 'prime-realty-ng' }).first();
  if (!ws) return;
  const { d, repo } = await setupDomain(knex, ws, 'primerealty.ng');
  await ageDomain(knex, d, 20 * DAY);
  await addAddresses(knex, ws, d, repo, [{ local: 'listings', name: 'Prime Realty Listings' }]);
  // A bulk "new listings" blast that drew complaints.
  const [tid] = await repo.insert('email_threads', {
    public_id: newPublicId(),
    domain_id: d.id,
    subject: 'New 3-bedroom flats in Lekki: from ₦85m',
    counterpart: 'buyers@example.com',
    folder: 'archive',
    last_message_at: ago(2 * DAY),
  });
  for (let i = 0; i < 60; i++) {
    const status = i < 6 ? 'complained' : i < 15 ? 'bounced' : 'delivered';
    await repo.insert('email_messages', {
      public_id: newPublicId(),
      thread_id: tid,
      direction: 'out',
      status,
      from_addr: `listings@${d.domain}`,
      from_name: 'Prime Realty Listings',
      to: JSON.stringify([{ address: `buyer${i}@example.com`, name: '' }]),
      subject: 'New 3-bedroom flats in Lekki: from ₦85m',
      text: 'See our latest listings.',
      html: '<p>See our latest listings.</p>',
      provider_id: `mock_${crypto.randomBytes(9).toString('hex')}`,
      sent_at: ago(2 * DAY + i * 60_000),
      error: status === 'bounced' ? 'Mailbox does not exist (550 5.1.1)' : null,
      created_at: ago(2 * DAY + i * 60_000),
    });
    if (status !== 'delivered')
      await repo.insert('email_suppressions', {
        address: `buyer${i}@example.com`,
        reason: status === 'complained' ? 'complaint' : 'bounce',
      });
  }
  await knex('email_domains')
    .where({ id: d.id })
    .update({
      status: 'paused',
      sending_paused_at: ago(2 * DAY - HOUR),
      pause_reason: 'Spam complaints reached 10% of recent emails (limit 0.3%).',
      review_status: 'pending',
    });
  log(`  email: ${d.domain} (sending paused, waiting for review)`);
}

/** Mid-setup: SPF and MX found, DKIM propagating, DMARC missing. */
async function seedMidSetup(knex, log) {
  const ws = await knex('workspaces').where({ slug: 'harbor-family-dental' }).first();
  if (!ws) return;
  const { d } = await setupDomain(knex, ws, 'harborfamilydental.com', {
    age: 1 * HOUR,
    zone: {
      build: (records) => {
        const zone = zoneFor(records, { skip: ['dmarc'], partial: ['dkim'] });
        // An old record left over from a previous host: the wizard explains what to do with it.
        zone[`TXT harborfamilydental.com`] = [
          ...(zone['TXT harborfamilydental.com'] ?? []),
          'google-site-verification=demo-harbor-1234',
        ];
        return zone;
      },
    },
  });
  await knex('email_domains')
    .where({ id: d.id })
    .update({ created_at: ago(HOUR), last_checked_at: ago(4 * 60_000) });
  log(`  email: ${d.domain} (mid-setup: DNS propagating)`);
}

export async function seedEmail(knex, { log = () => {} } = {}) {
  if (await knex('email_domains').first('id')) return;
  const { setMailDriverFactory } = await import('../../adapters/mail/index.js');
  const { mockMailDriver } = await import('../../adapters/mail/providers.js');
  setMailDriverFactory(() => mockMailDriver());
  try {
    await seedKitchen(knex, log);
    await seedSummit(knex, log);
    await seedPaused(knex, log);
    await seedMidSetup(knex, log);
    // Seeding queued AI reply jobs and notifications for the "new" mail: the demo starts clean.
    await knex('jobs').whereIn('name', ['email.ai_reply', 'email.send']).del();
  } finally {
    setMailDriverFactory();
  }
}
