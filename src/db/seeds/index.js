/**
 * Seed entry point (npm run seed / seed:fresh). Idempotent.
 *  1. base: plans, settings, feature flags, email templates, legal pages
 *  2. platform staff (super admin from SEED_ADMIN_*)
 *  3. demo data (unless --no-demo / NODE_ENV=test)
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { env } from '../../config/env.js';
import { hashPassword } from '../../lib/password.js';
import { FEATURE_FLAGS } from '../../config/defaults.js';
import { DEFAULT_TEMPLATES } from '../../modules/mail/templates.js';
import { PLANS } from './plans.js';
import { legalPages } from './legal.js';
import { seedDemo, seedActivity, demoTotpSecret, DEMO_WORKSPACES, AGENCY } from './demo.js';
import { totp } from '../../lib/totp.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

const BRANDING = {
  name: 'Zatai',
  tagline: 'The AI front desk for growing businesses.',
  primaryColor: '#4f46e5',
  accentColor: '#10b981',
  supportEmail: 'support@zatai.com.ng',
  supportWhatsapp: '+234 800 000 0000',
  defaultCurrency: 'NGN',
  defaultLocale: 'en-NG',
  legalEntity: 'Zatai Technologies Ltd',
  address: 'Yaba, Lagos, Nigeria',
};

/**
 * Give existing plans the limit keys added since they were created (e.g. Business Email's
 * email_domains / email_addresses), using the built-in defaults. Keys already set (including
 * an admin's edits, and 0) are never changed; plans not in PLANS are left alone.
 * @returns {Promise<string[]>} codes of the plans that changed
 */
export async function backfillPlanLimits(knex) {
  const changed = [];
  const rows = await knex('plans').whereIn(
    'code',
    PLANS.map((p) => p.code),
  );
  for (const row of rows) {
    const def = PLANS.find((p) => p.code === row.code);
    const limits = (typeof row.limits === 'string' ? JSON.parse(row.limits) : row.limits) ?? {};
    const missing = Object.entries(def.limits).filter(([k]) => limits[k] === undefined);
    if (!missing.length) continue;
    await knex('plans')
      .where({ id: row.id })
      .update({ limits: JSON.stringify({ ...limits, ...Object.fromEntries(missing) }) });
    changed.push(row.code);
  }
  return changed;
}

export async function seedBase(knex, { log = () => {} } = {}) {
  for (const p of PLANS) {
    const row = {
      code: p.code,
      name: p.name,
      tagline: p.tagline,
      prices: JSON.stringify(p.prices),
      limits: JSON.stringify(p.limits),
      highlights: JSON.stringify(p.highlights),
      trial_days: p.trial_days,
      is_public: true,
      is_agency: Boolean(p.is_agency),
      sort: p.sort,
    };
    await knex('plans')
      .insert(row)
      .onConflict('code')
      .merge([
        'name',
        'tagline',
        'prices',
        'limits',
        'highlights',
        'trial_days',
        'is_agency',
        'sort',
      ]);
  }

  // Branding is only written if not already set, so admin edits survive re-seeding.
  if (!(await knex('platform_settings').where({ key: 'branding' }).first())) {
    await knex('platform_settings').insert({ key: 'branding', value: JSON.stringify(BRANDING) });
  }
  if (!(await knex('platform_settings').where({ key: 'email' }).first())) {
    await knex('platform_settings').insert({
      key: 'email',
      value: JSON.stringify({
        driver: 'auto',
        fromName: BRANDING.name,
        fromEmail: 'no-reply@answa.test',
        replyTo: BRANDING.supportEmail,
      }),
    });
  }

  for (const f of FEATURE_FLAGS) {
    await knex('feature_flags')
      .insert({
        key: f.key,
        scope: 'global',
        scope_id: 0,
        enabled: true,
        coming_soon: f.comingSoon,
        label: f.label,
      })
      .onConflict(['key', 'scope', 'scope_id'])
      .merge(['label']);
  }

  for (const t of DEFAULT_TEMPLATES) {
    await knex('email_templates')
      .insert({
        key: t.key,
        name: t.name,
        subject: t.subject,
        body_html: t.body_html,
        variables: JSON.stringify(t.variables),
      })
      .onConflict('key')
      .merge(['name', 'variables']);
  }

  const branding = JSON.parse(
    JSON.stringify((await knex('platform_settings').where({ key: 'branding' }).first()).value),
  );
  const b = typeof branding === 'string' ? JSON.parse(branding) : branding;
  for (const page of legalPages({ brand: b.name, entity: b.legalEntity, email: b.supportEmail })) {
    await knex('legal_pages')
      .insert({
        slug: page.slug,
        title: page.title,
        body_html: page.body,
        effective_at: new Date('2026-11-01T00:00:00Z'),
      })
      .onConflict('slug')
      .ignore();
  }
  log(
    `  base: ${PLANS.length} plans, ${FEATURE_FLAGS.length} feature flags, ${DEFAULT_TEMPLATES.length} email templates, legal pages`,
  );
}

