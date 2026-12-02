/**
 * Phase 10 demo billing: subscriptions with months of paid invoices and saved (demo) cards for the
 * showcase businesses, Skyline Digital Agency's own Agency-plan workspace managing its clients,
 * organic sign-ups on trial / free / past due / canceling, coupons, add-ons, a top-up, referrals
 * with commissions and a payout request. Fictional data only. Idempotent.
 */
import crypto from 'node:crypto';
import { newPublicId } from '../../lib/ids.js';
import { encrypt } from '../../lib/crypto.js';

const DAY = 86400_000;
const json = (v) => (typeof v === 'string' ? JSON.parse(v) : v);
const addMonths = (d, n) => {
  const x = new Date(d);
  x.setUTCMonth(x.getUTCMonth() + n);
  return x;
};
const price = (plan, interval, cur) => Number(json(plan.prices)?.[cur]?.[interval] ?? 0);

let seq = 0;
async function invoice(
  knex,
  ws,
  {
    plan,
    currency,
    interval,
    paidAt,
    kind,
    status = 'paid',
    lines = null,
    attempts = 0,
    lastError = null,
  },
) {
  seq++;
  const amount = price(plan, interval, currency);
  const l = lines ?? [
    {
      kind: 'plan',
      description: `${plan.name} plan (${interval})`,
      quantity: 1,
      unitAmount: amount,
      amount,
    },
  ];
  const subtotal = l.reduce((s, x) => s + x.amount, 0);
  const [id] = await knex('invoices').insert({
    public_id: newPublicId(),
    workspace_id: ws.id,
    number: `INV-${new Date(paidAt).getUTCFullYear()}-${String(seq).padStart(5, '0')}`,
    status,
    kind,
    currency,
    subtotal,
    total: subtotal,
    amount_paid: status === 'paid' ? subtotal : 0,
    lines: JSON.stringify(l),
    customer: JSON.stringify({ name: ws.name, email: null }),
    seller: JSON.stringify({
      name: 'Answa Technologies Ltd (demo)',
      brand: 'Answa',
      address: 'Yaba, Lagos, Nigeria',
      taxName: 'VAT',
      taxRate: 0,
    }),
    meta: JSON.stringify({
      action: kind === 'renewal' ? 'renewal' : 'subscribe',
      planPaid: amount,
    }),
    period_start: paidAt,
    period_end: addMonths(paidAt, interval === 'yearly' ? 12 : 1),
    due_at: paidAt,
    paid_at: status === 'paid' ? paidAt : null,
    pay_token: crypto.randomBytes(16).toString('hex'),
    attempts,
    last_error: lastError,
    created_at: paidAt,
  });
  if (status === 'paid')
    await knex('billing_payments').insert({
      public_id: newPublicId(),
      workspace_id: ws.id,
      invoice_id: id,
      gateway: 'demo',
      reference: `seed_${newPublicId().toLowerCase()}`,
      method: kind === 'renewal' ? 'saved' : 'checkout',
      status: 'succeeded',
      amount: subtotal,
      currency,
      paid_at: paidAt,
      created_at: paidAt,
    });
  return id;
}

async function card(knex, ws, { brand = 'visa', last4 = '4242', gateway = 'demo' } = {}) {
  const [id] = await knex('payment_methods').insert({
    public_id: newPublicId(),
    workspace_id: ws.id,
    gateway,
    token_enc: encrypt(JSON.stringify({ token: `demo_${last4}_${ws.id}` })),
    brand,
    last4,
    exp_month: 9,
    exp_year: new Date().getUTCFullYear() + 2,
    is_default: true,
  });
  return id;
}

