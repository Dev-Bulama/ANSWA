/**
 * Agency plan (D-073): an agency's own "billing" workspace on the Agency plan manages client
 * workspaces. The agency is billed a wholesale share of each client's plan on its renewal and
 * resells at its own price. White-label: custom dashboard domain (CNAME), agency name/logo/colour,
 * no platform branding in the widget or emails, and the agency's own SMTP for client emails.
 */
import dns from 'node:dns/promises';
import { db } from '../../db/knex.js';
import { env } from '../../config/env.js';
import { encrypt, decrypt, randomToken } from '../../lib/crypto.js';
import { AppError, notFound } from '../../lib/errors.js';
import { newPublicId, slugify } from '../../lib/ids.js';
import { formatMoney } from '../../lib/money.js';
import { resolvePublic } from '../../lib/ssrf.js';
import { limitError } from '../../lib/planLimits.js';
import { getSetting } from '../platform/settings.service.js';
import { createWorkspace } from '../workspaces/service.js';
import { effectiveLimits, monthKey } from '../billing/limits.js';
import { planPrice, registerRenewalLines, subscriptionFor } from '../billing/service.js';

const json = (v) => (typeof v === 'string' ? JSON.parse(v) : (v ?? null));
const DAY = 86400_000;
export const appHost = () => new URL(env.APP_URL).hostname;

let resolver = { resolveCname: (h) => dns.resolveCname(h) };
/** Tests swap DNS lookups. */
export function setDnsResolver(r) {
  resolver = r ?? { resolveCname: (h) => dns.resolveCname(h) };
}

// ---------------------------------------------------------------- the agency

/** The agency managed from this workspace (created the first time an Agency-plan workspace opens it). */
export async function agencyFor(ws, { create = true } = {}) {
  let a = await db('agencies')
    .where({ billing_workspace_id: ws.id })
    .whereNull('deleted_at')
    .first();
  if (a || !create) return a ?? null;
  const plan = await db('plans').where({ id: ws.plan_id }).first('is_agency', 'name');
  if (!plan?.is_agency)
    throw new AppError(
      'PLAN_LIMIT',
      'Client workspaces are part of the Agency plan. Upgrade to manage clients.',
      402,
      {
        cta: ['upgrade'],
        details: { limit: 'client_workspaces', max: 0 },
      },
    );
  const owner = await db('workspace_members')
    .where({ workspace_id: ws.id, role: 'owner' })
    .first('user_id');
  const [id] = await db('agencies').insert({
    public_id: newPublicId(),
    name: ws.name,
    owner_user_id: owner.user_id,
    billing_workspace_id: ws.id,
    branding: JSON.stringify({ primaryColor: '#4f46e5' }),
  });
  await db('workspaces').where({ id: ws.id }).update({ agency_id: id });
  a = await db('agencies').where({ id }).first();
  return a;
}

export function serializeAgency(a) {
  const b = json(a.branding) ?? {};
  const smtp = a.smtp_enc ? safeJson(decrypt(a.smtp_enc)) : null;
  return {
    id: a.public_id,
    name: a.name,
    branding: {
      name: b.name ?? a.name,
      logoUrl: b.logoUrl ?? '',
      primaryColor: b.primaryColor ?? '#4f46e5',
      supportEmail: b.supportEmail ?? '',
    },
    hidePlatformBranding: Boolean(a.hide_platform_branding),
    domain: {
      name: a.custom_domain,
      status: a.domain_status,
      checkedAt: a.domain_checked_at,
      target: appHost(),
    },
    smtp: smtp
      ? {
          host: smtp.host,
          port: smtp.port,
          secure: smtp.secure,
          user: smtp.user,
          fromEmail: smtp.fromEmail,
          fromName: smtp.fromName,
          hasPassword: Boolean(smtp.password),
        }
      : null,
  };
}
const safeJson = (s) => {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
};

export async function saveBranding(agency, b) {
  await db('agencies')
    .where({ id: agency.id })
    .update({
      name: b.name ?? agency.name,
      branding: JSON.stringify({ ...(json(agency.branding) ?? {}), ...b }),
      ...(b.hidePlatformBranding !== undefined
        ? { hide_platform_branding: b.hidePlatformBranding }
        : {}),
    });
  return db('agencies').where({ id: agency.id }).first();
}

// ---------------------------------------------------------------- custom domain

