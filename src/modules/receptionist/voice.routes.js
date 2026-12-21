/**
 * Voice webhooks for every provider (Telnyx TeXML, Signals OneML, Twilio TwiML;
 * each request verified with its provider's signature, D-067):
 *   /voice/incoming/:number      a call to one of our numbers → instructions
 *   /voice/ivr/:call             speech turn (<Gather> action)
 *   /voice/dial/:call            result of forwarding to the business
 *   /voice/voicemail/:call       <Record> finished
 *   /voice/recording/:call       call recording ready
 *   /voice/number-status/:number call status callbacks (ended, missed…)
 *   /voice/outbound/:call        instructions for calls we place (speed-to-lead)
 *   /voice/session/:call         realtime session config for the voice-gateway (token auth)
 *   /voice/byom/:number          Voicebip: screening, caller turns and call events as JSON (D-128)
 */
import express from 'express';
import { isFiller } from './understanding.js';
import { db } from '../../db/knex.js';
import { env } from '../../config/env.js';
import { logger } from '../../lib/logger.js';
import { enqueue } from '../../jobs/queue.js';
import { voiceDriver } from '../../adapters/voice/index.js';
import { receptionistSettings, isOpen, fill } from './settings.js';
import { voiceAllowance } from '../billing/limits.js';
import { startCall, finishCall, patchCall, appendTranscript } from './calls.js';
import { greeting, ivrTurn } from './ivr.js';
import { realtimeAvailable, gatewayUrl, streamToken, verifyStreamToken } from './gateway.js';
import { getSetting, getSecret } from '../platform/settings.service.js';
import { sessionConfig } from './realtime.js';
import * as T from './twiml.js';
import { numberDriver, noteWebhook } from './voicebip.js';
import { verifyVoicebipSignature } from '../../adapters/voice/voicebip.js';
import { ensureLineVoice } from './phone-voices.js';
import { forSpeech } from './twiml.js';
import { screenCaller } from './guards.js';
import { callbackOpening } from './callback.js';

export const voiceRouter = express.Router();
// Keep the raw body: Telnyx signs it byte for byte.
const form = express.urlencoded({
  extended: false,
  limit: '256kb',
  verify: (req, res, buf) => {
    req.rawBody = buf.toString('utf8');
  },
});
const base = () => env.APP_URL.replace(/\/$/, '');

const handle = (fn) => async (req, res) => {
  try {
    await fn(req, res);
  } catch (err) {
    logger.error({ err, path: req.path }, 'voice webhook failed');
    if (!res.headersSent)
      res
        .type('text/xml')
        .send(
          T.response(
            T.say('Sorry, something went wrong. Please call back in a moment.'),
            T.hangup(),
          ),
        );
  }
};

const xml = (res, ...parts) => res.type('text/xml').send(T.response(...parts));

/** A call the cost guards refused: logged as spam (no text-back, no analysis). */
async function dropCall(call) {
  await patchCall(call, { outcome: 'spam' });
  await finishCall(call, { durationS: 0 });
}

/** The number's provider signed this request (demo numbers: only while Demo Mode allows). */
async function verified(req, number) {
  const driver = await voiceDriver(number.provider);
  if (!driver) return false;
  return driver.verifyWebhook({
    url: `${base()}${req.originalUrl}`,
    params: req.body ?? {},
    headers: req.headers,
    rawBody: req.rawBody ?? '',
  });
}

async function loadCall(req, res) {
  const call = await db('calls').where({ public_id: req.params.call }).first();
  if (!call) return void res.sendStatus(404);
  const number = call.phone_number_id
    ? await db('phone_numbers').where({ id: call.phone_number_id }).first()
    : null;
  if (!number || !(await verified(req, number))) return void res.sendStatus(401);
  const ws = await db('workspaces').where({ id: call.workspace_id }).first();
  return { call, number, ws, M: await markupFor(number, ws) };
}

const DIALECT = { telnyx: 'texml', signals: 'oneml', twilio: 'twiml', demo: 'twiml' };
async function markupFor(number, ws) {
  return T.markup(
    DIALECT[number.provider] ?? 'twiml',
    (await getSetting('voice')).ivr,
    receptionistSettings(ws).language,
  );
}

