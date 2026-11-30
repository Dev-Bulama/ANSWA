# Phase 4: Unified inbox + CRM

**Status:** complete, awaiting approval.

## What was built

**Unified inbox** (`src/modules/inbox`, `pages/app/inbox`)

- One real-time inbox over every channel's conversations. Folders with counts: all open, assigned to me,
  unassigned, needs a person, snoozed, closed.
- Filters: channel, tag, assignee, unread, and search across names, phones, emails and message text.
- Keyset pagination with "Load more".
- **Conversation view:**
  - customer, AI and team messages with confidence and citations; day separators;
  - a "Seen" read receipt on your last reply, and live "typing…";
  - a handoff banner showing why the AI brought a person in, with earlier conversations noted.
- **Actions:** assign / transfer (notifies the assignee), tags, priority, **pause / resume the AI** per
  conversation, snooze (1 h, 3 h, tomorrow 9am, next Monday), close / reopen. Each action is recorded as a
  thread event.
- **Composer:**
  - reply vs **internal note** (amber, never shown to the customer) with **@mentions** that notify teammates;
  - **saved replies** with `/shortcut`, use counts, and file / photo attachments;
  - replying pauses the AI and takes the conversation (D-040).
- **AI copilot:**
  - **Suggest** drafts a reply from the knowledge base; it never auto-sends.
  - **Summarise** the thread.
  - **Tone** (friendly, professional, apologetic, formal).
  - **Translate** (English, Pidgin, Yoruba, Hausa, Igbo, French, Spanish).
  - In Demo Mode, transparent heuristics stand in where needed (D-042).
- **Contact side panel:** score, stage, details, other conversations, deals (+ create), tasks (+ quick add),
  and a note on the contact. It's a column on wide screens and a drawer on phones and laptops.
- **Keyboard shortcuts:** j/k, r, n, e, a, `/`, `@`, `?`.
- Real-time over Socket.IO; the sidebar shows an unread badge.
- **Fully usable on a 390px phone:** the conversation list → thread → contact drawer.
- **Routing rules (Settings → Inbox):**
  - manual or **round-robin auto-assignment**;
  - "always hand off when a customer mentions…" keywords;
  - unhappy-customer and low-confidence toggles;
  - **auto-close** after N quiet hours.
  - Snoozed conversations wake up on schedule.
- **The widget gained** "Agent is typing…", read receipts and typing pings. Events and notes never reach
  the visitor.

**Contacts & Leads** (`src/modules/crm`, `pages/app/crm`)

- **Contacts list:**
  - search; filters by stage, tag, segment, owner, score, channel, consent and email/phone presence;
  - sort by recent activity, lead score, newest or name; pagination;
  - a table on desktop and cards on phones.
- **Saved segments:** "Save filters as segment", with live counts. Campaigns will reuse the same filter
  engine.
- **De-duplication** by normalised E.164 phone and lower-cased email (D-043):
  - manual duplicates are refused with a link to the existing contact;
  - widget visitors are auto-merged into known contacts;
  - a duplicates page offers one-click merge;
  - a manual merge from any contact is also available.
- **Contact page:**
  - editable details plus owner and **custom fields** (text, number, date, choice, yes/no, link, all
    validated);
  - tags, **consent records** (channel, purpose, granted / opted out, source, exact wording);
  - "why this score", deals, tasks, conversations, and an **activity timeline** with notes;
  - do-not-contact, recalculate score, and **NDPR/GDPR export and erase**.
- **Lead scoring** (D-044): explainable 0–100 rules the owner can tune, with optional AI buying intent.
  Recomputed in the background.
- **CSV import:** upload, auto-mapped columns, de-duplicate and fill blanks, tags from a column, and a
  per-row error report.
- **CSV export:** safe against spreadsheet formula injection (D-048).
- **Pipeline:**
  - a kanban board with stage totals, the open value and the probability-weighted value;
  - drag and drop on desktop and a "Move to" menu on touch;
  - search, deal create / edit, and a won deal marks the contact a customer.
  - Stages are customisable: rename, reorder, colour, probability, open / won / lost; stages in use can't be
    deleted.
