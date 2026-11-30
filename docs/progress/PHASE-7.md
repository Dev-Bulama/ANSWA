# Phase 7: AI Receptionist + lead capture

**Status:** complete, awaiting approval.

## What was built

**Phone numbers** (`src/modules/receptionist/numbers.js`, `src/adapters/voice/`; D-063)

- Search by country, type (local, toll-free, mobile) and area code, then buy in one click. Numbers are
  bought on the platform's Twilio account and sold at cost + the admin's markup.
- Each number is wired to a **Phone** channel and an **SMS** channel, so text-backs come from the number
  the customer called.
- **Keep your number:** carrier forwarding codes (no answer, busy, unreachable, turn off) with the number
  filled in.
- Release a number. Demo Mode hands out fictional 555 numbers.

**Answering calls** (`voice.routes.js`, `ivr.js`, `tools.js`, `realtime.js`)

- Twilio webhooks under `/voice/*`, every request signature-checked.
- **Routing:**
  - business hours come from Bookings;
  - when open: AI answers, or ring your phone first and then the AI, or ring and then voicemail;
  - when closed: AI or voicemail;
  - receptionist off: forward or voicemail.
- **Two engines, same tools** (D-065, D-066):
  - **Natural real-time voice** through the voice gateway (Twilio Media Streams ↔ realtime model,
    μ-law in and out, barge-in);
  - **speech menu (IVR)** that always works, including in Demo Mode.
  - If the realtime model fails mid-call, the call continues on the IVR.
- **What it can do on a call:**
  - answer from the knowledge base;
  - check availability and **book** (3 spread-out times → name → booked, with an SMS confirmation or a
    deposit link);
  - **transfer** on keywords ("emergency", "a real person") and for VIP callers;
  - take a message;
  - capture details (name, email, address, reason);
  - say goodbye and hang up.
- **Disclosures:** "virtual assistant" in the greeting (on by default); the recording notice plays before
  recording starts.
- **Voicemail** with transcription (OpenAI key needed).

**After every call** (`calls.js`)

- Outcome: answered, booked, transferred, voicemail, missed, hung up.
- Transcript, recording (downloaded to our storage), duration, cost.
- **AI summary**: summary, sentiment, lead score 0–100, next step, urgency. Demo Mode uses transparent
  heuristics.
- **Instant owner alert**: in-app/email/push (new notification type "call summary") and optionally an
  SMS to the owner's mobile.
- One line in the contact's history (inbox), linked to the booking and conversation.
- **Missed-call text-back** within seconds from the same number. Replies are answered by the AI over SMS.

**Speed-to-lead** (`leads.js`, `form.public.js`; D-064)

- Lead sources:
  - **hosted form** `/f/:token` (link or iframe embed) with required consent;
  - **webhook** for Zapier/Make/any CRM, with loose field matching;
  - **Facebook Lead Ads** (leadgen webhook → Graph API fetch with the Page token);
  - **Google Ads lead forms** (webhook URL + key).
- Each lead creates or updates a contact, records consent (wording, IP, per channel), notifies the team,
  and gets a reply **within seconds**: SMS, an approved WhatsApp template, and/or an AI call.
- Test leads are never contacted. Failed leads can be retried.

**Compliance** (`compliance.js`, `docs/COMPLIANCE.md`)

- One check before every automatic text or call: do-not-contact list, STOP opt-outs, marketing consent,
  and quiet hours in the **recipient's** time zone (US/Canada by area code).
- Messages in quiet hours are scheduled for the end of the window.
- **GDPR erase now also deletes the contact's calls, recordings and lead submissions.**

**Dashboard** (`client/src/pages/app/receptionist/*`)

- **Calls:** 30-day stats (handled by AI, booked, texted back/replied, revenue saved), search and outcome
  filter.
- **Call detail:** summary, next step, recording player, transcript bubbles, captured details, and links
  to the booking, contact and conversation.
- **Test call:** rehearse in the browser (type or speak; replies can be read aloud), with the post-call
  summary.
- **Numbers:** buy, forwarding codes, release.
- **Leads:** sources with links/embeds/webhooks, recent leads with response time, do-not-contact list.
- **Insights:** calls by weekday × hour heatmap, outcomes, after-hours handled, recovered calls, revenue
  saved, lead response times.
- **Settings:** greeting, voice, language, style, disclosures, routing, transfers and VIPs, voicemail,
  text-back, alerts, average job value, speed-to-lead and quiet hours, form consent wording.
- **Admin → Voice:** Twilio account and auth token, number costs and markup, realtime model and
  transcription model, cost per minute, gateway mode and URL.

## Data model (`20261209000001_receptionist.js`, rolls back cleanly)

phone_numbers, calls, lead_sources, lead_submissions, dnc_entries.

## Seeds

- Summit Air: a demo Dallas number (forwarded from their main line), **40 calls** over three weeks:
  bookings, price questions, urgent no-heat transfers, voicemails, missed calls with text-backs (3
  replied), with transcripts, summaries, scores and next steps.
