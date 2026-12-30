/**
 * Dashboard API for the AI receptionist (tenant router): settings, numbers,
 * calls, the test-call simulator, lead sources, leads, DNC and analytics.
 */
import { z } from 'zod';
import { db } from '../../db/knex.js';
import { validate } from '../../middleware/validate.js';
import { requirePermission } from '../../middleware/tenant.js';
import { audit } from '../../lib/audit.js';
import { AppError, notFound } from '../../lib/errors.js';
import { signedUrl } from '../../adapters/storage/index.js';
import {
  receptionistSettings,
  receptionistSchema,
  complianceSettings,
  complianceSchema,
  saveSection,
  isOpen,
} from './settings.js';
import * as numbers from './numbers.js';
import * as voicebip from './voicebip.js';
import * as ownTwilio from './own-twilio.js';
import { normalizePhone } from '../../lib/phone.js';
import * as waCalls from './whatsapp-calls.js';
import { applyPhoneVoice, phoneVoices } from './phone-voices.js';
import { callBack } from './callback.js';
import { CALL_FIELDS, startCall, finishCall, analyzeCall } from './calls.js';
import { greeting, ivrTurn } from './ivr.js';
import { realtimeAvailable } from './gateway.js';
import { registerLeadRoutes } from './leads.routes.js';
import { registerAiPhoneRoutes } from './ai-phone.routes.js';
import { queueAgentSync } from './ai-phone.js';

const ULID = z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/);
const WS = z.object({ ws: ULID });
const CP = z.object({ ws: ULID, callId: ULID });
const NP = z.object({ ws: ULID, numberId: ULID });
const json = (v) => (typeof v === 'string' ? JSON.parse(v) : (v ?? null));

async function callByPublic(repo, id) {
  const c = await repo.table('calls').where({ public_id: id }).first();
  if (!c) throw notFound('Call');
  return c;
}

async function withContacts(rows) {
  const ids = [...new Set(rows.map((r) => r.contact_id).filter(Boolean))];
  const contacts = ids.length
    ? await db('contacts').whereIn('id', ids).select('id', 'public_id', 'name', 'phone_e164')
    : [];
  const m = new Map(contacts.map((c) => [c.id, c]));
  return rows.map((r) => {
    const c = m.get(r.contact_id);
    return CALL_FIELDS(r, {
      contact: c ? { id: c.public_id, name: c.name, phone: c.phone_e164 } : null,
    });
  });
}

const listQuery = z.object({
  outcome: z
    .enum(['answered', 'booked', 'transferred', 'voicemail', 'missed', 'spam', 'abandoned'])
    .optional(),
  q: z.string().trim().max(80).optional(),
  urgent: z.enum(['1']).optional(),
  page: z.coerce.number().int().min(1).max(1000).default(1),
});

