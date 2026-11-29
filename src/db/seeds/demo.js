/**
 * Demo data: clearly fictional businesses and people (Section 8 of the brief).
 * Idempotent: every entity is looked up by a natural key before insert.
 */
import crypto from 'node:crypto';
import { newPublicId, slugify } from '../../lib/ids.js';
import { sha256 } from '../../lib/crypto.js';
import { base32Encode } from '../../lib/totp.js';
import { countryDefaults } from '../../config/countries.js';

export const DEMO_WORKSPACES = [
  {
    name: "Iya Bisi's Kitchen",
    slug: 'iya-bisis-kitchen',
    industry: 'restaurant',
    country: 'NG',
    plan: 'growth',
    website: 'https://iyabisiskitchen.ng',
    city: 'Surulere, Lagos',
    daysAgo: 118,
    members: [
      { name: 'Bisi Adeyemi', email: 'bisi@iyabisiskitchen.ng', role: 'owner' },
      { name: 'Tunde Bakare', email: 'tunde@iyabisiskitchen.ng', role: 'agent' },
      { name: 'Ngozi Umeh', email: 'ngozi@iyabisiskitchen.ng', role: 'agent' },
    ],
  },
  {
    name: 'GreenBasket Supermarket',
    slug: 'greenbasket-supermarket',
    industry: 'retail',
    country: 'NG',
    plan: 'pro',
    website: 'https://greenbasket.ng',
    city: 'Wuse 2, Abuja',
    daysAgo: 104,
    members: [
      { name: 'Musa Ibrahim', email: 'musa@greenbasket.ng', role: 'owner' },
      { name: 'Chiamaka Eze', email: 'chiamaka@greenbasket.ng', role: 'admin' },
      { name: 'Halima Sani', email: 'halima@greenbasket.ng', role: 'agent' },
      { name: 'Emeka Obi', email: 'emeka@greenbasket.ng', role: 'viewer' },
    ],
  },
  {
    name: 'Adaeze Couture',
    slug: 'adaeze-couture',
    industry: 'fashion',
    country: 'NG',
    plan: 'starter',
    website: 'https://adaezecouture.ng',
    city: 'GRA Phase 2, Port Harcourt',
    agency: true,
    daysAgo: 87,
    members: [{ name: 'Adaeze Okafor', email: 'adaeze@adaezecouture.ng', role: 'owner' }],
  },
  {
    name: 'Prime Realty NG',
    slug: 'prime-realty-ng',
    industry: 'real_estate',
    country: 'NG',
    plan: 'growth',
    website: 'https://primerealty.ng',
    city: 'Lekki Phase 1, Lagos',
    agency: true,
    daysAgo: 76,
    members: [
      { name: 'Femi Johnson', email: 'femi@primerealty.ng', role: 'owner' },
      { name: 'Kemi Alabi', email: 'kemi@primerealty.ng', role: 'agent' },
    ],
  },
  {
    name: 'Summit Air Heating & Cooling',
    slug: 'summit-air-heating-cooling',
    industry: 'home_services',
    country: 'US',
    plan: 'pro',
    website: 'https://summitairhvac.com',
    city: 'Dallas, TX',
    timezone: 'America/Chicago',
    daysAgo: 95,
    members: [
      { name: 'Mike Reynolds', email: 'mike@summitairhvac.com', role: 'owner' },
      { name: 'Jessica Torres', email: 'jessica@summitairhvac.com', role: 'admin' },
      { name: 'Darnell Brooks', email: 'darnell@summitairhvac.com', role: 'agent' },
    ],
  },
  {
    name: 'Harbor Family Dental',
    slug: 'harbor-family-dental',
    industry: 'clinic',
    country: 'US',
    plan: 'growth',
    website: 'https://harborfamilydental.com',
    city: 'Tampa, FL',
    daysAgo: 63,
    settings: { healthcare: { doNotStoreMedicalDetails: true } },
    members: [
      { name: 'Dr. Sarah Chen', email: 'sarah@harborfamilydental.com', role: 'owner' },
      { name: 'Maria Lopez', email: 'maria@harborfamilydental.com', role: 'agent' },
    ],
  },
];