const DOMAIN = /^(?=.{4,191}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}$/;
export async function setDomain(agency, domain) {
  const d = String(domain ?? '')
    .trim()
    .toLowerCase()
    .replace(/\.$/, '');
  if (!d) {
    await db('agencies')
      .where({ id: agency.id })
      .update({ custom_domain: null, domain_status: 'none', domain_token: null });
    return db('agencies').where({ id: agency.id }).first();
  }
  if (!DOMAIN.test(d) || d === appHost() || d.endsWith(`.${appHost()}`))
    throw new AppError('VALIDATION_FAILED', 'Please check the highlighted fields', 422, {
      details: { fields: { domain: 'Use a subdomain you own, like app.youragency.com' } },
    });
  const taken = await db('agencies')
    .where({ custom_domain: d })
    .whereNot('id', agency.id)
    .first('id');
  if (taken)
    throw new AppError('VALIDATION_FAILED', 'Please check the highlighted fields', 422, {
      details: { fields: { domain: 'That domain is already connected to another account' } },
    });
  await db('agencies')
    .where({ id: agency.id })
    .update({
      custom_domain: d,
      domain_status: 'pending',
      domain_token: randomToken(12),
      domain_checked_at: null,
    });
  return db('agencies').where({ id: agency.id }).first();
}

/** The domain must be a CNAME to our host. */
export async function verifyDomain(agency) {
  if (!agency.custom_domain) throw new AppError('NO_DOMAIN', 'Add a domain first.', 409);
  let ok = false;
  let detail;
  try {
    const targets = (await resolver.resolveCname(agency.custom_domain)).map((t) =>
      t.toLowerCase().replace(/\.$/, ''),
    );
    ok = targets.includes(appHost());
    detail = ok ? null : `It points to ${targets.join(', ') || 'nothing'} instead of ${appHost()}.`;
  } catch {
    detail = `We couldn’t find a CNAME record for ${agency.custom_domain} yet. DNS changes can take up to an hour.`;
  }
  await db('agencies')
    .where({ id: agency.id })
    .update({ domain_status: ok ? 'verified' : 'failed', domain_checked_at: new Date() });
  return { ok, detail };
}

/** Branding for a request arriving on an agency's verified custom domain (else null). */
export async function brandingForHost(host) {
  const h = String(host ?? '')
    .toLowerCase()
    .replace(/:\d+$/, '');
  if (!h || h === appHost()) return null;
  const a = await db('agencies')
    .where({ custom_domain: h, domain_status: 'verified' })
    .whereNull('deleted_at')
    .first();
  if (!a) return null;
  const b = serializeAgency(a).branding;
  return {
    name: b.name,
    logoUrl: b.logoUrl,
    logoDarkUrl: b.logoUrl,
    primaryColor: b.primaryColor,
    supportEmail: b.supportEmail,
    agency: true,
  };
}

// ---------------------------------------------------------------- SMTP

export async function saveSmtp(agency, s) {
  if (!s) {
    await db('agencies').where({ id: agency.id }).update({ smtp_enc: null });
    return;
  }
  await resolvePublic(s.host); // refuse private hosts up front
  const cur = agency.smtp_enc ? (safeJson(decrypt(agency.smtp_enc)) ?? {}) : {};
  const next = { ...cur, ...s, password: s.password || cur.password || '' };
  await db('agencies')
    .where({ id: agency.id })
    .update({ smtp_enc: encrypt(JSON.stringify(next)) });
}

/** The agency's SMTP as an email driver, pinned to a public IP (no DNS rebinding to internal hosts). */
export async function agencySender(agency) {
  if (!agency?.smtp_enc) return null;
  const s = safeJson(decrypt(agency.smtp_enc));
  if (!s?.host) return null;
  const { smtpDriver } = await import('../../adapters/email/drivers.js');
  const { address } = await resolvePublic(s.host);
  return {
    driver: smtpDriver({
      host: address,
      servername: s.host,
      port: s.port,
      secure: s.secure,
      user: s.user,
      password: s.password,
    }),
    from: s.fromEmail ? `${s.fromName || agency.name} <${s.fromEmail}>` : null,
  };
}

/** White-label details for a workspace: its agency's (client or the agency's own), or null. */
export async function whiteLabelFor(workspaceId) {
  if (!workspaceId) return null;
  const ws = await db('workspaces').where({ id: workspaceId }).first('agency_id');
  if (!ws?.agency_id) return null;
  const a = await db('agencies').where({ id: ws.agency_id }).whereNull('deleted_at').first();
  if (!a?.billing_workspace_id) return null;
  const plan = await db('workspaces as w')
    .join('plans as p', 'p.id', 'w.plan_id')
    .where('w.id', a.billing_workspace_id)
    .first('p.is_agency');
  if (!plan?.is_agency) return null;
  const b = serializeAgency(a).branding;
  return {
    agency: a,
    name: b.name,
    hide: Boolean(a.hide_platform_branding),
    look: { primaryColor: b.primaryColor, logoUrl: b.logoUrl, supportEmail: b.supportEmail },
  };
}

