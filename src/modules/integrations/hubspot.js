/**
 * HubSpot two-way contact sync (D-125). The business connects its HubSpot account with OAuth (the
 * platform's HubSpot app). Every few minutes (job integrations.hubspot.sync, scheduler
 * integrations.hubspot.tick) we:
 *   - pull: HubSpot contacts changed since the last pull → new contacts here, blanks filled on existing
 *     ones (we never overwrite what the business typed here);
 *   - push: our contacts with an email changed since the last push → HubSpot batch upsert by email.
 * Matching is by email (then phone). Tokens last 30 minutes and are refreshed before each run.
 */
import { db } from '../../db/knex.js';
import { env } from '../../config/env.js';
import { scoped } from '../../lib/tenantRepo.js';
import { AppError } from '../../lib/errors.js';
import { encrypt, decrypt, hmac, safeEqual } from '../../lib/crypto.js';
import { normalizePhone } from '../../lib/phone.js';
import { logger } from '../../lib/logger.js';
import { enqueue } from '../../jobs/queue.js';
import { registerJob } from '../../jobs/registry.js';
import { getSetting, getSecret } from '../platform/settings.service.js';
import { createContact, findDuplicate } from '../crm/contacts.js';
import { hubspotDriver } from '../../adapters/crm/hubspot.js';

const PROVIDER = 'hubspot';
export const DIRECTIONS = ['both', 'pull', 'push'];
const PULL_PAGES = 20; // 2,000 contacts per run; the next run carries on
const PUSH_BATCH = 1000;
const json = (v, d = {}) => (v == null ? d : typeof v === 'string' ? JSON.parse(v) : v);
const demoAllowed = () => env.DEMO_MODE !== 'off';
export const redirectUri = () => `${env.APP_URL.replace(/\/$/, '')}/oauth/hubspot`;

const secretKey = () => env.SESSION_SECRET || 'dev-secret';
export function signState(payload) {
  const body = Buffer.from(JSON.stringify({ ...payload, exp: Date.now() + 15 * 60e3 })).toString(
    'base64url',
  );
  return `${body}.${hmac(secretKey(), body).slice(0, 43)}`;
}
export function readState(state) {
  const [body, sig] = String(state ?? '').split('.');
  if (!body || !sig || !safeEqual(sig, hmac(secretKey(), body).slice(0, 43))) return null;
  const p = JSON.parse(Buffer.from(body, 'base64url').toString());
  return p.exp > Date.now() ? p : null;
}

export async function hubspotAvailable() {
  const cfg = (await getSetting('integrations')).hubspot;
  return Boolean(cfg.clientId && (await getSecret('integrations.hubspot.clientSecret')));
}

const rowFor = (wsId) =>
  db('integrations').where({ workspace_id: wsId, provider: PROVIDER }).first();

export function publicHubspot(row) {
  if (!row) return null;
  const c = json(row.config);
  return {
    status: row.status,
    demo: Boolean(c.demo),
    hubId: c.hubId ?? null,
    direction: c.direction ?? 'both',
    lastError: row.last_error,
    lastSyncedAt: row.last_synced_at,
    lastRun: c.lastRun ?? null,
    totals: { pulled: c.pulledTotal ?? 0, pushed: c.pushedTotal ?? 0 },
  };
}

export async function hubspotOverview(ws) {
  return {
    available: await hubspotAvailable(),
    demo: demoAllowed(),
    integration: publicHubspot(await rowFor(ws.id)),
  };
}

/** The HubSpot authorize URL for this workspace (state is signed and expires in 15 minutes). */
export async function connectUrl(ws, user) {
  if (!(await hubspotAvailable()))
    throw new AppError(
      'HUBSPOT_NOT_SET_UP',
      'HubSpot isn’t set up on this platform yet. Ask the platform admin.',
      422,
    );
  const driver = await hubspotDriver();
  return driver.authUrl({
    redirectUri: redirectUri(),
    state: signState({ ws: ws.public_id, user: user.public_id }),
  });
}

async function save(wsId, { tokens, demo }) {
  const existing = await rowFor(wsId);
  const config = {
    ...json(existing?.config),
    demo: Boolean(demo),
    hubId: tokens.hubId ?? null,
    direction: json(existing?.config).direction ?? 'both',
  };
  // A different HubSpot account starts from scratch.
  if (json(existing?.config).hubId && json(existing?.config).hubId !== tokens.hubId) {
    delete config.lastPullAt;
    delete config.lastPushAt;
  }
  const row = {
    status: 'connected',
    config: JSON.stringify(config),
    credentials_enc: encrypt(
      JSON.stringify({
        accessToken: tokens.accessToken,
        refreshToken: tokens.refreshToken,
        expiresAt: tokens.expiresAt,
      }),
    ),
    last_error: null,
  };
  if (existing) await db('integrations').where({ id: existing.id }).update(row);
  else await db('integrations').insert({ workspace_id: wsId, provider: PROVIDER, ...row });
  const saved = await rowFor(wsId);
  await enqueue('integrations.hubspot.sync', { id: saved.id });
  return saved;
}