- **Tasks:** grouped as overdue / today / upcoming / no date / done, with open / mine / done views.
  Reminders arrive as notifications. Tasks can be created from contacts and conversations.

**Integrations** (`src/modules/integrations`, `pages/app/integrations`)

- **Outgoing webhooks** (Zapier / Make / n8n compatible, D-045):
  - 10 trigger events, including new lead, new contact, customer message, handoff, conversation
    closed / rated, deal created / moved / won;
  - signed `X-Webhook-Signature` and an idempotency id;
  - SSRF-safe delivery with 6 retries;
  - a per-delivery log with payload and response, plus redeliver and send test;
  - secrets are shown once and can be rotated;
  - a webhook is switched off after 15 failures and admins are notified.
- **Google Sheets sync** (D-046): service account plus RAW appends, with a header row added on connect. A
  demo sheet is available in Demo Mode.
- **Integrations catalogue:** Zapier and Make via webhooks. HubSpot, WhatsApp, Paystack, Flutterwave, Stripe
  and Google Calendar are shown as coming soon.

**Notifications & PWA** (D-047)

- **Per-user preferences** for 9 events across in-app, email and push.
  - New events: lead captured, @mention, assignment, task reminder, snooze ended, deal won, webhook
    disabled.
  - Emails use a new branded `notification` template and are de-duplicated.
- **Browser push** with VAPID (`web-push` 4.0.0, the current release, checked with `npm view`).
  Subscriptions are managed per device in Settings → Notifications.
- **Installable PWA:**
  - a branded manifest with home-screen shortcuts to Inbox and Contacts;
  - generated icons (192 / 512 / maskable);
  - a service worker for an offline shell, push and notification clicks.

**Data model** (`20261203000001_crm_inbox.js`)

- New tables: canned_responses, tags, contact_tags, conversation_tags, contact_fields, segments, consents,
  pipelines, pipeline_stages, deals, tasks, activities, webhooks, webhook_deliveries, integrations and
  push_subscriptions.
- New columns on conversations (read times, first response, priority, subject), messages (mentions,
  error) and contacts (company, owner, score reasons, last contacted, merged into).
- New FULLTEXT indexes on contacts and messages.
- The migration rolls back cleanly.

**Seeds** (`src/db/seeds/crm.js`)

- Per demo business: **54–110 contacts** (Nigerian names with +234 numbers, or US names with +1 555
  numbers) and **34–70 conversations**.
  - Channels: web, WhatsApp, SMS and phone. The non-web channels are demo rows until their phase.
  - Business-specific multi-turn scripts in every state, including handoffs, agent replies, notes with
    @mentions, ratings, snoozes and tags.
- Business-specific tags, custom fields and saved replies, consents, routing rules, a pipeline with
  **84 deals**, and tasks (overdue / today / upcoming / done).
- A webhook with 12 deliveries for two businesses.
- A demo Google Sheet for GreenBasket.
- Scores computed by the real rules.
- Totals: 482 contacts and 306 conversations.

## Tested

- `npm run ci` passes:
  - lint and format;
  - **333 Vitest tests** (237 before);
  - build (widget 11.9 KB gzipped);
  - `npm audit`: 0 vulnerabilities.
- `tests/api/inbox.test.js` (8):
  - lists, counts, search, folders;
  - an agent reply pauses the bot and reaches the widget;
  - notes stay internal and mentions notify;
  - assign / tag / snooze / wake / close / reopen recorded as events;
  - viewers can read but not reply;
  - hand back to the AI; typing and read receipts;
  - copilot (grounded suggest, summary, tone, translate in Demo Mode);
  - saved replies;
  - routing rules (keyword handoff, round robin, auto-close);
  - agent attachments.