export const AGENCY = {
  name: 'Skyline Digital Agency',
  owner: { name: 'Tolu Martins', email: 'tolu@skylinedigital.ng' },
};

/** Smaller organic sign-ups so admin charts look like a real platform. */
const ORGANIC = [
  ['Mama Put Express', 'NG', 'restaurant', 'Chioma Nwosu'],
  ['Lekki Lash Studio', 'NG', 'salon', 'Funmi Ogunleye'],
  ['Kano Tech Hub', 'NG', 'retail', 'Aminu Bello'],
  ['Ibadan Auto Care', 'NG', 'auto_repair', 'Segun Afolabi'],
  ['Bright Stars Academy', 'NG', 'school', 'Grace Etim'],
  ['Enugu Fresh Foods', 'NG', 'retail', 'Obinna Nnaji'],
  ['Calabar Spa & Wellness', 'NG', 'salon', 'Ekaette Bassey'],
  ['Abeokuta Pharmacy Plus', 'NG', 'clinic', 'Yemi Ojo'],
  ['Jos Hilltop Suites', 'NG', 'real_estate', 'Danjuma Pam'],
  ['Owerri Bridal House', 'NG', 'fashion', 'Ifeoma Ike'],
  ['Benin Legal Partners', 'NG', 'law_firm', 'Osaze Igbinedion'],
  ['Kaduna Cool Repairs', 'NG', 'home_services', 'Usman Garba'],
  ['Lagos Sneaker Plug', 'NG', 'retail', 'Damilola Ade'],
  ['Asaba Eye Clinic', 'NG', 'clinic', 'Nkem Okonji'],
  ['Ikeja Shawarma Spot', 'NG', 'restaurant', 'Rasheed Lawal'],
  ['Lone Star Plumbing', 'US', 'home_services', 'Cody Walker'],
  ['Peachtree Pet Grooming', 'US', 'salon', 'Ashley Morgan'],
  ['Desert Bloom Realty', 'US', 'real_estate', 'Carlos Ramirez'],
  ['Brooklyn Bagel Co', 'US', 'restaurant', 'Rachel Klein'],
  ['Midtown Law Group', 'US', 'law_firm', 'David Park'],
  ['Sunshine Auto Glass', 'US', 'auto_repair', 'Tyler Jenkins'],
  ['Cedar Creek Dental', 'US', 'clinic', 'Lauren Mitchell'],
  ['Greenway Lawn Care', 'US', 'home_services', 'Brandon Hughes'],
  ['Bayou Crawfish Kitchen', 'US', 'restaurant', 'Andre Thibodeaux'],
  ['Northside Montessori', 'US', 'school', 'Emily Foster'],
  ['Accra Style Boutique', 'GH', 'fashion', 'Akosua Mensah'],
  ['Nairobi Bike Works', 'KE', 'retail', 'Wanjiru Kamau'],
  ['Port City Movers', 'NG', 'home_services', 'Tamuno Briggs'],
];

/** Deterministic demo TOTP secret so docs and the screenshot script can compute codes. */
export function demoTotpSecret(label, seedPassword) {
  return base32Encode(
    crypto
      .createHash('sha256')
      .update(`demo-totp:${label}:${seedPassword}`)
      .digest()
      .subarray(0, 20),
  );
}

function daysAgo(n, hour = 10) {
  const d = new Date(Date.now() - n * 86400_000);
  d.setUTCHours(hour, Math.floor(Math.random() * 59), 0, 0);
  return d;
}

function seededRandom(seed) {
  let s = seed;
  return () => {
    s = (s * 1664525 + 1013904223) % 4294967296;
    return s / 4294967296;
  };
}

async function upsertUser(
  knex,
  { name, email, passwordHash, platformRole = null, createdAt = new Date(), verified = true },
) {
  const existing = await knex('users').where({ email }).first();
  if (existing) return existing;
  const [id] = await knex('users').insert({
    public_id: newPublicId(),
    name,
    email,
    password_hash: passwordHash,
    platform_role: platformRole,
    email_verified_at: verified ? createdAt : null,
    referral_code: sha256(email).slice(0, 8).toUpperCase(),
    created_at: createdAt,
    last_login_at: daysAgo(Math.floor(Math.random() * 3)),
  });
  return knex('users').where({ id }).first();
}