/** Hand the call to the AI: the realtime engine when available, else the speech IVR. */
async function aiMarkup(ws, call, M, { recording }) {
  const s = receptionistSettings(ws);
  // Out of voice minutes (and no pay-as-you-go): take a message instead of failing the call.
  const number = call.phone_number_id
    ? await db('phone_numbers').where({ id: call.phone_number_id }).first()
    : null;
  if (!(await voiceAllowance(ws, { number })).ok) {
    await patchCall(call, { engine: 'voicemail' });
    return voicemailMarkup(ws, call, M);
  }
  if (await realtimeAvailable(ws, s)) {
    await patchCall(call, { engine: 'realtime' });
    const parts = [];
    if (recording && s.recording.disclosure) parts.push(M.say(s.recording.disclosure));
    parts.push(
      M.stream(await gatewayUrl(), { callId: call.public_id, token: streamToken(call.public_id) }),
    );
    return parts;
  }
  await patchCall(call, { engine: 'ivr' });
  const g = greeting(ws, { recording });
  await appendTranscript(call, 'ai', g);
  return [
    M.gather(g, `${base()}/voice/ivr/${call.public_id}`),
    M.redirect(`${base()}/voice/ivr/${call.public_id}`),
  ];
}

function voicemailMarkup(ws, call, M) {
  const s = receptionistSettings(ws);
  return [
    M.say(fill(s.voicemailGreeting, { business: ws.name })),
    M.record({
      action: `${base()}/voice/voicemail/${call.public_id}`,
      maxLength: 120,
      timeout: 5,
      trim: 'trim-silence',
    }),
    M.say('We didn’t get a message. Goodbye.'),
    M.hangup(),
  ];
}

voiceRouter.post(
  '/incoming/:number',
  form,
  handle(async (req, res) => {
    const number = await db('phone_numbers')
      .where({ public_id: req.params.number, status: 'active' })
      .first();
    if (!number) return res.sendStatus(404);
    if (!(await verified(req, number))) return res.sendStatus(401);
    const ws = await db('workspaces').where({ id: number.workspace_id }).first();
    const M = await markupFor(number, ws);
    const b = req.body ?? {};
    let call = b.CallSid ? await db('calls').where({ provider_sid: b.CallSid }).first() : null;
    if (!call)
      call = await startCall(ws, {
        number,
        from: b.From,
        to: b.To ?? number.e164,
        sid: b.CallSid ?? null,
        engine: 'ivr',
      });
    // Cost guard (D-129): blocked or flooding callers are dropped before anything is spoken.
    if (!(await screenCaller(ws, b.From, { exceptCallId: call.id })).ok) {
      await dropCall(call);
      return xml(res, M.hangup());
    }
    const s = receptionistSettings(ws);
    const open = isOpen(ws);
    const driver = await voiceDriver(number.provider);
    // Whole-call recording needs the provider to start one on a live call (not Signals, not demo).
    const recording = Boolean(s.recording.enabled && driver?.canRecordLiveCalls);
    if (recording)
      await enqueue(
        'calls.record',
        { callId: call.id },
        { workspaceId: ws.id, delayMs: 1500, maxAttempts: 2 },
      );

    const forwardTo = s.forwardTo;
    if (!s.enabled) {
      if (forwardTo) {
        await patchCall(call, { engine: 'forward' });
        return xml(
          res,
          M.dial(forwardTo, {
            action: `${base()}/voice/dial/${call.public_id}`,
            timeout: s.ringSeconds,
            callerId: number.line_kind === 'whatsapp' ? undefined : number.e164,
          }),
        );
      }
      await patchCall(call, { engine: 'voicemail' });
      return xml(res, ...voicemailMarkup(ws, call, M));
    }
    if (open && forwardTo && s.whenOpen !== 'ai') {
      await patchCall(call, { engine: 'forward' });
      const then = s.whenOpen === 'forward_then_ai' ? 'ai' : 'voicemail';
      return xml(
        res,
        M.dial(forwardTo, {
          action: `${base()}/voice/dial/${call.public_id}?then=${then}`,
          timeout: s.ringSeconds,
          callerId: number.line_kind === 'whatsapp' ? undefined : number.e164,
        }),
      );
    }
    if (!open && s.whenClosed === 'voicemail') {
      await patchCall(call, { engine: 'voicemail' });
      return xml(res, ...voicemailMarkup(ws, call, M));
    }
    return xml(res, ...(await aiMarkup(ws, call, M, { recording })));
  }),
);