- `tests/api/crm.test.js` (11):
  - phone normalisation and duplicate refusal;
  - filters, sorting, pagination and segments;
  - custom field validation;
  - merge;
  - **widget visitor auto-merge**;
  - notes / consents / do-not-contact / lifecycle on the timeline;
  - CSV import mapping, de-duplication, tags and errors; formula-safe export;
  - GDPR export and erase;
  - scoring rules and background re-score;
  - pipeline and stage rules, won → customer and notification;
  - tasks and reminders.
- `tests/api/integrations.test.js` (6):
  - webhook signing, subscription filtering and the delivery log;
  - retries → disable → admin notified → re-enable;
  - demo-sheet rows;
  - the Google driver's JWT / RS256 / token exchange / RAW append wire format;
  - notification prefs routing to email and push, with gone-subscription cleanup;
  - the PWA manifest.
- **Tenant isolation** now covers **118 tenant routes** (70 new). B's real contacts, conversations,
  messages, deals, tasks, tags, fields, segments, pipelines, saved replies, webhooks and deliveries are
  probed, with a snapshot of 30+ tables before and after.
  - A new cross-reference test checks that A can't attach B's tag, contact, stage or teammate to A's
    records.
- **Playwright E2E: 13 flows pass.** New:
  - a visitor asks for a person in the widget → the owner finds it in "Needs a person" → inserts
    `/party` → sends → adds a note with an @mention → the visitor receives the reply (but not the note) →
    the `e` shortcut closes it;
  - add contact → tag → deal → move to Won on the pipeline;
  - CSV import → webhook created with its secret shown once.
- Fresh `npm run seed:fresh`, then the server: **0 browser console errors** across all Phase 4 captures.
  The Phase 1, 2 and 3 capture scripts still run.

## Screenshots

35 captures in `docs/screenshots/phase-4/` (gallery: `index.html`): desktop 1440×900, mobile 390×844, dark
mode for the inbox, contacts and pipeline.

Reviewing them and the E2E runs found and fixed these:

- **Opening a conversation with a phone-only contact crashed the inbox** (`initials(null)`).
- **The contact merge silently dropped the visitor's website-chat channel** (an `INSERT IGNORE` hit the
  unique key). Channels now move with an UPDATE; covered by a test.
- **Notification preferences couldn't be saved** (zod 4 `z.record` with enum keys requires every key).
- **The `web-push` import failed** (v4 has no default export).
- Smaller fixes:
  - the thread header squeezed the contact's name;
  - inbox previews showed raw @mention tokens;
  - the contact page's task form was cramped;
  - the webhook row collapsed on phones;
  - seeded "last seen" didn't match conversations;
  - the copilot appended the customer's question twice.

### Inbox (13)

- `inbox-list-desktop.png`: Unified inbox: folders, filters, channel icons, handoff and unread badges (desktop)
- `inbox-conversation-desktop.png`: Conversation: AI and team replies, handoff banner, assign / tags / pause AI / snooze / close (desktop)
- `inbox-list-desktop-dark.png`: Unified inbox: folders, filters, channel icons, handoff and unread badges · dark mode (desktop-dark)
- `inbox-conversation-desktop-dark.png`: Conversation: AI and team replies, handoff banner, assign / tags / pause AI / snooze / close · dark mode (desktop-dark)
- `inbox-list-mobile.png`: Unified inbox: folders, filters, channel icons, handoff and unread badges (mobile)
- `inbox-conversation-mobile.png`: Conversation: AI and team replies, handoff banner, assign / tags / pause AI / snooze / close (mobile)
- `inbox-contact-panel-mobile.png`: Contact panel as a drawer on phones: details, stage, deals, tasks, note (mobile)
- `inbox-contact-panel-desktop.png`: Contact side panel: score, stage, other conversations, deals, tasks and a quick note (desktop)
- `inbox-copilot-desktop.png`: AI copilot: thread summary and a suggested reply drafted from the knowledge base (desktop)
- `inbox-saved-replies-desktop.png`: Type / for saved replies (desktop)
- `inbox-note-mention-desktop.png`: Internal notes with @mentions (teammates are notified) (desktop)
- `inbox-shortcuts-desktop.png`: Keyboard shortcuts (desktop)
- `inbox-viewer-desktop.png`: A viewer can read the inbox but not reply (desktop)