/** months: how many monthly invoices were paid; the current period started `startedDaysAgo` ago. */
async function paying(
  knex,
  ws,
  plan,
  { months = 4, interval = 'monthly', startedDaysAgo = 12, brand, last4, extra = {} },
) {
  const currency = ['NGN', 'USD'].includes(ws.currency) ? ws.currency : 'USD';
  const start = new Date(Date.now() - startedDaysAgo * DAY);
  const methodId = await card(knex, ws, { brand, last4 });
  const count = interval === 'yearly' ? 1 : months;
  for (let i = count - 1; i >= 0; i--)
    await invoice(knex, ws, {
      plan,
      currency,
      interval,
      paidAt: addMonths(start, -i * (interval === 'yearly' ? 12 : 1)),
      kind: i === count - 1 ? 'subscription' : 'renewal',
    });
  await knex('subscriptions').insert({
    public_id: newPublicId(),
    workspace_id: ws.id,
    plan_id: plan.id,
    interval,
    currency,
    status: 'active',
    current_period_start: start,
    current_period_end: addMonths(start, interval === 'yearly' ? 12 : 1),
    payment_method_id: methodId,
    ...extra,
  });
  await knex('workspaces').where({ id: ws.id }).update({ plan_id: plan.id, trial_ends_at: null });
}

/** Billing alerts history (D-079): owners of past-due and trialing workspaces with verified phones. */
async function seedOutreach(knex) {
  const subs = await knex('subscriptions')
    .join('workspaces', 'workspaces.id', 'subscriptions.workspace_id')
    .whereIn('subscriptions.status', ['past_due', 'trialing'])
    .orderBy('subscriptions.id')
    .limit(6)
    .select('subscriptions.*', 'workspaces.name', 'workspaces.currency as ws_currency');
  let n = 0;
  for (const s of subs) {
    n++;
    const m = await knex('workspace_members')
      .where({ workspace_id: s.workspace_id, role: 'owner' })
      .first('user_id');
    if (!m) continue;
    const phone = `+234803555${String(2000 + n).padStart(4, '0')}`;
    await knex('users')
      .where({ id: m.user_id })
      .update({ phone_e164: phone, phone_verified_at: new Date(Date.now() - 20 * DAY) });
    const cur = s.ws_currency === 'USD' ? 'USD' : 'NGN';
    const at = (h) => new Date(Date.now() - h * 3600_000);
    const row = (x) =>
      knex('billing_outreach').insert({
        public_id: newPublicId(),
        workspace_id: s.workspace_id,
        user_id: m.user_id,
        to_e164: phone,
        currency: cur,
        provider: 'demo',
        ...x,
      });
    if (s.status === 'trialing') {
      await row({
        issue_key: `trial:${s.id}`,
        reason: 'trial_ending',
        kind: n % 2 ? 'whatsapp' : 'sms',
        status: 'sent',
        cost_minor: n % 2 ? (cur === 'NGN' ? 1000 : 2) : cur === 'NGN' ? 500 : 1,
        summary: `Your free trial for ${s.name} ends soon. Choose a plan to keep its features.`,
        created_at: at(6 + n),
      });
      continue;
    }
    const issue = `invoice:seed:${s.id}`;
    await row({
      issue_key: issue,
      reason: 'payment_failed',
      kind: 'whatsapp',
      status: 'sent',
      cost_minor: cur === 'NGN' ? 1000 : 2,
      created_at: at(26),
    });
    const answered = n % 2 === 1;
    const transcript = answered
      ? [
          {
            role: 'ai',
            text: `Hello, this is the automated billing assistant, calling about ${s.name}. Your payment didn’t go through. Would you like me to text you the payment link now?`,
          },
          { role: 'owner', text: 'Why did it fail?' },
          {
            role: 'ai',
            text: 'Your bank or card provider declined it. That usually means the card has expired, has a limit, or needs confirming. Would you like me to text you the link?',
          },
          { role: 'owner', text: 'Yes, send it on WhatsApp' },
          {
            role: 'ai',
            text: 'Done. I’ve sent the link by WhatsApp to this number. Is there anything else I can help with?',
          },
          { role: 'owner', text: 'Can someone call me tomorrow about a refund?' },
          {
            role: 'ai',
            text: 'No problem. I’ve noted that you’d like a call back from our team. Goodbye!',
          },
        ]
      : [];
    await row({
      issue_key: issue,
      reason: 'payment_failed',
      kind: 'call',
      status: answered ? 'completed' : 'no_answer',
      duration_s: answered ? 94 : 0,
      cost_minor: answered ? (cur === 'NGN' ? 6000 : 10) : 0,
      transcript: JSON.stringify(transcript),
      actions: JSON.stringify(answered ? ['asked_why', 'link_sent', 'callback'] : []),
      summary: answered
        ? 'Answered; asked why it failed, sent the payment link, asked for a call back.'
        : 'Not answered.',
      callback_requested_at: answered ? at(25) : null,
      answered_at: answered ? at(25.9) : null,
      ended_at: at(25.8),
      created_at: at(25.95),
    });
    if (answered)
      await row({
        issue_key: issue,
        reason: 'pay_link',
        kind: 'whatsapp',
        status: 'sent',
        cost_minor: cur === 'NGN' ? 1000 : 2,
        created_at: at(25.9),
      });
  }
}

