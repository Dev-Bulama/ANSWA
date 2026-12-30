/**
 * Admin → AI phone (D-217): SIP providers (credentials, rates, priority, health), the number pool,
 * ElevenLabs connection, usage and call costs per business, wallets, and the integration log.
 * Routes under /api/admin/voice/ai-phone*, registered with registerAdminAiPhoneRoutes(adminRouter).
 */
import { z } from 'zod';
import { db } from '../../db/knex.js';
import { env } from '../../config/env.js';
import { encrypt } from '../../lib/crypto.js';
import { AppError, notFound } from '../../lib/errors.js';
import { newPublicId, slugify } from '../../lib/ids.js';
import { normalizePhone } from '../../lib/phone.js';
import { audit } from '../../lib/audit.js';
import { validate } from '../../middleware/validate.js';
import { requirePlatform } from '../../middleware/auth.js';
import { getSecret } from '../platform/settings.service.js';
import {
  SIP_PROVIDERS,
  providerInfo,
  cleanSipHost,
  validSipHost,
  checkSipHost,
} from '../../adapters/voice/sip-providers.js';
import { ensureCatalogue, logProvider, platformClient, aiSettings, sellable } from './ai-phone.js';
import { moveWallet, walletOf } from './voice-wallet.js';

const json = (v) => (typeof v === 'string' ? JSON.parse(v || 'null') : (v ?? null));
const ULID = z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/);

function serializeProvider(p, counts = {}) {
  const sip = json(p.sip) ?? {};
  return {
    id: p.public_id,
    key: p.key,
    name: p.name,
    website: p.website,
    automation: p.automation,
    enabled: Boolean(p.enabled),
    sellable: sellable(p),
    priority: p.priority,
    sip: {
      host: sip.host ?? '',
      port: sip.port ?? 5060,
      transport: sip.transport ?? 'udp',
      username: sip.username ?? '',
    },
    hasPassword: Boolean(p.secret_enc),
    rates: json(p.rates) ?? {},
    facts: json(p.facts) ?? providerInfo(p.key).facts,
    status: p.status,
    checkedAt: p.checked_at,
    lastError: p.last_error,
    notes: p.notes,
    numbers: counts[p.id] ?? { available: 0, assigned: 0 },
  };
}