export function registerReceptionistRoutes(r) {
  registerAiPhoneRoutes(r);
  // ---------------- settings ----------------
  r.get('/receptionist', requirePermission('workspace.read'), async (req, res) => {
    const ws = req.ctx.workspace;
    const s = receptionistSettings(ws);
    const nums = await req.ctx.repo
      .table('phone_numbers')
      .whereNot('status', 'released')
      .orderBy('id');
    res.json({
      settings: s,
      compliance: complianceSettings(ws),
      numbers: nums.map(numbers.serializeNumber),
      openNow: isOpen(ws),
      realtime: await realtimeAvailable(ws, s),
      forwardingGuides: numbers.FORWARDING_GUIDES,
      voicebip: await voicebip.ownStatus(ws),
    });
  });
  // Voices for Voicebip lines, labelled female / male and Nigerian accent first (D-154).
  r.get('/receptionist/phone-voices', validate({ params: WS }), async (req, res) => {
    res.json(await phoneVoices(req.ctx.workspace));
  });
  r.patch(
    '/receptionist/settings',
    requirePermission('settings.manage'),
    validate({ params: WS, body: receptionistSchema }),
    async (req, res) => {
      const b = req.valid.body;
      if (
        b.botId &&
        !(await req.ctx.repo
          .table('bots')
          .where({ public_id: b.botId })
          .whereNull('deleted_at')
          .first('id'))
      )
        throw new AppError('VALIDATION_FAILED', 'Please check the highlighted fields', 422, {
          details: { fields: { botId: 'Unknown assistant' } },
        });
      // A new phone voice goes to the Voicebip lines first, so a refused voice isn't saved (D-154).
      if (
        b.phoneVoice !== undefined &&
        b.phoneVoice !== receptionistSettings(req.ctx.workspace).phoneVoice
      )
        await applyPhoneVoice(req.ctx.workspace, b.phoneVoice);
      const settings = await saveSection(req.ctx.workspace, 'receptionist', b);
      // ElevenLabs lines (D-217) get the new greeting, rules and transfer number too.
      await queueAgentSync(req.ctx.workspace).catch(() => {});
      await audit(req, 'receptionist.settings.update', {
        targetType: 'workspace',
        targetId: req.ctx.workspace.public_id,
      });
      res.json({ settings });
    },
  );
  r.patch(
    '/receptionist/compliance',
    requirePermission('settings.manage'),
    validate({ params: WS, body: complianceSchema }),
    async (req, res) => {
      const compliance = await saveSection(req.ctx.workspace, 'compliance', req.valid.body);
      await audit(req, 'receptionist.compliance.update', {
        targetType: 'workspace',
        targetId: req.ctx.workspace.public_id,
      });
      res.json({ compliance });
    },
  );

  // ---------------- numbers ----------------
  r.get(
    '/receptionist/numbers/search',
    requirePermission('channels.manage'),
    validate({
      params: WS,
      query: z.object({
        country: z
          .string()
          .regex(/^[A-Z]{2}$/)
          .default('US'),
        type: z.enum(['local', 'toll_free', 'mobile']).default('local'),
        areaCode: z
          .string()
          .regex(/^\d{2,5}$/)
          .optional(),
        contains: z
          .string()
          .regex(/^[0-9*]{2,10}$/)
          .optional(),
      }),
    }),
    async (req, res) => res.json(await numbers.searchNumbers(req.valid.query)),
  );
  r.post(
    '/receptionist/numbers',
    requirePermission('channels.manage'),
    validate({
      params: WS,
      body: z.object({
        // Provider results can be formatted ("+1 214-555-0142"): keep + and digits.
        e164: z.string().trim().min(5).max(40),
        type: z.enum(['local', 'toll_free', 'mobile']).default('local'),
        country: z
          .string()
          .transform((v) => v.toUpperCase())
          .pipe(z.string().regex(/^[A-Z]{2}$/))
          .default('US'),
        locality: z
          .string()
          .nullish()
          .transform((v) => (v ? v.slice(0, 120) : null)),
        forwardedFrom: z
          .string()
          .regex(/^\+?[0-9 ()-]{7,20}$/)
          .nullish(),
      }),
    }),
    async (req, res) => {
      const b = req.valid.body;
      // Providers can format numbers ("+1 214-555-0142", "12145550142"): read it for the chosen country.
      const e164 = normalizePhone(b.e164, b.country);
      if (!e164)
        throw new AppError(
          'VALIDATION_FAILED',
          'That number doesn’t look right. Pick another one.',
          422,
          {
            details: { fields: { e164: 'Not a full international number' } },
          },
        );
      const s = receptionistSettings(req.ctx.workspace);
      const row = await numbers.buyNumber(req.ctx.workspace, { ...b, e164 }, { botId: s.botId });
      if (b.forwardedFrom)
        await db('phone_numbers').where({ id: row.id }).update({ forwarded_from: b.forwardedFrom });
      await audit(req, 'receptionist.number.buy', {
        targetType: 'phone_number',
        targetId: row.public_id,
        meta: { e164: row.e164 },
      });
      res.status(201).json({
        number: numbers.serializeNumber(await db('phone_numbers').where({ id: row.id }).first()),
      });
    },
  );
  // One click: the first free number in the business's country, wired to the receptionist.
  r.post(
    '/receptionist/numbers/connect',
    requirePermission('channels.manage'),
    validate({
      params: WS,
      body: z.object({
        country: z
          .string()
          .regex(/^[A-Z]{2}$/)
          .optional(),
        areaCode: z
          .string()
          .regex(/^\d{2,5}$/)
          .nullish(),
        type: z.enum(['local', 'toll_free', 'mobile']).default('local'),
      }),
    }),
    async (req, res) => {
      const s = receptionistSettings(req.ctx.workspace);
      const row = await numbers.connectLine(req.ctx.workspace, req.valid.body, { botId: s.botId });
      await audit(req, 'receptionist.number.connect', {
        targetType: 'phone_number',
        targetId: row.public_id,
        meta: { e164: row.e164 },
      });
      res.status(201).json({ number: numbers.serializeNumber(row) });
    },
  );
  // The business's own Voicebip account (D-128): their key, their bill, no plan limits.
  r.get('/receptionist/voicebip', requirePermission('workspace.read'), async (req, res) =>
    res.json(await voicebip.ownStatus(req.ctx.workspace)),
  );
  r.post(
    '/receptionist/voicebip',
    requirePermission('channels.manage'),
    validate({
      params: WS,
      body: z.object({
        apiKey: z.string().trim().min(10).max(300),
        signingSecret: z.string().trim().max(300).optional(),
      }),
    }),
    async (req, res) => {
      const out = await voicebip.connectOwn(req.ctx.workspace, req.valid.body);
      await audit(req, 'receptionist.voicebip.connect', { targetType: 'integration' });
      res.status(201).json(out);
    },
  );
  r.delete(
    '/receptionist/voicebip',
    requirePermission('channels.manage'),
    validate({ params: WS }),
    async (req, res) => {
      await voicebip.disconnectOwn(req.ctx.workspace);
      await audit(req, 'receptionist.voicebip.disconnect', { targetType: 'integration' });
      res.json(await voicebip.ownStatus(req.ctx.workspace));
    },
  );
  // D-195: what this business can do for a line in a country (ours, or its own Twilio/Voicebip account).
  r.get(
    '/receptionist/numbers/options',
    requirePermission('workspace.read'),
    validate({
      params: WS,
      query: z.object({
        country: z
          .string()
          .transform((v) => v.toUpperCase())
          .pipe(z.string().regex(/^[A-Z]{2}$/))
          .optional(),
      }),
    }),
    async (req, res) =>
      res.json(
        await numbers.lineOptions(
          req.ctx.workspace,
          req.valid.query.country ?? req.ctx.workspace.country ?? 'US',
        ),
      ),
  );
  // The business's own Twilio account (D-195): any country Twilio sells numbers in, on their bill.
  r.get('/receptionist/twilio', requirePermission('workspace.read'), async (req, res) =>
    res.json(await ownTwilio.twilioStatus(req.ctx.workspace)),
  );
  r.post(
    '/receptionist/twilio',
    requirePermission('channels.manage'),
    validate({
      params: WS,
      body: z.object({
        accountSid: z
          .string()
          .trim()
          .regex(/^AC[0-9a-fA-F]{32}$/, 'Starts with AC, then 32 letters and numbers'),
        authToken: z.string().trim().min(16).max(128),
      }),
    }),
    async (req, res) => {
      const out = await ownTwilio.connectTwilio(req.ctx.workspace, req.valid.body);
      await audit(req, 'receptionist.twilio.connect', { targetType: 'integration' });
      res.status(201).json(out);
    },
  );
  r.delete(
    '/receptionist/twilio',
    requirePermission('channels.manage'),
    validate({ params: WS }),
    async (req, res) => {
      const out = await ownTwilio.disconnectTwilio(req.ctx.workspace);
      await audit(req, 'receptionist.twilio.disconnect', { targetType: 'integration' });
      res.json(out);
    },
  );
  r.get('/receptionist/twilio/numbers', requirePermission('channels.manage'), async (req, res) =>
    res.json({ numbers: await ownTwilio.listTwilioNumbers(req.ctx.workspace) }),
  );
  r.post(
    '/receptionist/numbers/connect-twilio',
    requirePermission('channels.manage'),
    validate({
      params: WS,
      body: z.object({
        sid: z
          .string()
          .regex(/^PN[0-9a-fA-F]{32}$/)
          .nullish(),
        country: z
          .string()
          .transform((v) => v.toUpperCase())
          .pipe(z.string().regex(/^[A-Z]{2}$/))
          .default('US'),
        areaCode: z
          .string()
          .regex(/^\d{2,5}$/)
          .nullish(),
      }),
    }),
    async (req, res) => {
      const s = receptionistSettings(req.ctx.workspace);
      const row = await ownTwilio.connectTwilioLine(req.ctx.workspace, req.valid.body, {
        botId: s.botId,
      });
      await audit(req, 'receptionist.number.connect', {
        targetType: 'phone_number',
        targetId: row.public_id,
        meta: { e164: row.e164, ownAccount: true, provider: 'twilio' },
      });
      res.status(201).json({ number: numbers.serializeNumber(row) });
    },
  );
  // WhatsApp calls answered by the AI receptionist (D-178).
  const WA = z.object({ ws: ULID, channelId: ULID });
  r.get(
    '/channels/:channelId/whatsapp-calls',
    requirePermission('workspace.read'),
    validate({ params: WA }),
    async (req, res) =>
      res.json(await waCalls.whatsappCallStatus(req.ctx.workspace, req.valid.params.channelId)),
  );
  r.post(
    '/channels/:channelId/whatsapp-calls',
    requirePermission('channels.manage'),
    validate({ params: WA }),
    async (req, res) => {
      const out = await waCalls.startWhatsappCalls(req.ctx.workspace, req.valid.params.channelId);
      await audit(req, 'channels.whatsapp_calls.start', { targetType: 'channel' });
      res.json(out);
    },
  );
  r.delete(
    '/channels/:channelId/whatsapp-calls',
    requirePermission('channels.manage'),
    validate({ params: WA }),
    async (req, res) => {
      const out = await waCalls.stopWhatsappCalls(req.ctx.workspace, req.valid.params.channelId);
      await audit(req, 'channels.whatsapp_calls.stop', { targetType: 'channel' });
      res.json(out);
    },
  );
  r.post(
    '/receptionist/numbers/connect-own',
    requirePermission('channels.manage'),
    validate({
      params: WS,
      body: z.object({
        areaCode: z
          .string()
          .regex(/^\d{2,5}$/)
          .nullish(),
      }),
    }),
    async (req, res) => {
      const s = receptionistSettings(req.ctx.workspace);
      const row = await numbers.connectOwnLine(req.ctx.workspace, req.valid.body, {
        botId: s.botId,
      });
      await audit(req, 'receptionist.number.connect', {
        targetType: 'phone_number',
        targetId: row.public_id,
        meta: { e164: row.e164, ownAccount: true },
      });
      res.status(201).json({ number: numbers.serializeNumber(row) });
    },
  );
  r.patch(
    '/receptionist/numbers/:numberId',
    requirePermission('channels.manage'),
    validate({
      params: NP,
      body: z.object({
        forwardedFrom: z
          .string()
          .regex(/^\+?[0-9 ()-]{7,20}$/)
          .nullable(),
      }),
    }),
    async (req, res) => {
      const n = await numbers.getNumber(req.ctx.repo, req.valid.params.numberId);
      await req.ctx.repo
        .table('phone_numbers')
        .where({ id: n.id })
        .update({ forwarded_from: req.valid.body.forwardedFrom });
      res.json({
        number: numbers.serializeNumber(
          await req.ctx.repo.table('phone_numbers').where({ id: n.id }).first(),
        ),
      });
    },
  );
  r.delete(
    '/receptionist/numbers/:numberId',
    requirePermission('channels.manage'),
    validate({ params: NP }),
    async (req, res) => {
      const n = await numbers.getNumber(req.ctx.repo, req.valid.params.numberId);
      await numbers.releaseNumber(n);
      await audit(req, 'receptionist.number.release', {
        targetType: 'phone_number',
        targetId: n.public_id,
        meta: { e164: n.e164 },
      });
      res.json({ ok: true });
    },
  );

  // ---------------- calls ----------------
  r.get(
    '/receptionist/calls',
    requirePermission('inbox.read'),
    validate({ params: WS, query: listQuery }),
    async (req, res) => {
      const { outcome, q, urgent, page } = req.valid.query;
      const per = 25;
      const base = () => {
        // Test calls from the simulator stay out of the call log (they open from the Test call page).
        const qb = req.ctx.repo.table('calls').whereNot('engine', 'simulator');
        if (outcome) qb.where('outcome', outcome);
        if (urgent) qb.where('urgency', 'high');
        if (q) {
          const like = `%${q.replace(/[%_\\]/g, '\\$&')}%`;
          qb.where((w) =>
            w
              .where('from_number', 'like', like)
              .orWhere('to_number', 'like', like)
              .orWhere('summary', 'like', like)
              .orWhereIn(
                'contact_id',
                db('contacts')
                  .where({ workspace_id: req.ctx.workspace.id })
                  .where('name', 'like', like)
                  .select('id'),
              ),
          );
        }
        return qb;
      };
      const [{ n }] = await base().count({ n: '*' });
      const rows = await base()
        .orderBy('started_at', 'desc')
        .limit(per)
        .offset((page - 1) * per);
      res.json({ calls: await withContacts(rows), total: Number(n), page, per });
    },
  );
  r.get(
    '/receptionist/calls/:callId',
    requirePermission('inbox.read'),
    validate({ params: CP }),
    async (req, res) => {
      const c = await callByPublic(req.ctx.repo, req.valid.params.callId);
      const [call] = await withContacts([c]);
      const file = c.recording_file_id
        ? await db('files').where({ id: c.recording_file_id }).first('storage_key')
        : null;
      const booking = c.booking_id
        ? await db('bookings').where({ id: c.booking_id }).first('public_id', 'starts_at', 'status')
        : null;
      const conv = c.conversation_id
        ? await db('conversations').where({ id: c.conversation_id }).first('public_id')
        : null;
      res.json({
        call: {
          ...call,
          transcript: json(c.transcript) ?? [],
          recordingUrl: file ? signedUrl(file.storage_key, 3600) : null,
          recordingS: c.recording_s,
          booking: booking
            ? { id: booking.public_id, startsAt: booking.starts_at, status: booking.status }
            : null,
          conversationId: conv?.public_id ?? null,
          costMicros: Number(c.cost_micros ?? 0),
        },
      });
    },
  );
  r.post(
    '/receptionist/calls/:callId/reanalyze',
    requirePermission('inbox.reply'),
    validate({ params: CP }),
    async (req, res) => {
      const c = await callByPublic(req.ctx.repo, req.valid.params.callId);
      await req.ctx.repo
        .table('calls')
        .where({ id: c.id })
        .update({ analyzed_at: null, alerted_at: new Date() });
      await analyzeCall(c.id);
      const [call] = await withContacts([
        await req.ctx.repo.table('calls').where({ id: c.id }).first(),
      ]);
      res.json({ call });
    },
  );

  // Call the customer back on the line they called: connect them to you, or let the AI talk (D-155).
  r.post(
    '/receptionist/calls/:callId/call-back',
    requirePermission('inbox.reply'),
    validate({
      params: CP,
      body: z.object({
        mode: z.enum(['connect', 'ai']).default('connect'),
        agentPhone: z.string().trim().max(32).nullish(),
      }),
    }),
    async (req, res) => {
      const origin = await callByPublic(req.ctx.repo, req.valid.params.callId);
      const user = await db('users').where({ id: req.ctx.user.id }).first();
      const c = await callBack(req.ctx.workspace, {
        origin,
        mode: req.valid.body.mode,
        agentPhone: req.valid.body.agentPhone || null,
        user,
      });
      await audit(req, 'receptionist.call_back', {
        targetType: 'call',
        targetId: c.public_id,
        meta: { mode: req.valid.body.mode },
      });
      const [call] = await withContacts([c]);
      res.status(201).json({ call });
    },
  );

  // ---------------- test-call simulator (IVR engine, typed instead of spoken) ----------------
  r.post(
    '/receptionist/simulator',
    requirePermission('settings.manage'),
    validate({
      params: WS,
      body: z.object({
        from: z
          .string()
          .regex(/^\+?[0-9 ()-]{7,20}$/)
          .default('+15555550142'),
      }),
    }),
    async (req, res) => {
      const ws = req.ctx.workspace;
      const number = await req.ctx.repo
        .table('phone_numbers')
        .where({ status: 'active' })
        .orderBy('id')
        .first();
      const call = await startCall(ws, {
        number,
        from: req.valid.body.from,
        to: number?.e164 ?? 'simulator',
        engine: 'simulator',
      });
      const say = greeting(ws);
      const { appendTranscript } = await import('./calls.js');
      await appendTranscript(call, 'ai', say);
      res.status(201).json({ callId: call.public_id, say, action: 'gather' });
    },
  );
  r.post(
    '/receptionist/simulator/:callId',
    requirePermission('settings.manage'),
    validate({ params: CP, body: z.object({ text: z.string().trim().max(500).nullable() }) }),
    async (req, res) => {
      const c = await callByPublic(req.ctx.repo, req.valid.params.callId);
      if (c.engine !== 'simulator' || c.ended_at)
        throw new AppError('CALL_ENDED', 'This test call has ended.', 409);
      const turn = await ivrTurn(req.ctx.workspace, c, req.valid.body.text || null);
      if (turn.action !== 'gather') await finishSim(c);
      res.json(turn);
    },
  );
  r.post(
    '/receptionist/simulator/:callId/hangup',
    requirePermission('settings.manage'),
    validate({ params: CP }),
    async (req, res) => {
      const c = await callByPublic(req.ctx.repo, req.valid.params.callId);
      if (c.engine !== 'simulator') throw notFound('Call');
      const done = await finishSim(c);
      const [call] = await withContacts([done]);
      res.json({ call });
    },
  );

  registerLeadRoutes(r);
}

async function finishSim(c) {
  await finishCall(c, {});
  await analyzeCall(c.id);
  return db('calls').where({ id: c.id }).first();
}