### CRM (15)

- `crm-contacts-desktop.png`: Contacts & Leads, sorted by lead score: stage, tags, channels (desktop)
- `crm-contact-detail-desktop.png`: Contact: details, custom fields, tags, consent, score reasons, deals, tasks, conversations, timeline (desktop)
- `crm-pipeline-desktop.png`: Pipeline board with stage totals and weighted value (drag deals between stages) (desktop)
- `crm-tasks-desktop.png`: Tasks grouped by overdue, today and upcoming (desktop)
- `crm-contacts-desktop-dark.png`: Contacts & Leads, sorted by lead score: stage, tags, channels · dark mode (desktop-dark)
- `crm-contact-detail-desktop-dark.png`: Contact: details, custom fields, tags, consent, score reasons, deals, tasks, conversations, timeline · dark mode (desktop-dark)
- `crm-pipeline-desktop-dark.png`: Pipeline board with stage totals and weighted value (drag deals between stages) · dark mode (desktop-dark)
- `crm-contacts-mobile.png`: Contacts & Leads, sorted by lead score: stage, tags, channels (mobile)
- `crm-contact-detail-mobile.png`: Contact: details, custom fields, tags, consent, score reasons, deals, tasks, conversations, timeline (mobile)
- `crm-pipeline-mobile.png`: Pipeline board with stage totals and weighted value (drag deals between stages) (mobile)
- `crm-tasks-mobile.png`: Tasks grouped by overdue, today and upcoming (mobile)
- `crm-import-mapping-desktop.png`: CSV import: columns matched automatically, de-duplicated by phone and email (desktop)
- `crm-deal-dialog-desktop.png`: New deal (desktop)
- `crm-duplicates-desktop.png`: Possible duplicates with one-click merge (desktop)
- `crm-pipeline-usd-desktop.png`: A US business’s pipeline in dollars (Summit Air) (desktop)

### Settings (7)

- `settings-integrations-desktop.png`: Integrations: signed webhooks with delivery log, Google Sheets, catalogue (desktop)
- `settings-notifications-desktop.png`: Notification preferences per event and channel, plus browser push on this device (desktop)
- `settings-inbox-desktop.png`: Inbox routing rules (auto-assign, handoff keywords, auto-close) and saved replies (desktop)
- `settings-crm-desktop.png`: Tags, custom fields, pipeline stages and lead-scoring rules (desktop)
- `settings-integrations-mobile.png`: Integrations: signed webhooks with delivery log, Google Sheets, catalogue (mobile)
- `settings-notifications-mobile.png`: Notification preferences per event and channel, plus browser push on this device (mobile)
- `settings-integrations-sheets-desktop.png`: Google Sheets connected (demo sheet): a row for every new lead and won deal (desktop)

## Known limitations

- **Outbound replies on WhatsApp, SMS and phone conversations are marked "not sent"** until those
  channels are connected in Phase 5/6. Website chat replies work end to end.
- Typing indicators are in memory, which suits the single-process hPanel deployment. Several processes
  would need a shared store.
- Google's developer docs were unreachable from the build environment. The Sheets adapter follows the
  published service-account flow (D-046) and is covered by wire-format tests; verify it against a real
  sheet before launch.
- Push needs HTTPS in production, plus a supported browser (iOS only for home-screen installs).
- AI lead scoring and copilot rewrites need a real AI key. Demo Mode uses the rules and heuristics only.

## Next steps (Phase 5: WhatsApp + SMS + Telegram)

WhatsApp Cloud API / 360dialog embedded signup and webhooks feeding this inbox, message templates and the
24-hour window, SMS via Twilio / Termii / Africa's Talking with STOP handling and consent checks, Telegram
bots, and outbound delivery through `deliverOutbound()`.
