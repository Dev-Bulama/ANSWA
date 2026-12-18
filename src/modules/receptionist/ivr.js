/**
 * The speech-turn receptionist (Twilio <Gather> IVR, and the dashboard
 * simulator). Transport-agnostic: takes what the caller said, returns what to
 * say and what to do next. The realtime voice engine (voice-gateway) uses the
 * same tools via ./tools.js.
 */
import { db } from '../../db/knex.js';
import { respond } from '../ai/chat.service.js';
import { appendTranscript, markTransferred, patchCall } from './calls.js';
import { receptionistSettings, fill } from './settings.js';
import { speakable } from './twiml.js';
import { callTimeUp } from './guards.js';
import {
  isGoodbye,
  looksIncomplete,
  nameFrom,
  REASK,
  searchTextFor,
  wantsBooking,
} from './understanding.js';
import {
  bookSlot,
  findSlots,
  matchService,
  pickSlot,
  shouldTransfer,
  takeMessage,
} from './tools.js';

const json = (v) => (typeof v === 'string' ? JSON.parse(v) : (v ?? {}));
const NEVERMIND = /\b(none|neither|never ?mind|other time|different time|not those|cancel)\b/i;

export async function receptionistBot(ws) {
  const s = receptionistSettings(ws);
  return (
    (s.botId &&
      (await db('bots')
        .where({ workspace_id: ws.id, public_id: s.botId })
        .whereNull('deleted_at')
        .first())) ||
    (await db('bots').where({ workspace_id: ws.id }).whereNull('deleted_at').orderBy('id').first())
  );
}

/** Opening line (+ AI and recording disclosures). */
export function greeting(ws, { recording = false } = {}) {
  const s = receptionistSettings(ws);
  const parts = [fill(s.greeting, { business: ws.name })];
  if (s.aiDisclosure && !/virtual|assistant|\bai\b/i.test(parts[0]))
    parts.unshift(`You’ve reached ${ws.name}’s virtual assistant.`);
  if (recording && s.recording.disclosure) parts.push(s.recording.disclosure);
  return parts.join(' ');
}

function history(transcript) {
  return transcript
    .filter((x) => x.role === 'caller' || x.role === 'ai')
    .slice(-12)
    .map((x) => ({ role: x.role === 'ai' ? 'assistant' : 'user', content: x.text }));
}

/**
 * One caller turn. Returns { say, action: 'gather'|'transfer'|'hangup', transferTo? }.
 * `text` is null when the caller said nothing.
 */