voiceRouter.post(
  '/ivr/:call',
  form,
  handle(async (req, res) => {
    const ctx = await loadCall(req, res);
    if (!ctx) return;
    const { ws, call, M } = ctx;
    const s = receptionistSettings(ws);
    const said = String(req.body?.SpeechResult ?? '').trim() || null;
    const turn = await ivrTurn(ws, call, said);
    if (turn.action === 'transfer')
      return xml(
        res,
        M.say(turn.say),
        M.dial(turn.transferTo, {
          action: `${base()}/voice/dial/${call.public_id}?then=voicemail&transfer=1`,
          timeout: s.ringSeconds,
          callerId: ctx.number.e164,
        }),
      );
    if (turn.action === 'hangup') return xml(res, M.say(turn.say), M.hangup());
    return xml(
      res,
      M.gather(turn.say, `${base()}/voice/ivr/${call.public_id}`),
      M.redirect(`${base()}/voice/ivr/${call.public_id}`),
    );
  }),
);

voiceRouter.post(
  '/dial/:call',
  form,
  handle(async (req, res) => {
    const ctx = await loadCall(req, res);
    if (!ctx) return;
    const { ws, call, M } = ctx;
    const status = req.body?.DialCallStatus;
    if (status === 'completed' || status === 'answered') {
      await patchCall(call, {
        outcome: req.query.transfer ? 'transferred' : 'answered',
        transferred_to: req.query.transfer
          ? call.transferred_to
          : receptionistSettings(ws).forwardTo,
      });
      return xml(res, M.hangup());
    }
    // Nobody picked up.
    if (req.query.transfer) await patchCall(call, { outcome: null });
    if (req.query.then === 'ai')
      return xml(res, ...(await aiMarkup(ws, call, M, { recording: false })));
    return xml(res, ...voicemailMarkup(ws, call, M));
  }),
);

voiceRouter.post(
  '/voicemail/:call',
  form,
  handle(async (req, res) => {
    const ctx = await loadCall(req, res);
    if (!ctx) return;
    const { call, ws, M } = ctx;
    const b = req.body ?? {};
    if (b.RecordingUrl && Number(b.RecordingDuration ?? 0) > 1) {
      await patchCall(call, { outcome: 'voicemail' });
      await enqueue(
        'calls.recording',
        {
          callId: call.id,
          url: b.RecordingUrl,
          sid: b.RecordingSid,
          seconds: b.RecordingDuration,
          transcribe: true,
        },
        { workspaceId: ws.id, maxAttempts: 4 },
      );
    }
    return xml(res, M.say('Thanks, we got your message. Goodbye!'), M.hangup());
  }),
);

voiceRouter.post(
  '/recording/:call',
  form,
  handle(async (req, res) => {
    const ctx = await loadCall(req, res);
    if (!ctx) return;
    const b = req.body ?? {};
    if (b.RecordingStatus === 'completed' && b.RecordingUrl)
      await enqueue(
        'calls.recording',
        {
          callId: ctx.call.id,
          url: b.RecordingUrl,
          sid: b.RecordingSid,
          seconds: b.RecordingDuration,
        },
        { workspaceId: ctx.ws.id, maxAttempts: 4 },
      );
    res.sendStatus(204);
  }),
);

const ENDED = ['completed', 'busy', 'no-answer', 'failed', 'canceled'];

voiceRouter.post(
  '/number-status/:number',
  form,
  handle(async (req, res) => {
    const number = await db('phone_numbers').where({ public_id: req.params.number }).first();
    if (!number) return res.sendStatus(404);
    if (!(await verified(req, number))) return res.sendStatus(401);
    const b = req.body ?? {};
    const call = b.CallSid
      ? await db('calls')
          .where({ provider_sid: b.CallSid, workspace_id: number.workspace_id })
          .first()
      : null;
    if (call && ENDED.includes(b.CallStatus))
      await finishCall(call, {
        durationS: b.CallDuration ? Number(b.CallDuration) : null,
        providerStatus: b.CallStatus,
      });
    else if (call && b.CallStatus === 'in-progress' && !call.answered_at)
      await patchCall(call, { answered_at: new Date() });
    res.sendStatus(204);
  }),
);