async function upsertWorkspace(knex, spec, { planIds, agencyId, ownerId }) {
  const existing = await knex('workspaces').where({ slug: spec.slug }).first();
  if (existing) return existing;
  const defaults = countryDefaults(spec.country);
  const createdAt = daysAgo(spec.daysAgo ?? 30);
  const [id] = await knex('workspaces').insert({
    public_id: newPublicId(),
    name: spec.name,
    slug: spec.slug,
    industry: spec.industry,
    country: spec.country,
    currency: defaults.currency === 'NGN' ? 'NGN' : 'USD',
    timezone: spec.timezone ?? defaults.timezone,
    locale: defaults.locale,
    plan_id: planIds[spec.plan],
    agency_id: spec.agency ? agencyId : null,
    website_url: spec.website ?? null,
    settings: JSON.stringify({
      channels: defaults.channels,
      city: spec.city ?? null,
      ...(spec.settings ?? {}),
    }),
    onboarding: JSON.stringify({
      step: 'done',
      completed: spec.website ? ['business', 'website'] : ['business'],
    }),
    created_by: ownerId,
    created_at: createdAt,
  });
  return knex('workspaces').where({ id }).first();
}

export async function seedDemo(knex, { passwordHash, seedPassword, log = () => {} }) {
  const plans = await knex('plans').select('id', 'code');
  const planIds = Object.fromEntries(plans.map((p) => [p.code, p.id]));
  const rand = seededRandom(42);

  // Agency
  const agencyOwner = await upsertUser(knex, {
    ...AGENCY.owner,
    passwordHash,
    createdAt: daysAgo(90),
  });
  let agency = await knex('agencies').where({ name: AGENCY.name }).first();
  if (!agency) {
    const [id] = await knex('agencies').insert({
      public_id: newPublicId(),
      name: AGENCY.name,
      owner_user_id: agencyOwner.id,
      branding: JSON.stringify({ primaryColor: '#0ea5e9' }),
      created_at: daysAgo(90),
    });
    agency = await knex('agencies').where({ id }).first();
  }

  const accounts = [];
  for (const spec of DEMO_WORKSPACES) {
    const users = [];
    for (const m of spec.members) {
      users.push({
        ...m,
        user: await upsertUser(knex, {
          name: m.name,
          email: m.email,
          passwordHash,
          createdAt: daysAgo(spec.daysAgo),
        }),
      });
    }
    const owner = users.find((u) => u.role === 'owner').user;
    const ws = await upsertWorkspace(knex, spec, {
      planIds,
      agencyId: agency.id,
      ownerId: owner.id,
    });
    for (const u of users) {
      await knex('workspace_members')
        .insert({
          workspace_id: ws.id,
          user_id: u.user.id,
          role: u.role,
          created_at: ws.created_at,
        })
        .onConflict(['workspace_id', 'user_id'])
        .ignore();
    }
    if (spec.agency) {
      await knex('workspace_members')
        .insert({ workspace_id: ws.id, user_id: agencyOwner.id, role: 'admin', via_agency: true })
        .onConflict(['workspace_id', 'user_id'])
        .ignore();
    }
    accounts.push({ workspace: spec.name, plan: spec.plan, members: spec.members });

    // A pending invitation, so the Team page shows that state.
    const inviteEmail = `new.hire@${spec.website ? new URL(spec.website).hostname : 'example.com'}`;
    if (!(await knex('invitations').where({ workspace_id: ws.id, email: inviteEmail }).first())) {
      await knex('invitations').insert({
        public_id: newPublicId(),
        workspace_id: ws.id,
        email: inviteEmail,
        role: 'agent',
        token_hash: sha256(`demo-invite:${ws.slug}`),
        invited_by: owner.id,
        expires_at: new Date(Date.now() + 5 * 86400_000),
      });
    }

    // Notifications for every member.
    if (!(await knex('notifications').where({ workspace_id: ws.id }).first())) {
      const notes = [
        {
          type: 'system.welcome',
          title: `Welcome to your workspace, ${owner.name.split(' ')[0]}!`,
          body: 'Finish the setup checklist to go live on every channel.',
          link: '',
          at: spec.daysAgo,
        },
        {
          type: 'team.joined',
          title: `${users[users.length - 1].name} joined the team`,
          body: null,
          link: 'settings/team',
          at: Math.max(1, spec.daysAgo - 3),
        },
        {
          type: 'system.tip',
          title: 'Tip: turn on two-factor authentication',
          body: 'Protect your account with an authenticator app.',
          link: 'settings/security',
          at: 2,
        },
      ];
      for (const u of users) {
        for (const [i, n] of notes.entries()) {
          await knex('notifications').insert({
            public_id: newPublicId(),
            workspace_id: ws.id,
            user_id: u.user.id,
            type: n.type,
            title: n.title,
            body: n.body,
            link: n.link,
            read_at: i === 0 ? daysAgo(n.at - 1) : null,
            created_at: daysAgo(n.at),
          });
        }
      }
    }

    // Audit trail
    if (!(await knex('audit_logs').where({ workspace_id: ws.id }).first())) {
      await knex('audit_logs').insert([
        {
          actor_id: owner.id,
          workspace_id: ws.id,
          action: 'workspace.created',
          target_type: 'workspace',
          target_id: ws.public_id,
          ip: '102.89.34.11',
          created_at: daysAgo(spec.daysAgo),
        },
        ...users
          .filter((u) => u.role !== 'owner')
          .map((u) => ({
            actor_id: owner.id,
            workspace_id: ws.id,
            action: 'member.invited',
            target_type: 'invitation',
            meta: JSON.stringify({ email: u.email, role: u.role }),
            ip: '102.89.34.11',
            created_at: daysAgo(spec.daysAgo - 2),
          })),
        {
          actor_id: owner.id,
          workspace_id: ws.id,
          action: 'workspace.updated',
          meta: JSON.stringify({ fields: ['websiteUrl', 'industry'] }),
          ip: '102.89.34.11',
          created_at: daysAgo(spec.daysAgo - 1),
        },
      ]);
    }

    // Login history over the last 30 days
    if (!(await knex('login_history').where({ user_id: owner.id }).first())) {
      const rows = [];
      for (const u of users) {
        for (let d = 30; d >= 0; d -= 1 + Math.floor(rand() * 4)) {
          rows.push({
            user_id: u.user.id,
            email: u.email,
            ip:
              spec.country === 'NG'
                ? `102.89.${Math.floor(rand() * 200)}.${Math.floor(rand() * 250)}`
                : `72.14.${Math.floor(rand() * 200)}.${Math.floor(rand() * 250)}`,
            user_agent:
              rand() > 0.5
                ? 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148'
                : 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/141.0 Safari/537.36',
            success: true,
            created_at: daysAgo(d, 7 + Math.floor(rand() * 12)),
          });
        }
      }
      rows.push({
        user_id: owner.id,
        email: owner.email,
        ip: '197.210.53.4',
        user_agent: 'Mozilla/5.0 (Linux; Android 14) Chrome/141.0 Mobile',
        success: false,
        reason: 'INVALID_CREDENTIALS',
        created_at: daysAgo(4, 22),
      });
      await knex('login_history').insert(rows);
    }
  }

  // Organic sign-ups spread over the last 60 days (mostly Free).
  // Growth curve: sign-ups cluster towards recent weeks, with natural day-to-day noise.
  const signupDays = ORGANIC.map(() => 1 + Math.floor(Math.pow(rand(), 1.6) * 57)).sort(
    (x, y) => y - x,
  );
  for (const [i, [name, country, industry, person]] of ORGANIC.entries()) {
    const slug = slugify(name);
    const email = `${person.split(' ')[0].toLowerCase()}@${slug.replace(/-/g, '')}.example`;
    const createdAt = daysAgo(signupDays[i], 7 + Math.floor(rand() * 13));
    const user = await upsertUser(knex, {
      name: person,
      email,
      passwordHash,
      createdAt,
      verified: i % 5 !== 0,
    });
    await upsertWorkspace(
      knex,
      {
        name,
        slug,
        industry,
        country,
        plan: i % 6 === 0 ? 'starter' : i % 9 === 0 ? 'growth' : 'free',
        daysAgo: signupDays[i],
      },
      { planIds, agencyId: null, ownerId: user.id },
    ).then((ws) =>
      knex('workspace_members')
        .insert({ workspace_id: ws.id, user_id: user.id, role: 'owner' })
        .onConflict(['workspace_id', 'user_id'])
        .ignore(),
    );
  }
  // One suspended workspace for the admin list.
  await knex('workspaces').where({ slug: 'port-city-movers' }).update({ status: 'suspended' });

  log(
    `  demo: ${DEMO_WORKSPACES.length} showcase workspaces, ${ORGANIC.length} organic sign-ups, agency "${AGENCY.name}"`,
  );
  return { accounts, agencyOwner: AGENCY.owner, seedPassword };
}