export async function ivrTurn(ws, call, text) {
  call = await db('calls').where({ id: call.id }).first();
  const s = receptionistSettings(ws);
  const state = json(call.state);
  const captured = json(call.captured);
  const out = async (say, action = 'gather', extra = {}) => {
    await appendTranscript(call, 'ai', say);
    await patchCall(call, { state, captured });
    return { say, action, ...extra };
  };

  // Cost guard (D-129): wrap up calls that run past the maximum length.
  if (state.stage !== 'done' && (await callTimeUp(call))) {
    state.stage = 'done';
    if (text) await appendTranscript(call, 'caller', text);
    return out(
      `We’ve reached the time limit for this call. I’ve noted everything, and someone from ${ws.name} will follow up with you. Goodbye!`,
      'hangup',
    );
  }
  if (!text) {
    state.silence = (state.silence ?? 0) + 1;
    if (state.silence >= 2)
      return out(
        'I didn’t catch anything, so I’ll let you go. We’ll text you in case you need us. Goodbye!',
        'hangup',
      );
    return out('Sorry, I didn’t catch that. How can I help?');
  }
  state.silence = 0;
  // The caller paused mid-sentence ("I want to book for…"): the speech engine sent half of it.
  // Wait for the rest (twice at most) instead of answering half a question (D-164).
  if (!state.stage && looksIncomplete(text) && (state.partials ?? 0) < 2) {
    state.partial = [state.partial, text].filter(Boolean).join(' ');
    state.partials = (state.partials ?? 0) + 1;
    await appendTranscript(call, 'caller', text);
    return out('Okay, go on.', 'gather', { backchannel: true });
  }
  // The transcript keeps each piece as heard; the AI gets the whole sentence.
  await appendTranscript(call, 'caller', text);
  if (state.partial) {
    text = `${state.partial} ${text}`;
    state.partial = null;
  }
  state.partials = 0;
  state.turns = (state.turns ?? 0) + 1;
  const name = nameFrom(text);
  if (name && !captured.name) captured.name = name;
  if (!captured.reason && state.turns === 1 && text.length > 8)
    captured.reason = text.slice(0, 200);

  // 1. Transfers (keywords, VIP callers) come first.
  const transferTo = shouldTransfer(s, call, text);
  if (transferTo) {
    state.stage = 'done';
    await markTransferred(call, transferTo);
    return out('Of course. Let me connect you with someone now, please hold.', 'transfer', {
      transferTo,
    });
  }

  // 2. Booking flow stages.
  if (state.stage === 'book_service') {
    const svc = await matchService(ws, text);
    if (svc) return offerSlots(ws, call, state, svc, out);
    state.stage = null;
  }
  if (state.stage === 'book_pick') {
    if (NEVERMIND.test(text)) {
      state.stage = null;
      return out(
        'No problem. I’ll text you a link with every available time. Is there anything else I can help with?',
      );
    }
    const slot = pickSlot(state.slots ?? [], text);
    if (!slot)
      return out(`Sorry, which one works best: ${state.slots.map((x) => x.label).join(', or ')}?`);
    state.chosen = slot;
    const contact = call.contact_id
      ? await db('contacts').where({ id: call.contact_id }).first('name')
      : null;
    if (!captured.name && !contact?.name) {
      state.stage = 'book_name';
      return out('Great. Can I get your full name for the booking?');
    }
    state.stage = 'book_confirm';
  }
  if (state.stage === 'book_name') {
    captured.name =
      captured.name ??
      text
        .replace(/^(it'?s|my name is|this is|i am|i'm)\s+/i, '')
        .replace(/[.!?]+$/, '')
        .slice(0, 80);
    state.stage = 'book_confirm';
  }
  if (state.stage === 'book_confirm') {
    state.stage = null;
    await patchCall(call, { captured });
    const res = await bookSlot(ws, await db('calls').where({ id: call.id }).first(), state.chosen, {
      name: captured.name,
    });
    if (!res.ok) {
      state.stage = 'book_pick';
      state.slots = res.slots ?? [];
      return out(
        res.slots?.length
          ? `${res.message} I also have ${res.slots.map((x) => x.label).join(', or ')}. Which works?`
          : res.message,
      );
    }
    return out(`${res.message} Is there anything else I can help with?`);
  }
  if (state.stage === 'message') {
    state.stage = null;
    await takeMessage(ws, call, { message: text, name: captured.name });
    return out('Got it, I’ve passed that on and someone will call you back soon. Anything else?');
  }

  if (isGoodbye(text) && state.turns > 1) {
    state.stage = 'done';
    return out(`Thanks for calling ${ws.name}. Have a great day! Goodbye.`, 'hangup');
  }

  // 3. Booking intent.
  if (wantsBooking(text)) {
    const svc = await matchService(ws, text);
    if (svc) return offerSlots(ws, call, state, svc, out);
    const services = await db('services')
      .where({ workspace_id: ws.id, status: 'active' })
      .orderBy(['sort', 'name'])
      .limit(5);
    if (services.length > 1) {
      state.stage = 'book_service';
      return out(`Happy to book that. Which service: ${services.map((x) => x.name).join(', ')}?`);
    }
  }

  // 4. Everything else: the knowledge-base assistant.
  const bot = await receptionistBot(ws);
  if (!bot)
    return out(
      'Let me take a message so someone can call you back. What would you like me to pass on?',
    );
  const transcript = json(
    (await db('calls').where({ id: call.id }).first('transcript')).transcript,
  );
  let r;
  try {
    r = await respond({
      workspace: ws,
      bot,
      message: text,
      history: history(transcript.slice(0, -1)),
      // A short follow-up ("how much is it?") is looked up together with the previous question.
      searchText: searchTextFor(text, transcript.slice(0, -1)),
      channel: 'voice',
    });
  } catch {
    r = { answer: null, handoff: { reason: 'ai_unavailable' } };
  }
  // respond() gives the handoff reason as a string; our own catch above uses { reason }.
  const why = typeof r.handoff === 'string' ? r.handoff : (r.handoff?.reason ?? null);
  const unsure = !r.answer || r.answerable === false || why === 'ai_unavailable';
  // A frustrated or big-ticket caller still gets the answer the AI found (D-154): asking them to
  // repeat themselves only makes it worse. The inbox flags the call for the team.
  if (!unsure && why !== 'asked' && why !== 'abuse') {
    state.reasks = 0;
    return out(speakable(r.answer));
  }
  // Only a few words and no answer: probably misheard. Ask again (twice in a row at most, worded
  // differently) before falling back to a message or a person.
  const words = text.split(/\s+/).filter(Boolean).length;
  if (unsure && why !== 'asked' && words < 4 && (state.reasks ?? 0) < REASK.length) {
    state.reasks = (state.reasks ?? 0) + 1;
    return out(REASK[state.reasks - 1]);
  }
  if (s.transfer.enabled && s.transfer.number) {
    await markTransferred(call, s.transfer.number);
    return out('Let me get someone who can help with that. Please hold.', 'transfer', {
      transferTo: s.transfer.number,
    });
  }
  state.stage = 'message';
  return out(
    why === 'asked'
      ? 'Of course. Let me take a message and someone from the team will call you back. What would you like me to pass on?'
      : 'I’m not sure about that one, so let me take a message for the team. What would you like me to pass on?',
  );
}

async function offerSlots(ws, call, state, service, out) {
  const slots = await findSlots(ws, service);
  if (!slots.length) {
    state.stage = null;
    return out(
      `I’m sorry, ${service.name} is fully booked for the next two weeks. I can take a message, or text you a link to join the waitlist. Which would you prefer?`,
    );
  }
  state.stage = 'book_pick';
  state.slots = slots;
  return out(
    `For ${service.name}, I have ${slots.map((x) => x.label).join(', or ')}. Which works best for you?`,
  );
}