/** Outbound calls (speed-to-lead): same status callback, AI greeting for the lead. */
voiceRouter.post(
  '/outbound/:call',
  form,
  handle(async (req, res) => {
    const ctx = await loadCall(req, res);
    if (!ctx) return;
    const { ws, call, M } = ctx;
    const b = req.body ?? {};
    if (b.AnsweredBy && /machine|fax/.test(b.AnsweredBy)) {
      await patchCall(call, { outcome: 'voicemail' });
      return xml(
        res,
        M.say(
          `Hi, this is ${ws.name} returning your enquiry. We’ve sent you a text: reply any time, or call us back on this number. Thanks!`,
        ),
        M.hangup(),
      );
    }
    if (b.CallStatus && ENDED.includes(b.CallStatus)) {
      await finishCall(call, {
        durationS: Number(b.CallDuration ?? 0),
        providerStatus: b.CallStatus,
      });
      return res.sendStatus(204);
    }
    await patchCall(call, { answered_at: new Date() });
    // A call-back from the dashboard that connects the customer to a team member (D-155).
    const open = await callbackOpening(ws, call);
    if (open?.transferTo)
      return xml(
        res,
        M.say(open.say),
        M.dial(open.transferTo, { timeout: 30, callerId: ctx.number.e164 }),
      );
    return xml(res, ...(await aiMarkup(ws, call, M, { recording: false })));
  }),
);

/** Realtime session config for the voice-gateway (HMAC token from the stream URL / parameters). */
voiceRouter.get(
  '/session/:call',
  handle(async (req, res) => {
    const token = String(req.get('x-gateway-token') ?? '');
    if (!verifyStreamToken(req.params.call, token)) return res.sendStatus(401);
    const call = await db('calls').where({ public_id: req.params.call }).first();
    if (!call) return res.sendStatus(404);
    res.json(await sessionConfig(call));
  }),
);

/** Tool calls from the voice-gateway. */
voiceRouter.post(
  '/session/:call/:action',
  express.json({ limit: '64kb' }),
  handle(async (req, res) => {
    const token = String(req.get('x-gateway-token') ?? '');
    if (!verifyStreamToken(req.params.call, token)) return res.sendStatus(401);
    const call = await db('calls').where({ public_id: req.params.call }).first();
    if (!call) return res.sendStatus(404);
    const { sessionAction } = await import('./realtime.js');
    res.json(await sessionAction(call, req.params.action, req.body ?? {}));
  }),
);

// ---------------- Voicebip (D-128) ----------------
// Voicebip does speech-to-text and text-to-speech; we answer each turn with text.
const byomJson = express.json({
  limit: '256kb',
  verify: (req, res, buf) => {
    req.rawBody = buf.toString('utf8');
  },
});
const VOICEBIP_STATUS = {
  no_answer: 'no-answer',
  busy: 'busy',
  failed: 'failed',
  canceled: 'canceled',
};

/** What to say when the line can't go to the AI: take a spoken message (Voicebip has no voicemail). */
async function messageMode(ws, call) {
  const state = typeof call.state === 'string' ? JSON.parse(call.state) : (call.state ?? {});
  await patchCall(call, { engine: 'ivr', state: { ...state, stage: 'message' } });
  const text = `Thanks for calling ${ws.name}. We can’t take your call right now. Please tell me your name and your message, and we’ll get back to you.`;
  await appendTranscript(call, 'ai', text);
  return { text, end_call: false };
}