export async function adminOverview() {
  await ensureCatalogue();
  const providers = await db('voice_providers').orderBy(['priority', 'id']);
  const countRows = await db('voice_pool_numbers')
    .whereNot({ status: 'retired' })
    .groupBy('provider_id', 'status')
    .select('provider_id', 'status', db.raw('COUNT(*) AS n'));
  const counts = {};
  for (const r of countRows) {
    counts[r.provider_id] ??= { available: 0, assigned: 0 };
    counts[r.provider_id][r.status] = Number(r.n);
  }
  const pool = await db('voice_pool_numbers as n')
    .join('voice_providers as p', 'p.id', 'n.provider_id')
    .leftJoin('workspaces as w', 'w.id', 'n.workspace_id')
    .whereNot('n.status', 'retired')
    .orderBy('n.id', 'desc')
    .limit(300)
    .select(
      'n.public_id',
      'n.e164',
      'n.country',
      'n.status',
      'n.notes',
      'n.sip_username',
      'p.name as provider',
      'w.name as business',
    );
  const since = new Date(Date.now() - 30 * 86400_000);
  const usage = await db('calls as c')
    .join('workspaces as w', 'w.id', 'c.workspace_id')
    .where('c.engine', 'elevenlabs')
    .where('c.started_at', '>=', since)
    .groupBy('w.id', 'w.name', 'w.public_id', 'w.voice_wallet', 'w.voice_wallet_currency')
    .select(
      'w.public_id',
      'w.name',
      'w.voice_wallet',
      'w.voice_wallet_currency',
      db.raw('COUNT(*) AS calls'),
      db.raw('SUM(CEIL(c.duration_s / 60)) AS minutes'),
      db.raw('SUM(c.cost_micros) AS cost_micros'),
    )
    .orderBy('minutes', 'desc')
    .limit(100);
  const charged = Object.fromEntries(
    (
      await db('voice_wallet_ledger')
        .where('created_at', '>=', since)
        .whereIn('reason', ['call', 'number'])
        .groupBy('workspace_id')
        .select('workspace_id', db.raw('-SUM(delta) AS n'))
    ).map((r) => [r.workspace_id, Number(r.n)]),
  );
  const wsIds = Object.fromEntries(
    (
      await db('workspaces')
        .whereIn(
          'public_id',
          usage.map((u) => u.public_id),
        )
        .select('id', 'public_id')
    ).map((w) => [w.public_id, w.id]),
  );
  const logs = await db('voice_provider_logs as l')
    .leftJoin('voice_providers as p', 'p.id', 'l.provider_id')
    .leftJoin('workspaces as w', 'w.id', 'l.workspace_id')
    .orderBy('l.id', 'desc')
    .limit(100)
    .select(
      'l.action',
      'l.ok',
      'l.detail',
      'l.created_at',
      'p.name as provider',
      'w.name as business',
    );
  const { el } = await aiSettings();
  const base = env.APP_URL.replace(/\/$/, '');
  return {
    elevenlabs: {
      keySet: Boolean(await getSecret('voice.elevenlabs.apiKey')),
      webhookSecretSet: Boolean(await getSecret('voice.elevenlabs.webhookSecret')),
      webhookUrl: `${base}/voice/el/events`,
      sipHost: el.sipHost,
      usdPerMinute: el.usdPerMinute,
    },
    providers: providers.map((p) => serializeProvider(p, counts)),
    catalogue: SIP_PROVIDERS.map((p) => ({
      key: p.key,
      name: p.name,
      facts: p.facts,
      website: p.website,
    })),
    pool: pool.map((n) => ({
      id: n.public_id,
      e164: n.e164,
      country: n.country,
      status: n.status,
      provider: n.provider,
      business: n.business,
      sipUsername: n.sip_username,
      notes: n.notes,
      forwardTo: `sip:${n.e164}@${el.sipHost}`,
    })),
    usage: usage.map((u) => ({
      id: u.public_id,
      name: u.name,
      calls: Number(u.calls),
      minutes: Number(u.minutes ?? 0),
      costUsd: Number(u.cost_micros ?? 0) / 1e6,
      charged: charged[wsIds[u.public_id]] ?? 0,
      wallet: Number(u.voice_wallet ?? 0),
      currency: u.voice_wallet_currency,
    })),
    logs: logs.map((l) => ({
      action: l.action,
      ok: Boolean(l.ok),
      detail: l.detail,
      provider: l.provider,
      business: l.business,
      at: l.created_at,
    })),
  };
}

const providerBody = z
  .object({
    name: z.string().trim().min(2).max(120),
    website: z.union([z.url({ protocol: /^https?$/ }).max(191), z.literal('')]),
    enabled: z.boolean(),
    priority: z.number().int().min(0).max(1000),
    sip: z
      .object({
        host: z.string().trim().max(190),
        port: z.number().int().min(1).max(65535),
        transport: z.enum(['udp', 'tcp', 'tls']),
        username: z.string().trim().max(120),
      })
      .partial(),
    password: z.string().max(200),
    rates: z
      .object({
        numberMonthlyUsd: z.number().min(0).max(1000).nullable(),
        inboundUsd: z.number().min(0).max(10).nullable(),
        outboundUsd: z.number().min(0).max(10).nullable(),
      })
      .partial(),
    notes: z.string().trim().max(2000),
  })
  .partial();

async function providerById(publicId) {
  const p = await db('voice_providers').where({ public_id: publicId }).first();
  if (!p) throw notFound('Provider');
  return p;
}

export async function saveProvider(publicId, body) {
  const p = await providerById(publicId);
  const patch = {};
  for (const k of ['name', 'enabled', 'priority', 'notes'])
    if (body[k] !== undefined) patch[k] = body[k];
  if (body.website !== undefined) patch.website = body.website || null;
  if (body.sip) {
    const sip = { ...(json(p.sip) ?? {}), ...body.sip };
    if (sip.host) {
      sip.host = cleanSipHost(sip.host);
      if (!validSipHost(sip.host))
        throw new AppError('VALIDATION_FAILED', 'That SIP host doesn’t look right.', 422, {
          details: { fields: { host: 'e.g. sip.provider.com' } },
        });
    }
    patch.sip = JSON.stringify(sip);
  }
  if (body.password !== undefined) patch.secret_enc = body.password ? encrypt(body.password) : null;
  if (body.rates) patch.rates = JSON.stringify({ ...(json(p.rates) ?? {}), ...body.rates });
  if (Object.keys(patch).length) await db('voice_providers').where({ id: p.id }).update(patch);
  return serializeProvider(await db('voice_providers').where({ id: p.id }).first());
}