- 3 lead sources (website form, Facebook, Google), 12 leads (contacted in 7–31 s, one scheduled for quiet
  hours, one blocked by DNC, one failed), consent records, a do-not-contact list.
- Data consistency fixes: Summit's contacts now have Dallas area codes, the store address is in Dallas,
  and Comfort Club and diagnostic prices match the knowledge base.

## Tested

- `npm run ci` passes: lint, format, **500 Vitest tests** (456 before), build, `npm audit` 0
  vulnerabilities.
- `tests/api/receptionist.test.js` (18):
  - settings validation;
  - buying a demo number with its channels;
  - booking by simulator with the SMS confirmation;
  - keyword transfer;
  - Twilio signature rejection;
  - IVR TwiML and transfer `<Dial>`;
  - forward → no answer → voicemail → missed → text-back → analysis → alert;
  - gateway session token;
  - hosted form with consent and an SMS reply under 60 s;
  - quiet-hours scheduling;
  - DNC blocking;
  - Google key check and dedupe;
  - Facebook leadgen fetch;
  - generic webhook;
  - GDPR erase;
  - analytics;
  - helpers (time zones by area code, slot picking from speech, transfer rules, speakable text,
    heuristics).
- `tests/api/voice-gateway.test.js` (2), against fake Twilio and fake realtime WebSocket servers:
  - session.update with `audio/pcmu` and server VAD;
  - audio both ways;
  - barge-in `clear`;
  - transcripts;
  - tool calls (availability → booking → transfer via call update);
  - usage metering;
  - bad tokens rejected.
- Tenant isolation: all new routes in the manifest, plus cross-tenant ID checks for calls, numbers, lead
  sources, leads and DNC entries (226 tests).
- **E2E: 25/25** (4 new):
  - review calls and a transcript;
  - a test call that books;
  - a hosted-form lead that is contacted;
  - buy and release a number.
- **Screenshots:** 28 in `docs/screenshots/phase-7/` (desktop, mobile, dark), 0 console errors. Fixed
  during review:
  - truncated phone numbers on the call list;
  - the cut-off "When" column on mobile;
  - an uneven heatmap;
  - call times shown in the browser's zone instead of the business's;
  - a wrapping source column on Leads;
  - the demo answer engine replying with a bare title ("Comfort Club").

## Decisions

D-063 numbers and markup, D-064 compliance in `canContact`, D-065 the gateway as a stateless bridge,
D-066 the IVR as the always-available engine.

## Addendum: cheaper providers, one-click phone lines (D-067)

Done before Phase 7 approval, as requested.

- **Telnyx** (default, global numbers) and **Signals by PressOne** (Nigerian numbers) added as voice
  providers next to Twilio, built from their official docs.
  - Admin → Voice: one card per provider with **Test connection**, a **default provider** and **country
    rules** (Nigeria → Signals preset).
  - Each number keeps its provider. Webhooks are verified per provider: Telnyx Ed25519, Signals and
    Twilio HMAC.
- **Businesses don't buy numbers any more:**
  - **Get my AI phone line** picks a free number in their country in one click, included in the plan
    (plan limit `phone_numbers`), with an optional "pick it myself" list and no prices anywhere;
  - the success screen shows the forwarding code for their existing number.
- The voice gateway also speaks Telnyx's stream format.
- Fixed while testing a full call:
  - a booking made in the call is no longer replaced by a later transfer as the outcome;
  - an unclear answer gets "could you say it another way?" once before the assistant hands over.
- Tests:
  - `tests/api/voice-providers.test.js` (10) drives both providers end to end against fake provider
    APIs: one-click line, signed webhooks (including forged, stale and wrong-account requests), speech
    turns, transfer, booking by voice, text-back, recording download, Signals routing retry, release;
  - a gateway test for the Telnyx stream format;
  - a scripted live call against the running server: ring, price question, booking, unclear reply,
    goodbye, hang-up, summary, alert and SMS confirmation all checked.
- `npm run ci` passes: **512 tests**, **E2E 25/25**, 29 screenshots, 0 console errors.
- Setup steps in plain words: `docs/guides/AI_RECEPTIONIST.md`.

## Not done / needs you

- **Porting numbers in** is marked coming soon. Forwarding covers "keep my number" today.
- **Real calls need provider accounts:** a Telnyx account (and Signals for Nigerian numbers) with keys in
  Admin → Voice. Everything was tested against fake provider APIs built from their published docs; the
  first real call should be made once the keys are in.
- Signals calls aren't recorded (their API can't start a recording on a live call); voicemails are.
- Real calls need: Twilio credentials in Admin → Voice, and for natural voice an OpenAI key plus
  `VOICE_GATEWAY_MODE=embedded` (or the standalone gateway on shared hosting). Setup steps:
  `docs/guides/AI_RECEPTIONIST.md`.
- The realtime model name (`gpt-realtime`) and the transcription model are settings: confirm them
  against OpenAI's current docs when going live.
- Facebook Lead Ads need `leads_retrieval` approved on the Meta app.