/** Screening (inbound, before anything is spoken): same choices as /voice/incoming. */
async function screen(ws, number, call) {
  // Cost guard (D-129): Voicebip rejects the call before it's answered, so it costs nothing.
  if (!(await screenCaller(ws, call.from_number, { exceptCallId: call.id })).ok) {
    await dropCall(call);
    return { text: '', end_call: true };
  }
  const s = receptionistSettings(ws);
  const open = isOpen(ws);
  const forwardTo = s.forwardTo;
  const forward = async () => {
    await patchCall(call, { engine: 'forward' });
    return { text: 'Please hold while I connect you.', end_call: false, transfer_to: forwardTo };
  };
  if (!s.enabled) return forwardTo ? forward() : messageMode(ws, call);
  if (open && forwardTo && s.whenOpen !== 'ai') return forward();
  if (!open && s.whenClosed === 'voicemail') return messageMode(ws, call);
  if (!number.own_account && !(await voiceAllowance(ws, { number })).ok)
    return messageMode(ws, call);
  await patchCall(call, { engine: 'ivr' });
  const g = greeting(ws);
  await appendTranscript(call, 'ai', g);
  return { text: forSpeech(g), end_call: false };
}

/** Admin "Check webhook" (D-129): a request signed with the platform secret proves the URL and secret work. */
voiceRouter.post('/byom-check', byomJson, async (req, res) => {
  const secret = await getSecret('voice.voicebip.signingSecret');
  const ok = verifyVoicebipSignature({
    secrets: [secret],
    headers: req.headers,
    rawBody: req.rawBody ?? '',
  });
  res.status(ok ? 200 : 401).json({ ok });
});

/**
 * Voicebip waits at most 5 s for each reply and counts a late one as a failure (D-154). A turn that isn't
 * ready in TURN_BUDGET_MS gets a short holding line; the finished answer is kept here and spoken on the
 * caller's next turn ("okay", silence or a repeat), so nothing is lost and nothing is asked twice.
 */
let TURN_BUDGET_MS = 4200;
const pendingTurns = new Map(); // call id → { turn: Promise, extra: string|null }
/** Tests: a shorter budget. */
export const setTurnBudget = (ms) => {
  TURN_BUDGET_MS = ms;
};
const HOLD = Symbol('hold');
// The holding line ends with a question so the caller answers ("yes"), which brings the next
// turn, and with it the finished answer. Voicebip only calls us when the caller speaks.
const HOLD_LINE = 'One moment please, let me check that for you. Are you still there?';

function startTurn(ws, call, said) {
  const entry = { turn: ivrTurn(ws, call, said), extra: null };
  pendingTurns.set(call.id, entry);
  // A held answer nobody came back for (the caller hung up) is dropped after two minutes.
  const forget = () =>
    setTimeout(() => {
      if (pendingTurns.get(call.id) === entry) pendingTurns.delete(call.id);
    }, 120_000).unref?.();
  entry.turn.then(forget, forget);
  return entry;
}

async function timedTurn(ws, call, said) {
  const deadline = Date.now() + TURN_BUDGET_MS;
  const within = (p) =>
    Promise.race([
      p.catch((err) => ({ error: err })),
      new Promise((r) => setTimeout(() => r(HOLD), Math.max(0, deadline - Date.now())).unref?.()),
    ]);
  let entry = pendingTurns.get(call.id);
  if (!entry) entry = startTurn(ws, call, said);
  else if (said && !isFiller(said)) {
    // A new question while we were still working on the last one: answer it too, never drop it
    // (before D-164 the caller heard the old answer and the new question was lost).
    entry.extra = [entry.extra, said].filter(Boolean).join(' ');
  } else if (said) await appendTranscript(call, 'caller', said);

  const done = await within(entry.turn);
  if (done === HOLD) {
    await appendTranscript(call, 'ai', 'One moment please.');
    return { say: HOLD_LINE, action: 'gather' };
  }
  pendingTurns.delete(call.id);
  if (done?.error) throw done.error;
  if (entry.extra && done.action !== 'gather') {
    // Being transferred or ending: keep what they said on record.
    await appendTranscript(call, 'caller', entry.extra);
    return done;
  }
  if (!entry.extra) return done;

  const next = startTurn(ws, call, entry.extra);
  const more = await within(next.turn);
  if (more === HOLD) {
    const line = 'And about your other question, give me a moment. Are you still there?';
    await appendTranscript(call, 'ai', line);
    return { ...done, say: `${done.say} ${line}` };
  }
  pendingTurns.delete(call.id);
  if (more?.error) throw more.error;
  // "Okay, go on." was only waiting for the rest of the sentence: the real answer replaces it.
  return done.backchannel ? more : { ...more, say: `${done.say} ${more.say}` };
}