export async function seedBilling(knex, { log = () => {} } = {}) {
  if (await knex('subscriptions').first('id')) return;
  const plans = Object.fromEntries((await knex('plans')).map((p) => [p.code, p]));
  const by = (slug) => knex('workspaces').where({ slug }).whereNull('deleted_at').first();

  // Coupons
  await knex('billing_coupons').insert([
    {
      public_id: newPublicId(),
      code: 'LAUNCH20',
      name: 'Launch offer',
      percent_off: 20,
      duration: 'repeating',
      duration_months: 3,
      redemptions: 4,
    },
    {
      public_id: newPublicId(),
      code: 'STAY30',
      name: 'Retention: 30% for 3 months',
      percent_off: 30,
      duration: 'repeating',
      duration_months: 3,
      is_retention: true,
      redemptions: 1,
    },
    {
      public_id: newPublicId(),
      code: 'NAIJA5K',
      name: '₦5,000 off the first month',
      amount_off: JSON.stringify({ NGN: 500000 }),
      duration: 'once',
      max_redemptions: 100,
      redemptions: 12,
    },
  ]);
  const stay = await knex('billing_coupons').where({ code: 'STAY30' }).first();

  // Showcase businesses
  const bisi = await by('iya-bisis-kitchen');
  if (bisi) await paying(knex, bisi, plans.growth, { months: 5, startedDaysAgo: 9 });
  const gb = await by('greenbasket-supermarket');
  if (gb) {
    await paying(knex, gb, plans.pro, {
      months: 6,
      startedDaysAgo: 20,
      brand: 'mastercard',
      last4: '5531',
      extra: { allow_overage: true },
    });
    await knex('workspace_addons').insert({
      workspace_id: gb.id,
      addon_key: 'extra_seat',
      quantity: 2,
    });
    const cur = new Date().toISOString().slice(0, 7);
    await knex('credit_grants').insert({
      workspace_id: gb.id,
      metric: 'ai_messages',
      amount: 1000,
      period: cur,
      source: 'topup',
      note: '1 × 1,000 AI messages',
    });
  }
  const summit = await by('summit-air-heating-cooling');
  if (summit)
    await paying(knex, summit, plans.pro, {
      interval: 'yearly',
      startedDaysAgo: 75,
      brand: 'amex',
      last4: '1005',
    });
  const harbor = await by('harbor-family-dental');
  if (harbor)
    await paying(knex, harbor, plans.growth, {
      months: 3,
      startedDaysAgo: 26,
      extra: { coupon_id: stay.id, coupon_periods_left: 2, cancel_reason: 'too_expensive' },
    });

  // Skyline Digital Agency: its own Agency-plan workspace manages Adaeze Couture and Prime Realty.
  const agency = await knex('agencies').where({ name: 'Skyline Digital Agency' }).first();
  if (agency) {
    const ownerId = agency.owner_user_id;
    const [wsId] = await knex('workspaces').insert({
      public_id: newPublicId(),
      name: 'Skyline Digital Agency',
      slug: 'skyline-digital-agency',
      industry: 'agency',
      country: 'NG',
      currency: 'NGN',
      timezone: 'Africa/Lagos',
      locale: 'en-NG',
      plan_id: plans.agency.id,
      agency_id: agency.id,
      settings: JSON.stringify({ channels: ['web', 'whatsapp'] }),
      onboarding: JSON.stringify({
        step: 'done',
        completed: ['business', 'website', 'channels', 'install'],
      }),
      created_by: ownerId,
      created_at: new Date(Date.now() - 90 * DAY),
    });
    await knex('workspace_members').insert({ workspace_id: wsId, user_id: ownerId, role: 'owner' });
    await knex('agencies')
      .where({ id: agency.id })
      .update({
        billing_workspace_id: wsId,
        branding: JSON.stringify({
          name: 'Skyline Desk',
          primaryColor: '#0ea5e9',
          supportEmail: 'help@skylinedigital.example',
        }),
        custom_domain: 'desk.skylinedigital.example',
        domain_status: 'pending',
        hide_platform_branding: true,
      });
    const aws = await knex('workspaces').where({ id: wsId }).first();
    await paying(knex, aws, plans.agency, {
      months: 3,
      startedDaysAgo: 14,
      brand: 'visa',
      last4: '4081',
    });
    // Client wholesale lines on the agency's invoices.
    const clients = await knex('workspaces').where({ agency_id: agency.id }).whereNot('id', wsId);
    const prices = { starter: 1500000, growth: 3500000 };
    for (const c of clients) {
      const plan = await knex('plans').where({ id: c.plan_id }).first('code');
      const s = json(c.settings) ?? {};
      s.agency = { clientPrice: Math.round((prices[plan.code] ?? 3500000) * 1.3) };
      await knex('workspaces')
        .where({ id: c.id })
        .update({ settings: JSON.stringify(s), trial_ends_at: null });
      await knex('subscriptions').insert({
        public_id: newPublicId(),
        workspace_id: c.id,
        plan_id: c.plan_id,
        currency: 'NGN',
        status: 'agency',
      });
    }
  }

  // Organic sign-ups: a realistic mix of states.
  const organic = await knex('workspaces as w')
    .join('plans as p', 'p.id', 'w.plan_id')
    .leftJoin('subscriptions as s', 's.workspace_id', 'w.id')
    .whereNull('s.id')
    .whereNull('w.deleted_at')
    .orderBy('w.id')
    .select('w.*', 'p.code as plan_code');
  let i = 0;
  for (const w of organic) {
    i++;
    const currency = ['NGN', 'USD'].includes(w.currency) ? w.currency : 'USD';
    if (w.plan_code === 'free') {
      if (i % 5 === 0) {
        // On trial of Starter.
        await knex('workspaces')
          .where({ id: w.id })
          .update({
            plan_id: plans.starter.id,
            trial_ends_at: new Date(Date.now() + (3 + (i % 9)) * DAY),
          });
        await knex('subscriptions').insert({
          public_id: newPublicId(),
          workspace_id: w.id,
          plan_id: plans.starter.id,
          currency,
          status: 'trialing',
          trial_end: new Date(Date.now() + (3 + (i % 9)) * DAY),
          current_period_start: new Date(Date.now() - 10 * DAY),
          current_period_end: new Date(Date.now() + (3 + (i % 9)) * DAY),
        });
      } else
        await knex('subscriptions').insert({
          public_id: newPublicId(),
          workspace_id: w.id,
          plan_id: w.plan_id,
          currency,
          status: 'free',
        });
      continue;
    }
    const plan = plans[w.plan_code];
    if (i % 7 === 0) {
      // Renewal declined: past due with a retry scheduled.
      await paying(knex, w, plan, { months: 2, startedDaysAgo: 33, last4: '0002' });
      await knex('subscriptions')
        .where({ workspace_id: w.id })
        .update({
          status: 'past_due',
          dunning_attempts: 1,
          next_attempt_at: new Date(Date.now() + 2 * DAY),
          grace_until: new Date(Date.now() + 4 * DAY),
          current_period_start: new Date(Date.now() - 33 * DAY),
          current_period_end: new Date(Date.now() - 3 * DAY),
        });
      await invoice(knex, w, {
        plan,
        currency,
        interval: 'monthly',
        paidAt: new Date(Date.now() - 3 * DAY),
        kind: 'renewal',
        status: 'open',
        attempts: 1,
        lastError: 'Card declined (demo)',
      });
    } else if (i % 4 === 0) {
      await paying(knex, w, plan, {
        months: 2,
        startedDaysAgo: 18,
        extra: {
          cancel_at_period_end: true,
          canceled_at: new Date(Date.now() - 2 * DAY),
          cancel_reason: 'temporary',
        },
      });
    } else await paying(knex, w, plan, { months: 1 + (i % 4), startedDaysAgo: 3 + ((i * 7) % 25) });
  }

  await seedOutreach(knex);

  // Referrals: Bisi recommended two businesses; one pays.
  const bisiOwner =
    bisi &&
    (await knex('workspace_members')
      .where({ workspace_id: bisi.id, role: 'owner' })
      .first('user_id'));
  if (bisiOwner) {
    await knex('users').where({ id: bisiOwner.user_id }).update({ referral_code: 'BISIKITCH' });
    const referred = organic.filter((w) => w.plan_code !== 'free').slice(0, 2);
    for (const [k, w] of referred.entries()) {
      const [rid] = await knex('referrals').insert({
        referrer_user_id: bisiOwner.user_id,
        workspace_id: w.id,
        status: k === 0 ? 'converted' : 'signed_up',
        converted_at: k === 0 ? new Date(Date.now() - 60 * DAY) : null,
        created_at: new Date(Date.now() - 70 * DAY),
      });
      if (k !== 0) continue;
      const invs = await knex('invoices')
        .where({ workspace_id: w.id, status: 'paid' })
        .orderBy('id');
      for (const [n, inv] of invs.entries()) {
        const old = Date.now() - new Date(inv.paid_at).getTime() > 30 * DAY;
        const paidOut = old && n === 0;
        const payoutId = paidOut
          ? (
              await knex('payouts').insert({
                public_id: newPublicId(),
                user_id: bisiOwner.user_id,
                amount: Math.round(Number(inv.total) * 0.2),
                currency: inv.currency,
                details_enc: encrypt(
                  JSON.stringify({
                    bankName: 'GTBank',
                    accountNumber: '0123456789',
                    accountName: 'Bisi Adeyemi',
                  }),
                ),
                status: 'paid',
                admin_note: 'Bank transfer',
                processed_at: new Date(Date.now() - 20 * DAY),
                created_at: new Date(Date.now() - 22 * DAY),
              })
            )[0]
          : null;
        await knex('referral_commissions').insert({
          payout_id: payoutId,
          referral_id: rid,
          user_id: bisiOwner.user_id,
          invoice_id: inv.id,
          amount: Math.round(Number(inv.total) * 0.2),
          currency: inv.currency,
          status: old ? (n === 0 ? 'paid' : 'available') : 'pending',
          available_at: new Date(new Date(inv.paid_at).getTime() + 30 * DAY),
        });
      }
    }
  }
  const subs = await knex('subscriptions').groupBy('status').select('status').count({ n: '*' });
  log(
    `  billing: ${subs.map((s) => `${s.n} ${s.status}`).join(', ')}; agency "Skyline Digital Agency" with its clients`,
  );
}