export async function seedStaff(knex, { log = () => {} } = {}) {
  if (!env.SEED_ADMIN_PASSWORD) {
    log('  staff: SEED_ADMIN_PASSWORD not set, skipping super admin');
    return null;
  }
  const staff = [
    { name: 'Platform Owner', email: env.SEED_ADMIN_EMAIL, role: 'owner', label: 'admin' },
    {
      name: 'Support Agent',
      email: env.SEED_ADMIN_EMAIL.replace(/^[^@]+/, 'support'),
      role: 'support',
      label: 'support',
    },
  ];
  const out = [];
  for (const s of staff) {
    let user = await knex('users').where({ email: s.email }).first();
    if (!user) {
      const { newPublicId } = await import('../../lib/ids.js');
      const [id] = await knex('users').insert({
        public_id: newPublicId(),
        name: s.name,
        email: s.email,
        password_hash: await hashPassword(env.SEED_ADMIN_PASSWORD),
        platform_role: s.role,
        email_verified_at: new Date(),
        created_at: new Date(Date.now() - 120 * 86400_000),
      });
      user = await knex('users').where({ id }).first();
    }
    const secret = demoTotpSecret(s.label, env.SEED_ADMIN_PASSWORD);
    const { encrypt, sha256 } = await import('../../lib/crypto.js');
    // Outside production the code comes from `npm run totp`. In production this secret would be
    // derivable from the password, so staff set up their own 2FA at first sign-in instead.
    if (
      env.NODE_ENV !== 'production' &&
      !(await knex('two_factor').where({ user_id: user.id }).first())
    ) {
      await knex('two_factor').insert({
        user_id: user.id,
        secret_enc: encrypt(secret),
        enabled_at: new Date(),
        recovery_codes: JSON.stringify(
          ['admin-rc01', 'admin-rc02', 'admin-rc03'].map((c) => sha256(c)),
        ),
      });
    }
    out.push({ ...s, secret });
  }
  log(
    `  staff: ${out.map((s) => s.email).join(', ')} (${env.NODE_ENV === 'production' ? 'set up 2FA at first sign-in' : '2FA on'})`,
  );
  return out;
}

async function writeDemoAccounts(staff) {
  const pw = env.SEED_DEMO_PASSWORD;
  const lines = [
    '# Demo accounts',
    '',
    'Generated by `npm run seed`. All businesses and people are fictional. Never use these on a public deployment.',
    '',
    '## Platform staff (2FA required)',
    '',
    `Password: the \`SEED_ADMIN_PASSWORD\` value from \`.env\`. Get the current 6-digit code with \`npm run totp -- admin\` (or \`support\`), or add the secret below to an authenticator app.`,
    '',
    '| Role | Email | TOTP secret | Recovery codes |',
    '|---|---|---|---|',
    ...(staff ?? []).map(
      (s) => `| ${s.role} | ${s.email} | \`${s.secret}\` | admin-rc01, admin-rc02, admin-rc03 |`,
    ),
    '',
    '## Workspace users',
    '',
    `Password for every workspace user: the \`SEED_DEMO_PASSWORD\` value from \`.env\`${pw ? '' : ' (not set!)'}.`,
    '',
    '| Workspace | Plan | User | Role |',
    '|---|---|---|---|',
    ...DEMO_WORKSPACES.flatMap((w) =>
      w.members.map((m) => `| ${w.name} | ${w.plan} | ${m.email} | ${m.role} |`),
    ),
    `| ${AGENCY.name} (agency) | agency | ${AGENCY.owner.email} | admin of Adaeze Couture, Prime Realty NG |`,
    '',
  ];
  await fs.mkdir(path.join(root, 'docs'), { recursive: true });
  await fs.writeFile(path.join(root, 'docs/DEMO_ACCOUNTS.md'), lines.join('\n'));
}

export async function runSeeds(
  knex,
  { log = () => {}, demo = env.NODE_ENV !== 'test' && !process.argv.includes('--no-demo') } = {},
) {
  log('Seeding…');
  await seedBase(knex, { log });
  const staff = await seedStaff(knex, { log });
  if (demo) {
    if (!env.SEED_DEMO_PASSWORD)
      throw new Error('Set SEED_DEMO_PASSWORD in .env to seed demo users');
    const passwordHash = await hashPassword(env.SEED_DEMO_PASSWORD);
    await seedDemo(knex, { passwordHash, seedPassword: env.SEED_DEMO_PASSWORD, log });
    const { renderTemplate } = await import('../../modules/mail/mailer.js');
    await seedActivity(knex, { renderTemplate });
    const { seedAi } = await import('./ai.js');
    await seedAi(knex, { log });
    const { seedWidget } = await import('./widget.js');
    await seedWidget(knex, { log });
    const { seedCrm } = await import('./crm.js');
    await seedCrm(knex, { log });
    const { seedMessaging } = await import('./messaging.js');
    await seedMessaging(knex, { log });
    const { seedCommerce } = await import('./commerce.js');
    await seedCommerce(knex, { log });
    const { seedReceptionist } = await import('./receptionist.js');
    await seedReceptionist(knex, { log });
    const { seedGrowth } = await import('./growth.js');
    await seedGrowth(knex, { log });
    const { seedToolkit } = await import('./toolkit.js');
    await seedToolkit(knex, { log });
    const { seedEmail } = await import('./email.js');
    await seedEmail(knex, { log });
    const { seedBilling } = await import('./billing.js');
    await seedBilling(knex, { log });
    await writeDemoAccounts(staff);
    log('');
    log('Demo accounts (details in docs/DEMO_ACCOUNTS.md):');
    for (const s of staff ?? [])
      log(
        `  ${s.role.padEnd(8)} ${s.email}  password=${env.SEED_ADMIN_PASSWORD}  current 2FA code=${totp(s.secret)}`,
      );
    for (const w of DEMO_WORKSPACES)
      log(`  ${w.members[0].email.padEnd(34)} password=${env.SEED_DEMO_PASSWORD}  (${w.name})`);
  }
  log('Seeding done.');
}