/** The caller's latest words: `transcription`, else the last caller line in `messages`. */
function callerText(b) {
  if (typeof b.transcription === 'string' && b.transcription.trim()) return b.transcription.trim();
  const last = [...(Array.isArray(b.messages) ? b.messages : [])]
    .reverse()
    .find((m) => m?.role === 'caller' && m.text);
  return last ? String(last.text).trim() : null;
}

voiceRouter.post('/byom/:number', byomJson, async (req, res) => {
  const t0 = Date.now();
  const b0 = req.body ?? {};
  res.on('finish', () =>
    noteWebhook({
      number: req.params.number,
      event: b0.event_type ?? b0.event ?? 'turn',
      status: res.statusCode,
      ms: Date.now() - t0,
    }),
  );
  try {
    const number = await db('phone_numbers')
      .where({ public_id: req.params.number, provider: 'voicebip', status: 'active' })
      .first();
    if (!number) return res.sendStatus(404);
    const driver = await numberDriver(number);
    if (!driver?.verifyWebhook({ headers: req.headers, rawBody: req.rawBody ?? '' }))
      return res.sendStatus(401);
    const ws = await db('workspaces').where({ id: number.workspace_id }).first();
    const b = req.body ?? {};

    // Lifecycle events: { event_type, payload: { call_id, status, duration_seconds, … } }.
    if (b.event_type) {
      const p = b.payload ?? {};
      const call = p.call_id
        ? await db('calls')
            .where({ provider_sid: String(p.call_id), workspace_id: ws.id })
            .first()
        : null;
      if (call && b.event_type === 'call.completed') {
        await finishCall(call, {
          durationS: p.duration_seconds != null ? Number(p.duration_seconds) : null,
          providerStatus: VOICEBIP_STATUS[p.status] ?? 'completed',
        });
        // Between calls, never during one: pin the line's voice if it isn't set yet (D-161).
        void ensureLineVoice(ws, number);
      } else if (call && b.event_type === 'call.initiated' && call.direction === 'outbound')
        await patchCall(call, { answered_at: call.answered_at ?? new Date() });
      return res.sendStatus(204);
    }

    const sid = String(b.call_id ?? '').slice(0, 64) || null;
    let call = sid
      ? await db('calls').where({ provider_sid: sid, workspace_id: ws.id }).first()
      : null;
    // Outbound calls we placed carry ?call=<our id> until the provider id is known.
    if (!call && req.query.call) {
      call = await db('calls')
        .where({ public_id: String(req.query.call), workspace_id: ws.id })
        .first();
      if (call && sid && !call.provider_sid) call = await patchCall(call, { provider_sid: sid });
    }
    if (!call)
      call = await startCall(ws, {
        number,
        from: b.from_number ?? null,
        to: b.to_number ?? number.e164,
        sid,
        engine: 'ivr',
      });
    if (call.ended_at) return res.json({ text: 'Goodbye.', end_call: true });

    // Call-backs from the dashboard (D-155): our opening line when the customer picks up.
    const open = call.direction === 'outbound' ? await callbackOpening(ws, call) : null;
    if (open)
      return res.json({
        text: open.say,
        end_call: false,
        ...(open.transferTo ? { transfer_to: open.transferTo } : {}),
      });
    if (b.event === 'call.screening') return res.json(await screen(ws, number, call));

    if (call.direction === 'outbound' && !call.answered_at)
      call = await patchCall(call, { answered_at: new Date() });
    const said = callerText(b);
    const turn = await timedTurn(ws, call, said);
    // Plain words only: symbols, emoji and markdown can make the speech engine switch voice (D-161).
    const text = forSpeech(turn.say);
    if (turn.action === 'transfer')
      return res.json({ text, end_call: false, transfer_to: turn.transferTo });
    if (turn.action === 'hangup') return res.json({ text, end_call: true });
    return res.json({ text, end_call: false });
  } catch (err) {
    logger.error({ err, path: req.path }, 'voicebip webhook failed');
    if (!res.headersSent)
      res.json({
        text: 'Sorry, something went wrong. Please call back in a moment.',
        end_call: true,
      });
  }
});
