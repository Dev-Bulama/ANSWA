/**
 * Twilio Voice webhooks (public, signed with the platform auth token):
 *   /voice/incoming/:number      a call to one of our numbers → TwiML
 *   /voice/ivr/:call             speech turn (<Gather> action)
 *   /voice/dial/:call            result of forwarding to the business
 *   /voice/voicemail/:call       <Record> finished
 *   /voice/recording/:call       call recording ready
 *   /voice/number-status/:number call status callbacks (ended, missed…)
 *   /voice/outbound/:call        TwiML for calls we place (speed-to-lead)
 *   /voice/session/:call         realtime session config for the voice-gateway (token auth)
 */
import express from 'express';
import { db } from '../../db/knex.js';
import { env } from '../../config/env.js';
import { logger } from '../../lib/logger.js';
import { enqueue } from '../../jobs/queue.js';
import { verifyTwilioSignature } from '../../adapters/channels/twilio.js';
import { voiceDriver } from '../../adapters/voice/index.js';
import { receptionistSettings, isOpen, fill } from './settings.js';
import { startCall, finishCall, patchCall } from './calls.js';
import { greeting, ivrTurn } from './ivr.js';
import { realtimeAvailable, gatewayUrl, streamToken, verifyStreamToken } from './gateway.js';
import { getSetting } from '../platform/settings.service.js';
import { sessionConfig } from './realtime.js';
import * as T from './twiml.js';

export const voiceRouter = express.Router();
const form = express.urlencoded({ extended: false, limit: '256kb' });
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

/** Twilio-signed requests only (demo numbers accept unsigned requests unless Demo Mode is off). */
async function verified(req, number) {
  if (number.provider !== 'twilio') return env.DEMO_MODE !== 'off';
  const driver = await voiceDriver();
  if (!driver?.authToken) return false;
  return verifyTwilioSignature(
    driver.authToken,
    `${base()}${req.originalUrl}`,
    req.body ?? {},
    req.get('x-twilio-signature'),
  );
}

async function loadCall(req, res) {
  const call = await db('calls').where({ public_id: req.params.call }).first();
  if (!call) return void res.sendStatus(404);
  const number = call.phone_number_id
    ? await db('phone_numbers').where({ id: call.phone_number_id }).first()
    : null;
  if (!number || !(await verified(req, number))) return void res.sendStatus(401);
  const ws = await db('workspaces').where({ id: call.workspace_id }).first();
  return { call, number, ws };
}

let voices = null;
/** IVR voice for the receptionist's language (Admin → Voice → IVR voices). */
function voiceOf(ws) {
  const language = receptionistSettings(ws).language;
  const map = voices ?? {};
  return { voice: map[language] ?? map[language.split('-')[0]] ?? map.en, language };
}
voiceRouter.use(async (req, res, next) => {
  voices = (await getSetting('voice')).ivr.voices;
  next();
});

/** Hand the call to the AI: the realtime engine when available, else the speech IVR. */
async function aiTwiml(ws, call, { recording }) {
  const s = receptionistSettings(ws);
  if (await realtimeAvailable(ws, s)) {
    await patchCall(call, { engine: 'realtime' });
    const parts = [];
    if (recording && s.recording.disclosure) parts.push(T.say(s.recording.disclosure, voiceOf(ws)));
    parts.push(
      T.stream(await gatewayUrl(), { callId: call.public_id, token: streamToken(call.public_id) }),
    );
    return parts;
  }
  await patchCall(call, { engine: 'ivr' });
  const g = greeting(ws, { recording });
  const { appendTranscript } = await import('./calls.js');
  await appendTranscript(call, 'ai', g);
  return [
    T.gather(T.say(g, voiceOf(ws)), {
      action: `${base()}/voice/ivr/${call.public_id}`,
      language: s.language,
      speechModel: 'phone_call',
      enhanced: 'true',
    }),
    T.redirect(`${base()}/voice/ivr/${call.public_id}`),
  ];
}