/** Job, email and contact-form history for the admin screens. */
export async function seedActivity(knex, { renderTemplate }) {
  if (await knex('email_logs').first()) return;
  const owners = await knex('users as u')
    .join('workspace_members as m', 'm.user_id', 'u.id')
    .where('m.role', 'owner')
    .limit(12)
    .select('u.name', 'u.email', 'u.created_at');
  for (const [i, o] of owners.entries()) {
    const { subject, html } = await renderTemplate(i % 3 === 0 ? 'verify_email' : 'welcome', {
      name: o.name,
      workspace: 'your workspace',
      buttonUrl: 'https://example.com',
      buttonLabel: i % 3 === 0 ? 'Confirm my email' : 'Open my dashboard',
    });
    await knex('email_logs').insert({
      template: i % 3 === 0 ? 'verify_email' : 'welcome',
      to_email: o.email,
      subject,
      driver: 'mock',
      status: 'sent',
      provider_id: `mock_${i}`,
      preview_html: html,
      created_at: new Date(Date.now() - i * 3600_000),
    });
  }
  await knex('email_logs').insert({
    template: 'reset_password',
    to_email: 'cody@lonestarplumbing.example',
    subject: 'Reset your password',
    driver: 'mock',
    status: 'failed',
    error: '550 5.1.1 Recipient address rejected (demo)',
    created_at: new Date(Date.now() - 5 * 3600_000),
  });

  const now = Date.now();
  const jobs = [];
  for (let i = 0; i < 18; i++) {
    jobs.push({
      name: i % 4 === 0 ? 'system.prune' : 'mail.send',
      queue: i % 4 === 0 ? 'default' : 'email',
      payload: JSON.stringify({ demo: true }),
      status: 'done',
      attempts: 1,
      run_at: new Date(now - i * 1800_000),
      finished_at: new Date(now - i * 1800_000 + 900),
      created_at: new Date(now - i * 1800_000),
    });
  }
  jobs.push({
    name: 'mail.send',
    queue: 'email',
    payload: JSON.stringify({
      template: 'reset_password',
      to: 'cody@lonestarplumbing.example',
      vars: { name: 'Cody' },
    }),
    status: 'dead',
    attempts: 6,
    max_attempts: 6,
    last_error: 'Error: 550 5.1.1 Recipient address rejected (demo)',
    run_at: new Date(now - 5 * 3600_000),
    finished_at: new Date(now - 4 * 3600_000),
    created_at: new Date(now - 6 * 3600_000),
  });
  await knex('jobs').insert(jobs);

  await knex('contact_messages').insert([
    {
      name: 'Olumide Badmus',
      email: 'olumide@lagoseventhall.example',
      company: 'Lagos Event Hall',
      message:
        'Hi, can your AI take bookings for our event hall over WhatsApp? We get 200+ enquiries a week.',
      ip: '102.89.40.2',
      created_at: new Date(now - 2 * 86400_000),
    },
    {
      name: 'Jenna Wright',
      email: 'jenna@wrightroofing.example',
      company: 'Wright Roofing',
      message:
        'Looking for an AI receptionist that can transfer emergency leak calls to our on-call tech. Do you support that?',
      ip: '72.14.8.9',
      created_at: new Date(now - 86400_000),
    },
    {
      name: 'Ahmed Yusuf',
      email: 'ahmed@kanomart.example',
      company: 'Kano Mart',
      message: 'Do you offer an agency plan in Naira? I manage 8 shops.',
      ip: '102.89.12.77',
      status: 'read',
      created_at: new Date(now - 5 * 86400_000),
    },
  ]);
}