// ---------------------------------------------------------------- clients

async function clientRows(agency) {
  return db('workspaces as w')
    .join('plans as p', 'p.id', 'w.plan_id')
    .where('w.agency_id', agency.id)
    .whereNot('w.id', agency.billing_workspace_id)
    .whereNull('w.deleted_at')
    .orderBy('w.name')
    .select('w.*', 'p.code as plan_code', 'p.name as plan_name', 'p.prices as plan_prices');
}

export async function wholesalePrice(plan, currency) {
  const cfg = await getSetting('billing');
  return Math.round(
    (planPrice(plan, 'monthly', currency) * (cfg.agencyWholesalePercent ?? 60)) / 100,
  );
}

/** Per-client usage for the agency dashboard (agency analytics). */
export async function clients(agency, currency) {
  const rows = await clientRows(agency);
  const since = new Date(Date.now() - 30 * DAY);
  const out = [];
  for (const w of rows) {
    const [conv, contacts, ai, orders] = await Promise.all([
      db('conversations')
        .where({ workspace_id: w.id })
        .where('created_at', '>=', since)
        .count({ n: '*' })
        .first(),
      db('contacts')
        .where({ workspace_id: w.id })
        .whereNull('deleted_at')
        .count({ n: '*' })
        .first(),
      db('usage_counters')
        .where({ workspace_id: w.id, period: monthKey(), metric: 'global_messages' })
        .first('value'),
      db('orders')
        .where({ workspace_id: w.id })
        .where('created_at', '>=', since)
        .whereNotIn('status', ['pending_payment', 'cancelled', 'refunded'])
        .sum({ s: 'total' })
        .first(),
    ]);
    const settings = json(w.settings) ?? {};
    const wholesale = await wholesalePrice({ prices: w.plan_prices }, currency);
    const clientPrice = Number(settings.agency?.clientPrice ?? 0);
    out.push({
      id: w.public_id,
      name: w.name,
      industry: w.industry,
      status: w.status,
      plan: { code: w.plan_code, name: w.plan_name },
      createdAt: w.created_at,
      usage: {
        conversations30d: Number(conv.n),
        contacts: Number(contacts.n),
        aiMessages: Number(ai?.value ?? 0),
        orderRevenue30d: Number(orders?.s ?? 0),
        orderRevenueLabel: formatMoney(orders?.s ?? 0, w.currency),
      },
      wholesale,
      wholesaleLabel: formatMoney(wholesale, currency),
      clientPrice,
      clientPriceLabel: clientPrice ? formatMoney(clientPrice, currency) : null,
      margin: clientPrice ? clientPrice - wholesale : null,
    });
  }
  return out;
}

export async function createClient(agencyWs, agency, user, b) {
  const { limits } = await effectiveLimits(agencyWs);
  const count = (await clientRows(agency)).length;
  if (limits.client_workspaces != null && count >= limits.client_workspaces)
    throw limitError('Agency', 'client_workspaces', limits.client_workspaces, count);
  const plan = await db('plans').where({ code: b.planCode }).first();
  if (!plan || plan.is_agency)
    throw new AppError('VALIDATION_FAILED', 'Please check the highlighted fields', 422, {
      details: { fields: { planCode: 'Pick a client plan' } },
    });
  const ws = await db.transaction(async (trx) => {
    const w = await createWorkspace({
      trx,
      userId: null,
      name: b.name,
      industry: b.industry ?? null,
      country: b.country ?? 'NG',
      planCode: plan.code,
      agencyId: agency.id,
    });
    await trx('workspaces')
      .where({ id: w.id })
      .update({
        trial_ends_at: null,
        settings: JSON.stringify({
          ...(json(w.settings) ?? {}),
          agency: { clientPrice: b.clientPrice ?? 0 },
        }),
      });
    // The agency's people manage the client; the agency owner owns it until the client is invited.
    const team = await trx('workspace_members')
      .where({ workspace_id: agencyWs.id })
      .whereIn('role', ['owner', 'admin']);
    for (const m of team)
      await trx('workspace_members')
        .insert({
          workspace_id: w.id,
          user_id: m.user_id,
          role: m.role === 'owner' ? 'owner' : 'admin',
          via_agency: true,
        })
        .onConflict(['workspace_id', 'user_id'])
        .ignore();
    return trx('workspaces').where({ id: w.id }).first();
  });
  await subscriptionFor(ws); // status "agency": billed through the agency
  if (b.templateClientId) await cloneSetup(agency, b.templateClientId, ws, user);
  return ws;
}