function voicemailTwiml(ws, call) {
  const s = receptionistSettings(ws);
  return [
    T.say(fill(s.voicemailGreeting, { business: ws.name }), voiceOf(ws)),
    T.record({
      action: `${base()}/voice/voicemail/${call.public_id}`,
      maxLength: 120,
      timeout: 5,
      trim: 'trim-silence',
    }),
    T.say('We didn’t get a message. Goodbye.', voiceOf(ws)),
    T.hangup(),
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
    const s = receptionistSettings(ws);
    const open = isOpen(ws);
    const recording = s.recording.enabled && number.provider === 'twilio';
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
          T.dial(forwardTo, {
            action: `${base()}/voice/dial/${call.public_id}`,
            timeout: s.ringSeconds,
            callerId: number.e164,
          }),
        );
      }
      await patchCall(call, { engine: 'voicemail' });
      return xml(res, ...voicemailTwiml(ws, call));
    }
    if (open && forwardTo && s.whenOpen !== 'ai') {
      await patchCall(call, { engine: 'forward' });
      const then = s.whenOpen === 'forward_then_ai' ? 'ai' : 'voicemail';
      return xml(
        res,
        T.dial(forwardTo, {
          action: `${base()}/voice/dial/${call.public_id}?then=${then}`,
          timeout: s.ringSeconds,
          callerId: number.e164,
        }),
      );
    }
    if (!open && s.whenClosed === 'voicemail') {
      await patchCall(call, { engine: 'voicemail' });
      return xml(res, ...voicemailTwiml(ws, call));
    }
    return xml(res, ...(await aiTwiml(ws, call, { recording })));
  }),
);

voiceRouter.post(
  '/ivr/:call',
  form,
  handle(async (req, res) => {
    const ctx = await loadCall(req, res);
    if (!ctx) return;
    const { ws, call } = ctx;
    const s = receptionistSettings(ws);
    const said = String(req.body?.SpeechResult ?? '').trim() || null;
    const turn = await ivrTurn(ws, call, said);
    const v = voiceOf(ws);
    if (turn.action === 'transfer')
      return xml(
        res,
        T.say(turn.say, v),
        T.dial(turn.transferTo, {
          action: `${base()}/voice/dial/${call.public_id}?then=voicemail&transfer=1`,
          timeout: s.ringSeconds,
          callerId: ctx.number.e164,
        }),
      );
    if (turn.action === 'hangup') return xml(res, T.say(turn.say, v), T.hangup());
    return xml(
      res,
      T.gather(T.say(turn.say, v), {
        action: `${base()}/voice/ivr/${call.public_id}`,
        language: s.language,
        speechModel: 'phone_call',
        enhanced: 'true',
      }),
      T.redirect(`${base()}/voice/ivr/${call.public_id}`),
    );
  }),
);

voiceRouter.post(
  '/dial/:call',
  form,
  handle(async (req, res) => {
    const ctx = await loadCall(req, res);
    if (!ctx) return;
    const { ws, call } = ctx;
    const status = req.body?.DialCallStatus;
    if (status === 'completed' || status === 'answered') {
      await patchCall(call, {
        outcome: req.query.transfer ? 'transferred' : 'answered',
        transferred_to: req.query.transfer
          ? call.transferred_to
          : receptionistSettings(ws).forwardTo,
      });
      return xml(res, T.hangup());
    }
    // Nobody picked up.
    if (req.query.transfer) await patchCall(call, { outcome: null });
    if (req.query.then === 'ai')
      return xml(res, ...(await aiTwiml(ws, call, { recording: false })));
    return xml(res, ...voicemailTwiml(ws, call));
  }),
);

voiceRouter.post(
  '/voicemail/:call',
  form,
  handle(async (req, res) => {
    const ctx = await loadCall(req, res);
    if (!ctx) return;
    const { call, ws } = ctx;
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
    return xml(res, T.say('Thanks, we got your message. Goodbye!', voiceOf(ws)), T.hangup());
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
    const { ws, call } = ctx;
    const b = req.body ?? {};
    if (b.AnsweredBy && /machine|fax/.test(b.AnsweredBy)) {
      await patchCall(call, { outcome: 'voicemail' });
      return xml(
        res,
        T.say(
          `Hi, this is ${ws.name} returning your enquiry. We’ve sent you a text: reply any time, or call us back on this number. Thanks!`,
          voiceOf(ws),
        ),
        T.hangup(),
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
    return xml(res, ...(await aiTwiml(ws, call, { recording: false })));
  }),
);

/** Realtime session config for the voice-gateway (HMAC token from the TwiML <Stream> parameters). */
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