/** OAuth callback: exchange the code and start the first sync. */
export async function finishConnect(state, code) {
  const ws = await db('workspaces').where({ public_id: state.ws }).whereNull('deleted_at').first();
  const user = await db('users').where({ public_id: state.user }).first('id');
  const member =
    ws && user
      ? await db('workspace_members')
          .where({ workspace_id: ws.id, user_id: user.id })
          .whereIn('role', ['owner', 'admin'])
          .first()
      : null;
  if (!member) throw new AppError('FORBIDDEN', 'Not allowed.', 403);
  const driver = await hubspotDriver();
  const tokens = await driver.exchange(String(code ?? ''), redirectUri());
  await save(ws.id, { tokens, demo: false });
  return ws;
}

export async function connectDemo(ws) {
  if (!demoAllowed()) throw new AppError('DEMO_OFF', 'Demo Mode is off.', 422);
  const tokens = await (await hubspotDriver({ demo: true })).exchange();
  return publicHubspot(await save(ws.id, { tokens, demo: true }));
}

export async function updateHubspot(ws, { direction }) {
  const row = await rowFor(ws.id);
  if (!row) throw new AppError('NOT_CONNECTED', 'Connect HubSpot first.', 409);
  const config = { ...json(row.config), direction };
  await db('integrations')
    .where({ id: row.id })
    .update({ config: JSON.stringify(config) });
  return publicHubspot(await rowFor(ws.id));
}

export async function syncNow(ws) {
  const row = await rowFor(ws.id);
  if (!row || row.status === 'disconnected')
    throw new AppError('NOT_CONNECTED', 'Connect HubSpot first.', 409);
  await enqueue('integrations.hubspot.sync', { id: row.id });
  return publicHubspot(row);
}

export async function disconnectHubspot(ws) {
  await db('integrations').where({ workspace_id: ws.id, provider: PROVIDER }).delete();
}

/** A fresh access token (refreshed when it has under a minute left). */
async function accessToken(row, driver) {
  const creds = JSON.parse(decrypt(row.credentials_enc));
  if (creds.expiresAt - Date.now() > 60e3) return creds.accessToken;
  const t = await driver.refresh(creds.refreshToken, redirectUri());
  await db('integrations')
    .where({ id: row.id })
    .update({
      credentials_enc: encrypt(
        JSON.stringify({
          accessToken: t.accessToken,
          refreshToken: t.refreshToken ?? creds.refreshToken,
          expiresAt: t.expiresAt,
        }),
      ),
    });
  return t.accessToken;
}

