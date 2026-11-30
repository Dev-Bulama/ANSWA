# Phase 5: WhatsApp + SMS + Telegram

**Status:** complete, awaiting approval.

## What was built

**Channel adapters** (`src/adapters/channels/`). Each provider parses webhooks into one normalised event
shape and has a send driver. A demo driver stands in for all of them in Demo Mode.

| Channel               | Providers                                                                          | Inbound auth                                                   |
| --------------------- | ---------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| WhatsApp              | Meta Cloud API (Embedded Signup), customer's own Meta app, 360dialog, Twilio, demo | `X-Hub-Signature-256` HMAC; secret URL (360); Twilio signature |
| SMS                   | Termii, Africa's Talking, Twilio, demo                                             | Secret URL segment (Termii, AT); `X-Twilio-Signature`          |
| Telegram              | Bot API (BotFather token), demo                                                    | `X-Telegram-Bot-Api-Secret-Token`                              |
| Messenger / Instagram | Graph API with a Page token (off by default, needs Meta App Review)                | Platform app signature                                         |

**Inbound pipeline** (`src/modules/messaging/webhooks.js`, `inbound.js`)

- `/webhooks/*` sits outside session/CSRF and keeps raw bodies for signature checks. Every request is
  authenticated before anything is stored.
- Each event is stored once in `inbound_events`: a unique (provider, provider id) makes retries and
  duplicate deliveries harmless. The handler answers fast and the `messaging.inbound` job does the work.
- The job:
  - finds or creates the contact (by channel address, then by E.164 phone, honouring merges);
  - continues the open conversation or starts a new one;
  - opens the **WhatsApp 24-hour window**;
  - downloads media into storage;
  - **transcribes voice notes** (Whisper, or the mock in Demo Mode);
  - marks WhatsApp messages read and answers Telegram button taps;
  - replies through the same `respond()` AI pipeline as web chat, including handoffs, business hours and
    quick-reply buttons (sent as WhatsApp interactive buttons or Telegram inline keyboards).
- **STOP / START / HELP** on SMS and WhatsApp (keywords and replies are admin-editable):
  - opts the address out or back in and records a consent entry;
  - always sends the confirmation, even to an opted-out number;
  - opted-out customers get no AI replies and the inbox blocks free-form replies.
- **Delivery receipts:** status webhooks (and demo simulations) move messages queued → sent → delivered →
  read, or failed with the provider's reason. Statuses only move forward.

**Outbound** (`src/modules/messaging/outbound.js`)

- Every customer-facing message (AI, system, agent, template) on a messaging channel is queued once and
  sent by the `messaging.send` job with retries.
- Permanent provider errors mark the message failed and record the channel's last error.
- Text is converted for chat apps: citations stripped, `**bold**` → `*bold*`, links written out.
- Attachments go as signed absolute URLs.
- `assertCanSend()` gives clear 409s before anything is queued: disconnected channel, no address, opted
  out, or **WhatsApp window closed** (with a `template` call to action).

**Channel management** (`channels.service.js`, `routes.js`, all on the tenant router)