export async function addProvider({ name }) {
  const key = `custom-${slugify(name, 24) || 'sip'}-${Date.now().toString(36)}`.slice(0, 40);
  const publicId = newPublicId();
  await db('voice_providers').insert({
    public_id: publicId,
    key,
    name,
    automation: 'manual',
    enabled: false,
    sip: JSON.stringify({ host: '', port: 5060, transport: 'udp' }),
    facts: JSON.stringify(providerInfo('custom').facts),
    rates: JSON.stringify({}),
  });
  return serializeProvider(await db('voice_providers').where({ public_id: publicId }).first());
}

export async function removeProvider(publicId) {
  const p = await providerById(publicId);
  if (!p.key.startsWith('custom-'))
    throw new AppError('NOT_ALLOWED', 'Built-in providers can only be switched off.', 409);
  if (await db('voice_pool_numbers').where({ provider_id: p.id, status: 'assigned' }).first('id'))
    throw new AppError('IN_USE', 'Businesses still use numbers from this provider.', 409);
  await db('voice_providers').where({ id: p.id }).delete();
}

export async function testProvider(publicId) {
  const p = await providerById(publicId);
  const sip = json(p.sip) ?? {};
  if (!sip.host) throw new AppError('VALIDATION_FAILED', 'Add the SIP host first.', 422);
  const r = await checkSipHost(sip);
  await db('voice_providers')
    .where({ id: p.id })
    .update({
      status: r.ok ? 'ok' : 'down',
      checked_at: new Date(),
      last_error: r.ok ? null : r.detail,
    });
  await logProvider({ providerId: p.id, action: 'provider.test', ok: r.ok, detail: r.detail });
  return r;
}

/** Add numbers bought by hand at the provider. One per line; optional per-number SIP login. */
export async function addPoolNumbers(
  providerPublicId,
  { numbers, country, sipUsername, sipPassword },
) {
  const p = await providerById(providerPublicId);
  const added = [];
  const skipped = [];
  for (const raw of numbers) {
    const e164 = normalizePhone(raw, country);
    if (!e164) {
      skipped.push({ number: raw, reason: 'Not a valid number' });
      continue;
    }
    if (
      (await db('voice_pool_numbers').where({ e164 }).first('id')) ||
      (await db('phone_numbers').where({ e164 }).whereNot({ status: 'released' }).first('id'))
    ) {
      skipped.push({ number: e164, reason: 'Already in use' });
      continue;
    }
    await db('voice_pool_numbers').insert({
      public_id: newPublicId(),
      provider_id: p.id,
      e164,
      country,
      sip_username: sipUsername || null,
      sip_password_enc: sipPassword ? encrypt(sipPassword) : null,
      status: 'available',
    });
    added.push(e164);
  }
  await logProvider({
    providerId: p.id,
    action: 'pool.add',
    ok: true,
    detail: `${added.length} added, ${skipped.length} skipped`,
  });
  return { added, skipped };
}

export async function retirePoolNumber(publicId) {
  const n = await db('voice_pool_numbers').where({ public_id: publicId }).first();
  if (!n) throw notFound('Number');
  if (n.status === 'assigned')
    throw new AppError(
      'IN_USE',
      'A business uses this number. It returns to the pool when they release it.',
      409,
    );
  await db('voice_pool_numbers').where({ id: n.id }).update({ status: 'retired' });
}