const splitName = (name) => {
  const parts = String(name ?? '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  return { firstname: parts[0] ?? null, lastname: parts.slice(1).join(' ') || null };
};

/** HubSpot contacts changed since the last pull → contacts here (new ones, or blanks filled in). */
async function pull(ws, driver, token, config) {
  const ctx = { workspace: ws, repo: scoped(db, ws.id), user: null };
  let since = config.lastPullAt ?? new Date(0).toISOString();
  let after = null;
  let created = 0;
  let updated = 0;
  for (let page = 0; page < PULL_PAGES; page++) {
    const r = await driver.modifiedContacts(token, { since: config.lastPullAt ?? 0, after });
    for (const h of r.results) {
      if (h.lastmodifieddate && h.lastmodifieddate > since) since = h.lastmodifieddate;
      const email = h.email ? String(h.email).trim().toLowerCase() : null;
      const phone = h.phone ? normalizePhone(h.phone, ws.country) : null;
      if (!email && !phone) continue;
      const name = [h.firstname, h.lastname].filter(Boolean).join(' ').trim() || null;
      const existing = await findDuplicate(ctx.repo, { email, phone });
      if (existing) {
        const patch = {};
        if (!existing.name && name) patch.name = name.slice(0, 160);
        if (!existing.email && email) patch.email = email;
        if (!existing.phone_e164 && phone) patch.phone_e164 = phone;
        if (!existing.company && h.company) patch.company = String(h.company).slice(0, 160);
        if (!existing.city && h.city) patch.city = String(h.city).slice(0, 120);
        if (Object.keys(patch).length) {
          await db('contacts').where({ id: existing.id }).update(patch);
          updated++;
        }
        continue;
      }
      try {
        await createContact(
          ctx,
          {
            name,
            email,
            phone,
            company: h.company ? String(h.company).slice(0, 160) : null,
            city: h.city ? String(h.city).slice(0, 120) : null,
          },
          { source: PROVIDER },
        );
        created++;
      } catch (err) {
        logger.warn({ err: err.message, ws: ws.id }, 'hubspot contact skipped');
      }
    }
    after = r.after;
    if (!after) break;
  }
  return { created, updated, lastPullAt: since };
}

/** Our contacts with an email changed since the last push → HubSpot (upsert by email). */
async function push(ws, driver, token, config, startedAt) {
  const q = db('contacts')
    .where({ workspace_id: ws.id })
    .whereNull('deleted_at')
    .whereNull('merged_into_id')
    .whereNotNull('email')
    .where('updated_at', '<=', startedAt)
    .orderBy('updated_at')
    .limit(PUSH_BATCH);
  if (config.lastPushAt) q.where('updated_at', '>', new Date(config.lastPushAt));
  const rows = await q.select('email', 'name', 'phone_e164', 'company', 'city', 'updated_at');
  if (!rows.length) return { pushed: 0, lastPushAt: config.lastPushAt ?? null };
  const pushed = await driver.upsertContacts(
    token,
    rows.map((c) => ({
      email: c.email,
      ...splitName(c.name),
      phone: c.phone_e164,
      company: c.company,
      city: c.city,
    })),
  );
  // A full batch means more are waiting: carry on from the last one next run.
  const last = rows.length === PUSH_BATCH ? rows.at(-1).updated_at : startedAt;
  return { pushed, lastPushAt: new Date(last).toISOString() };
}

// One sync per connection at a time (the scheduler and "Sync now" can overlap).
const running = new Map();
export function syncIntegration(id) {
  if (running.has(id)) return running.get(id);
  const p = runSync(id).finally(() => running.delete(id));
  running.set(id, p);
  return p;
}

async function runSync(id) {
  const row = await db('integrations').where({ id, provider: PROVIDER }).first();
  if (!row || row.status === 'disconnected' || !row.credentials_enc) return null;
  const ws = await db('workspaces').where({ id: row.workspace_id }).whereNull('deleted_at').first();
  if (!ws) return null;
  const config = json(row.config);
  const driver = await hubspotDriver({ demo: Boolean(config.demo) });
  const startedAt = new Date();
  const direction = config.direction ?? 'both';
  try {
    const token = await accessToken(row, driver);
    const run = { at: startedAt.toISOString(), created: 0, updated: 0, pushed: 0 };
    if (direction !== 'push') {
      const p = await pull(ws, driver, token, config);
      Object.assign(run, { created: p.created, updated: p.updated });
      config.lastPullAt = p.lastPullAt;
    }
    if (direction !== 'pull') {
      const p = await push(ws, driver, token, config, startedAt);
      run.pushed = p.pushed;
      config.lastPushAt = p.lastPushAt;
    }
    config.lastRun = run;
    config.pulledTotal = (config.pulledTotal ?? 0) + run.created;
    config.pushedTotal = (config.pushedTotal ?? 0) + run.pushed;
    await db('integrations')
      .where({ id: row.id })
      .update({
        status: 'connected',
        config: JSON.stringify(config),
        last_error: null,
        last_synced_at: new Date(),
      });
    return run;
  } catch (err) {
    const auth = err.status === 401 || /invalid_grant|BAD_REFRESH_TOKEN/i.test(String(err.message));
    await db('integrations')
      .where({ id: row.id })
      .update({
        status: 'error',
        last_error: (auth
          ? 'HubSpot stopped accepting the connection. Connect it again.'
          : `Sync failed: ${err.message}`
        ).slice(0, 500),
        last_synced_at: new Date(),
      });
    return null;
  }
}

/** Scheduler: sync connected accounts every `syncEvery` minutes (and retry errored ones). */
export async function tick() {
  const every = (await getSetting('integrations')).hubspot.syncEvery ?? 15;
  const due = await db('integrations')
    .where({ provider: PROVIDER })
    .whereIn('status', ['connected', 'error'])
    // Never-synced rows already have their first sync queued (save()).
    .where('last_synced_at', '<', new Date(Date.now() - every * 60e3))
    .limit(200)
    .select('id');
  for (const r of due) await enqueue('integrations.hubspot.sync', { id: r.id });
  return due.length;
}

registerJob('integrations.hubspot.sync', async ({ id }) => {
  await syncIntegration(id);
});
registerJob('integrations.hubspot.tick', async () => {
  await tick();
});