- **Connect:**
  - credentials are validated with zod and **checked live with the provider** before saving, then
    encrypted;
  - we register our webhook ourselves where the provider allows it (Telegram `setWebhook` with a secret
    token, 360dialog);
  - otherwise the dashboard shows the exact URL (plus a verify token for a customer's own Meta app).
- **WhatsApp Embedded Signup:**
  - the dashboard loads Meta's SDK, and `FB.login` returns a code plus the WABA and phone-number IDs;
  - the server exchanges the code, subscribes our app to the WABA and registers the number. Registration
    is skipped in Coexistence mode.
  - The SPA's CSP allows `connect.facebook.net` and the Facebook frames; the API's CSP stays strict.
- **Channel detail:**
  - rename, choose the assistant (or "people only"), test the connection, disconnect (unhooks Telegram,
    wipes keys, stops webhooks);
  - stats: chats in 30 days, failed sends in 7 days.
- **Templates:**
  - create, edit drafts, submit and sync statuses;
  - validation: name format, `{{1}}…{{n}}` in order, an example per variable, no leading or trailing
    variable;
  - a live WhatsApp-style preview;
  - rejection reasons are shown;
  - a recurring job polls pending templates every 15 minutes;
  - demo channels are "reviewed" by a job, which rejects promotional copy filed as Utility so the
    rejected state can be seen.
- **Inbox:**
  - delivery ticks;
  - a window timer ("free-form replies allowed for 18 h more");
  - when the window closes, replies are disabled and a **template picker** fills variables with a
    preview;
  - opted-out and disconnected banners;
  - voice-note player with a "transcribed" label; template and quick-reply labels.
- **Click-to-WhatsApp:** a `wa.me` link with a pre-filled message, plus a downloadable QR (SVG).
- **Fee estimator:** country × category × volume from an admin-editable rate card (sample rates, D-053).
- **US SMS registration wizard (A2P 10DLC / toll-free):**
  - shows what's missing before submission;
  - locked while under review;
  - toll-free requests go to Twilio's verification API;
  - 10DLC is queued for the platform team (D-054);
  - demo channels are decided by a job.
- **Demo simulator:** send as a customer through the real pipeline (contact matching, AI reply,
  receipts, STOP).

**Admin → Messaging:**

- Meta app ID, configuration ID, API and SDK versions, Coexistence, and secrets (app secret, verify
  token, system user token).
- A **Tech Provider setup checklist**, with the callback URL and an HTTPS warning.
- Provider on/off switches; gateway base URLs (360dialog, Twilio + ISV, Termii, Africa's Talking,
  Telegram).
- The fee rate card; STOP/START/HELP words and replies.

**Data model** (`20261205000001_messaging.js`, rolls back cleanly)

- New tables: `inbound_events`, `wa_templates`, `sms_registrations`.
- New columns:
  - channels: address, webhook secret, last error;
  - conversations: `window_expires_at`;
  - contact_channels: `opted_out_at`, display name.
- New indexes on message and channel provider IDs.

**Seeds** (`src/db/seeds/messaging.js`)

- The six showcase businesses' WhatsApp and SMS channels become live demo numbers.
- Their conversations get provider IDs and receipts (with a few failures) and WhatsApp windows.
- Contacts get channel addresses, with one STOP opt-out per SMS channel (plus its confirmation and
  consent record).
- 5 Nigerian or 3 US templates per WhatsApp channel, across approved, in-review and rejected states.
- A Telegram demo bot for each Nigerian business.
- A half-finished 10DLC draft for the US businesses.

## Tested

- `npm run ci` passes:
  - lint and format;
  - **376 Vitest tests** (333 before);
  - build;
  - `npm audit`: 0 vulnerabilities.
- `tests/unit/channels.test.js` (11):
  - Meta signature verification, including wrong secret, tampered body and missing header;
  - WhatsApp parsing (text, media, buttons, location, unsupported, statuses) and Messenger echoes;
  - Cloud API payloads (3-button / 20-character limits, templates, documents);
  - Twilio HMAC-SHA1 signing and parsing;
  - Telegram private chats, groups, `/start` and callbacks;
  - Termii and Africa's Talking messages and delivery reports;
  - plain-text conversion; template validation, components and rendering;
  - registration completeness.
- `tests/api/messaging.test.js` (10):
  - demo WhatsApp end to end: contact, window, AI reply, receipts to "read", the same conversation on
    the next message, channel detail;
  - STOP / START / HELP, with replies blocked while opted out and notes still allowed;
  - window enforcement; template create, validate, duplicate and lock; demo approve and reject;
    picker; variables; Cloud API template payload;
  - Twilio connect with credentials encrypted, a forged signature refused (401), a duplicate webhook
    ignored, AI reply delivered, status callback → delivered;
  - bad credentials rejected before saving;
  - Telegram: `setWebhook` with a secret, wrong header refused (401), reply sent, disconnect unhooks and
    later webhooks get 404;
  - a customer's own Meta app: verify challenge, signed events, media download into storage;
  - platform Meta webhook routing by phone-number ID and signature;
  - fee estimator, click-to-chat, the full 10DLC wizard; role checks.
- **Tenant isolation:**
  - **140 tenant routes** (22 new) are probed with B's real channel, template and registration, with
    snapshots of channels, templates, registrations and inbound events;
  - a cross-reference test checks that A can't attach B's assistant, SMS channel or template to A's
    own records.
- **Playwright E2E: 17 flows pass** (4 new):
  - connect a demo WhatsApp number in the UI → simulate a customer → the AI reply shows delivery ticks
    in the inbox;
  - a closed window disables replies → send `order_ready` with variables;
  - create a template → demo review approves it;
  - a bad Telegram token is caught before saving.
- Fresh `seed:fresh`, then the server: 40 captures, and the only console entry is the deliberate 422 from
  the bad Telegram token. A second `seed` run is idempotent.

## Screenshots

40 captures in `docs/screenshots/phase-5/` (gallery: `index.html`): desktop 1440×900 and mobile 390×844,
with dark mode for the channels list, WhatsApp channel, templates, inbox and admin.

Reviewing them and the E2E runs found and fixed these:

- **The channel detail page returned 500.** The tenant-scoped repo helper doesn't support table aliases
  (`messages as m`). The query was rewritten and an API test added (it was the one untested route).
- **Long workspace names pushed the mobile header off-screen** (a Phase 1 bug, visible with "Summit Air
  Heating & Cooling"). The name now truncates. Four older captures in phases 1, 2 and 4 were taken before
  this fix and are 18 px too wide.
- **The SMS registration form was wider than a phone.** `<fieldset>` defaults to `min-width:
min-content`.
- Channel names truncated ("WhatsApp (de…"): demo status is now a badge, not part of the name.
- The template "Button 1" label collided with "Remove button 1"; the first sample message was flagged
  as missing even when filled in; the fee total showed "$51.6".

## Not verified against live providers

The build environment can't reach provider documentation or APIs (DNS blocked by the network policy).
Endpoints and payloads were written from published documentation as recalled and cross-checked by web
search. Every base URL and version is a platform setting, and tests pin the wire formats we send. **Before
production:**

- Run Embedded Signup with a real Meta Tech Provider app (needs HTTPS, business verification and App
  Review).
- Send one message per provider.
- Confirm Termii's inbound field names (the parser accepts the common variants).
- Confirm Twilio's toll-free verification field names.
- Replace the sample fee rates with Meta's current rate card (D-053).

## Known limitations

- **360dialog:** businesses paste a channel API key. The partner-hub onboarding callback isn't
  automated yet. The admin partner ID only adds a "connect" link.
- **Coexistence** skips phone registration; message-history sync isn't imported.
- **WhatsApp interactive lists and catalogue messages** aren't sent yet (reply buttons are). Catalogue
  messages come with commerce in Phase 6.
- **Twilio WhatsApp templates** are created in Twilio's Content editor. We send them by Content SID, but
  can't create or sync them from the dashboard.
- **Outbound media** works on WhatsApp, Telegram and Twilio MMS. Termii and Africa's Talking send text
  only.
- **US 10DLC:** we collect and validate everything, but submission to The Campaign Registry via Twilio's
  ISV APIs is a manual step for the platform team (D-054).
- **Messenger / Instagram:** a Page token is pasted, with no Facebook Login flow. They're off by default
  until App Review.

## Next steps (Phase 6: Commerce + Bookings + Payments)

Catalogue, in-chat cart and checkout on the widget, WhatsApp and SMS; Paystack, Flutterwave and Stripe
payment links; orders; services and bookings with calendar sync; reminders.

## Addendum: WhatsApp while Meta reviews the platform (after approval)

Requested after approval: a cheaper, safe option businesses can use before Meta approves our Tech
Provider app, plus admin steps to make setup painless.

- **Gupshup provider (official BSP, pay as you go):**
  - send text, media and quick-reply buttons;
  - templates by Gupshup template ID, with list/sync and create;
  - v2 and Meta-format callbacks on a secret webhook URL;
  - receipts.
- **360dialog one-click:**
  - the business signs up in 360dialog's window and comes back to `/app/connect/360dialog`;
  - we create the API key with the Partner API and register the webhook;
  - admins register the return URL with one button.
- **Recommended option:**
  - admins choose which WhatsApp provider appears first ("Auto" prefers Meta signup, then 360dialog,
    then Gupshup);
  - every provider now has an in-app step-by-step guide with links.
- **Fees:** a Service column in the rate card and estimator, because Nigeria charges service replies from
  1 Oct 2026 (D-058).
- **Admin guide:** `docs/guides/WHATSAPP_PROVIDERS.md`. The admin Meta tab now points to these options.
- **Tests:** 381 Vitest tests (5 new); E2E 17/17; 42 Phase 5 captures, including the new Gupshup form.