export function registerAdminAiPhoneRoutes(r) {
  const read = requirePlatform('admin.settings.read');
  const write = requirePlatform('admin.settings.write');
  r.get('/voice/ai-phone', read, async (req, res) => res.json(await adminOverview()));
  r.post('/voice/ai-phone/elevenlabs/test', write, async (req, res) => {
    const client = await platformClient();
    if (!client || client.isMock)
      return res.json({ ok: false, detail: 'Add the ElevenLabs API key first.' });
    try {
      const r2 = await client.check();
      await logProvider({ action: 'elevenlabs.test', ok: true, detail: r2.name });
      res.json({ ok: true, detail: `Connected (${r2.name}).` });
    } catch (err) {
      await logProvider({ action: 'elevenlabs.test', ok: false, detail: err.message });
      res.json({ ok: false, detail: err.message });
    }
  });
  r.post(
    '/voice/ai-phone/providers',
    write,
    validate({ body: z.object({ name: z.string().trim().min(2).max(120) }) }),
    async (req, res) => {
      const provider = await addProvider(req.valid.body);
      await audit(req, 'admin.voice.provider.add', { meta: { name: provider.name } });
      res.status(201).json({ provider });
    },
  );
  r.patch(
    '/voice/ai-phone/providers/:id',
    write,
    validate({ params: z.object({ id: ULID }), body: providerBody }),
    async (req, res) => {
      const provider = await saveProvider(req.valid.params.id, req.valid.body);
      await audit(req, 'admin.voice.provider.update', {
        meta: {
          provider: provider.key,
          fields: Object.keys(req.valid.body).filter((k) => k !== 'password'),
        },
      });
      res.json({ provider });
    },
  );
  r.delete(
    '/voice/ai-phone/providers/:id',
    write,
    validate({ params: z.object({ id: ULID }) }),
    async (req, res) => {
      await removeProvider(req.valid.params.id);
      await audit(req, 'admin.voice.provider.remove', { meta: { id: req.valid.params.id } });
      res.json({ ok: true });
    },
  );
  r.post(
    '/voice/ai-phone/providers/:id/test',
    write,
    validate({ params: z.object({ id: ULID }) }),
    async (req, res) => res.json(await testProvider(req.valid.params.id)),
  );
  r.post(
    '/voice/ai-phone/providers/:id/numbers',
    write,
    validate({
      params: z.object({ id: ULID }),
      body: z.object({
        numbers: z.array(z.string().trim().min(5).max(32)).min(1).max(200),
        country: z
          .string()
          .regex(/^[A-Z]{2}$/)
          .default('NG'),
        sipUsername: z.string().trim().max(120).optional(),
        sipPassword: z.string().max(200).optional(),
      }),
    }),
    async (req, res) => {
      const out = await addPoolNumbers(req.valid.params.id, req.valid.body);
      await audit(req, 'admin.voice.pool.add', { meta: { added: out.added.length } });
      res.status(201).json(out);
    },
  );
  r.delete(
    '/voice/ai-phone/numbers/:id',
    write,
    validate({ params: z.object({ id: ULID }) }),
    async (req, res) => {
      await retirePoolNumber(req.valid.params.id);
      await audit(req, 'admin.voice.pool.retire', { meta: { id: req.valid.params.id } });
      res.json({ ok: true });
    },
  );
  // Credit or debit a business's call wallet (refunds, goodwill).
  r.post(
    '/voice/ai-phone/wallets/:id',
    write,
    validate({
      params: z.object({ id: ULID }),
      body: z.object({
        amount: z
          .number()
          .int()
          .min(-100_000_000)
          .max(100_000_000)
          .refine((v) => v !== 0),
        note: z.string().trim().min(2).max(200),
      }),
    }),
    async (req, res) => {
      const ws = await db('workspaces').where({ public_id: req.valid.params.id }).first();
      if (!ws) throw notFound('Workspace');
      await moveWallet(ws, req.valid.body.amount, {
        reason: req.valid.body.amount > 0 ? 'grant' : 'adjust',
        note: req.valid.body.note,
      });
      if (req.valid.body.amount > 0) {
        const { resumeLines } = await import('./ai-phone.js');
        await resumeLines(ws).catch(() => {});
      }
      await audit(req, 'admin.voice.wallet', {
        meta: { workspace: ws.public_id, amount: req.valid.body.amount },
      });
      res.json({ wallet: await walletOf(ws) });
    },
  );
}