export async function clientBy(agency, publicId) {
  const w = await db('workspaces')
    .where({ public_id: publicId, agency_id: agency.id })
    .whereNot('id', agency.billing_workspace_id)
    .whereNull('deleted_at')
    .first();
  if (!w) throw notFound('Client');
  return w;
}

export async function updateClient(agency, client, b) {
  const patch = {};
  if (b.name) patch.name = b.name;
  if (b.planCode) {
    const plan = await db('plans').where({ code: b.planCode }).first();
    if (!plan || plan.is_agency) throw notFound('Plan');
    patch.plan_id = plan.id;
    await db('subscriptions').where({ workspace_id: client.id }).update({ plan_id: plan.id });
  }
  if (b.clientPrice !== undefined) {
    const s = json(client.settings) ?? {};
    patch.settings = JSON.stringify({
      ...s,
      agency: { ...(s.agency ?? {}), clientPrice: b.clientPrice },
    });
  }
  if (b.status) patch.status = b.status;
  if (Object.keys(patch).length) await db('workspaces').where({ id: client.id }).update(patch);
  return db('workspaces').where({ id: client.id }).first();
}

/** Client templates: copy assistants (persona, guardrails, widget) and Q&A from one client to another. */
export async function cloneSetup(agency, fromPublicId, to, user) {
  const from = await clientBy(agency, fromPublicId);
  const bots = await db('bots').where({ workspace_id: from.id }).whereNull('deleted_at');
  for (const b of bots) {
    const publicId = newPublicId();
    const [id] = await db('bots').insert({
      public_id: publicId,
      workspace_id: to.id,
      name: b.name.replace(from.name, to.name),
      slug: `${slugify(to.name, 40)}-${randomToken(4)
        .toLowerCase()
        .replace(/[^a-z0-9]/g, 'x')}`,
      status: b.status,
      provider: b.provider,
      model: b.model,
      fallback_provider: b.fallback_provider,
      fallback_model: b.fallback_model,
      embed_mode: b.embed_mode,
      language: b.language,
      persona: typeof b.persona === 'string' ? b.persona : JSON.stringify(b.persona ?? {}),
      guardrails:
        typeof b.guardrails === 'string' ? b.guardrails : JSON.stringify(b.guardrails ?? {}),
      widget: typeof b.widget === 'string' ? b.widget : JSON.stringify(b.widget ?? {}),
      created_by: user?.id ?? null,
    });
    const qa = await db('kb_qa_pairs').where({ bot_id: b.id, status: 'active' });
    for (const q of qa)
      await db('kb_qa_pairs').insert({
        public_id: newPublicId(),
        workspace_id: to.id,
        bot_id: id,
        question: q.question.replaceAll(from.name, to.name),
        answer: q.answer.replaceAll(from.name, to.name),
        origin: 'manual',
        status: 'active',
        priority: q.priority,
      });
  }
  const canned = await db('canned_responses')
    .where({ workspace_id: from.id })
    .catch(() => []);
  for (const c of canned) {
    const { id: _id, workspace_id: _w, public_id: _p, created_at: _c, updated_at: _u, ...rest } = c;
    await db('canned_responses')
      .insert({ ...rest, public_id: newPublicId(), workspace_id: to.id })
      .catch(() => {});
  }
  return bots.length;
}

// ---------------------------------------------------------------- billing

/** The agency's renewal invoice carries one wholesale line per active client. */
registerRenewalLines(async (ws, sub) => {
  const agency = await agencyFor(ws, { create: false });
  if (!agency) return [];
  const rows = (await clientRows(agency)).filter((w) => w.status === 'active');
  const months = sub.interval === 'yearly' ? 12 : 1;
  const lines = [];
  for (const w of rows) {
    const unit = (await wholesalePrice({ prices: w.plan_prices }, sub.currency)) * months;
    if (unit > 0)
      lines.push({
        kind: 'client',
        description: `Client: ${w.name} (${w.plan_name})`,
        quantity: 1,
        unitAmount: unit,
        amount: unit,
      });
  }
  return lines;
});
