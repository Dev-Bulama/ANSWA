# Decisions log

Format: **D-NNN: decision.** Context → choice → consequences. Newest at the bottom.

**D-001: Modular monolith, one process.** hPanel runs a single Node process with no Redis. All modules
live in one Express app with strict module boundaries (services only, domain events for side effects),
so a module could be extracted later if needed.

**D-002: Knex + mysql2, targeting the intersection of MySQL 8 and MariaDB 10.6+.** No JSON path
indexes, no `CHECK` reliance, no window functions in hot paths (both support them, but older MariaDB on
some plans is slower). A capability probe at boot detects `SKIP LOCKED` and FULLTEXT behaviour.

**D-003: Internal BIGINT ids + public ULIDs.** Fast joins and small indexes, with non-enumerable public IDs.

**D-004: Money in minor units (BIGINT) + ISO currency.** Avoids float errors for NGN kobo and USD cents.

**D-005: Single SPA for dashboard and admin.** One Vite build, shared UI kit and auth; admin routes are
lazy-loaded and guarded server-side by platform roles. Fewer moving parts to deploy on hPanel.

**D-006: Built frontend assets are committed** (`public/app`, `public/widget.js`, marketing CSS) so the
hPanel deploy never runs a bundler. `npm run build` regenerates them, and CI checks they're up to date.

**D-007: Password hashing with `@node-rs/argon2`** (argon2id, prebuilt N-API binaries, no node-gyp).
If the native binary can't load on the host, fall back to `bcryptjs` cost 12. Hashes are self-describing,
so both verify.

**D-008: MySQL-backed rate limiter written in-house** (two tiers: in-memory token bucket + DB window for
cross-restart persistence). This avoids depending on a Redis-oriented library.

**D-009: Demo Mode is automatic per adapter.** `DEMO_MODE=auto` (default) uses the Mock provider for any
adapter without credentials. `on` forces mocks everywhere, `off` disables mocks (production: missing
credentials become friendly "not configured" errors).

**D-010: Email conversations reuse `conversations`/`messages`.** `email_messages` holds the email-specific
fields 1:1. The unified inbox, copilot and assignment work without special cases.

**D-011: Socket.IO without an adapter.** Single process, so in-memory rooms are enough. The separately
deployed voice-gateway relays events over an authenticated internal HTTP endpoint.

**D-012: Widget transport = Socket.IO client is NOT bundled.** To stay under 35 KB gz, the widget uses
native `fetch` + **SSE** for streaming and plain HTTP polling for agent replies. It does not use the
Socket.IO client (~15 KB gz). The dashboard uses Socket.IO.

**D-013: Cron is enqueue-only with time-bucket unique keys.** Both node-cron and the hPanel backup tick
can fire safely; duplicates collapse on `jobs.unique_key`.

**D-014: Express 5, zod 4, ESLint 10 flat config, Vitest 5.** These are the current majors at project
start (Nov 2026), and Node ≥ 20 is required.

**D-015: Phase 1 dev/test database.** The build container has no MySQL by default. We install MariaDB
locally for development and tests (it's also the most likely engine on hPanel). CI runs against MySQL 8
and MariaDB.

**D-016: In-house Knex session store instead of `express-mysql-session`.** The latter bundles an old
`mysql2` with known advisories (npm audit high). `src/middleware/sessionStore.js` is ~60 lines, uses the
same pool and is pruned by the hourly `system.prune` job.

**D-017: System email templates use `{{var}}` placeholders, not EJS or MJML.** Admin-editable templates
must not be able to run code (EJS executes JavaScript). MJML was dropped because its dependency tree
fails `npm audit` and it is heavy for hPanel. The shared layout is a hand-written, table-based responsive
HTML wrapper (`src/modules/mail/render.js`) that renders well in Gmail, Outlook and Apple Mail.

**D-018: TOTP implemented on `node:crypto`.** RFC 6238 is ~60 lines and verified against the RFC test
vectors. That avoids churn in third-party OTP libraries. Codes are accepted ±1 step, and a used step is
stored to block replay.

**D-019: Demo staff accounts have 2FA on with deterministic secrets.** Staff 2FA is enforced from day one
(requirement §7). Seeded secrets derive from `SEED_ADMIN_PASSWORD`, so `npm run totp -- admin` and the
screenshot/E2E scripts can sign in. Real deployments must set their own password and re-enrol 2FA.

**D-020: Screenshots at deviceScaleFactor 1.** The brief fixes exact pixel viewports (1440×900, 390×844),
and 2× captures would add ~50 MB of PNGs per phase to the repository.

**D-021: Modules not built yet get a sidebar entry and an honest "on the way" page.** The full navigation
from the brief exists from Phase 1 so the layout is final. Each unbuilt module explains what it will do,
with no fake controls. Admin feature flags can hide any module or mark it "Coming Soon".

**D-022: Identity switches (impersonate / stop) do a full page reload.** Clearing the React Query cache
and reloading guarantees no data from the previous identity stays in memory.

**D-023: Local development database is MariaDB 10.11**, installed in the dev container. CI runs the test
suite on both MariaDB 10.11 and MySQL 8.0.

**D-024: Anthropic via the official SDK, OpenAI and Voyage via raw HTTPS.** The Anthropic SDK
(`@anthropic-ai/sdk` 1.x) gives typed streaming and errors and sends the current API version. OpenAI and
Voyage are thin JSON APIs; raw `fetch` keeps the bundle small and lets admins point `baseUrl` at any
OpenAI-compatible gateway. Every adapter's transport is swappable (`setProviderFetch`) so tests never hit
the network.

**D-025: Model IDs, prices, API options and the base prompt are settings, not code.** Defaults live in
`src/config/defaults.js → ai`. The Anthropic defaults follow Anthropic's current guidance: `claude-opus-5-5`
as the default model, no `temperature`, `output_config.effort` instead of thinking budgets, and server-side
refusal fallback (`fallbacks: "default"` with the `server-side-fallback-2026-07-01` beta) on models that
support it. `developers.openai.com` wasn't reachable from the build sandbox, so the OpenAI chat model IDs
(`gpt-5.6-*`) come from search results. Two prices are marked `verify: true` and flagged in Admin → AI
for the owner to confirm.

**D-026: Demo Mode for AI = a grounded mock, and only while no platform chat key exists.** The mock answers
extractively from the retrieved knowledge with [n] citations and says it doesn't know otherwise, so every
screen behaves like production. As soon as any platform chat key is saved, the platform is "live" and a
refused request never falls back to the mock (it returns the real reason and CTA).

**D-027: Usage counters table for O(1) quota checks.** Every AI call writes a `usage_events` row (audit and
charts) and increments `usage_counters` rows (workspace × month × metric, plus platform × day). Quota and cap
checks are single primary-key lookups. The monthly message quota for the platform key is the plan's
`ai_messages` limit, so there's one number for sales and enforcement. A cap of 0 means no cap.

**D-028: Embeddings stored as Float32 BLOBs; cosine in Node; full scan for small bots.** Up to
`fullScanMaxChunks` (default 3,000) chunks, every embedding is scored, so semantic-only matches are found;
above that, only FULLTEXT candidates are. Mock embeddings are 256-d feature-hashed vectors so demos and
tests exercise the real hybrid path. A changed embedding model re-embeds lazily in the background.

**D-029: Bot settings live on the `bots` row (JSON columns `persona`, `guardrails`, `widget`)** instead of a
separate `bot_settings` table: always read together, and one row keeps tenant scoping trivial.

**D-030: Website crawls run as short, self-re-enqueuing jobs** (8 pages / 45 s per run, cursor stored on
the source). That suits shared hosting, where long requests and long-lived processes get killed, and a
restart resumes where it left off.

**D-031: Catalogue sources are KB documents for now.** CSV/XLSX price lists and product rows are turned into
readable lines for retrieval. Phase 6 (Commerce) creates real `products` from the same rows.

**D-032: Mock and demo usage are both metered.** Demo replies are recorded with `provider=mock` but priced as
the bot's configured model, so the usage and quota screens show realistic numbers in Demo Mode. They're
labelled "Demo" in the tables.

**D-033: The widget authenticates visitors with signed bearer tokens, not cookies.** It runs on customers'
domains, where third-party cookies are blocked and CSRF cookies don't apply. `/api/widget/:key/*` sits
outside the session/CSRF stack. `POST /session` returns an HMAC-signed token (conversation, bot, visitor,
90-day expiry). The widget keeps it in localStorage and sends it as `X-Widget-Token`. A token only opens its
own conversation on its own bot. CORS echoes the Origin only when it passes the bot's domain allow-list
(empty list = any site; our own origin is always allowed). Rate limits are per IP and bot.

**D-034: Widget streaming uses `fetch` + SSE on the POST response, plus light polling for agent replies.**
There's no Socket.IO in the widget (D-012): it keeps the bundle at about 12 KB gzipped (budget 35 KB, enforced by
`widget/build.js`) and works through shared-hosting proxies. Polling is every 15 s while the chat is open,
every 4 s once a person has taken over, and every 30 s when the chat is closed or the tab is hidden. The Phase 4 inbox
pushes agent replies to the dashboard over Socket.IO as before.

**D-035: Homepage trials live in a hidden system workspace.** "Try it on your website" creates a real bot
(homepage text right away, plus an 8-page crawl) in the `system-website-trials` workspace, so trials use the
same retrieval, guardrails and metering as customers. Limits: 3 trials per IP per day, 20 visitor messages
per trial, expiry after 24 h (`trial.cleanup` runs hourly). System workspaces never get a hosted page or
demo site. Admins can switch trials off with `marketing.trialEnabled`.

**D-036: Voice notes use the browser's speech recognition first and server transcription as a fallback.**
Where the Web Speech API exists, dictation happens on the device at no cost. Otherwise the widget records with
MediaRecorder (max 60 s) and `POST /stt` transcribes it with the workspace or platform OpenAI key
(`ai.providers.openai.transcribeModel`, default `gpt-transcribe`; OpenAI retires whisper-1 and
gpt-4o-*-transcribe on 2027-02-26). It is metered as `stt` usage per audio second at
`ai.sttUsdPerMinute`. Demo Mode returns a fixed phrase.

**D-037: Plan gates for the widget.** Removing the "Powered by" badge needs a paid plan. Custom CSS needs
Pro or Agency, and it's injected inside the Shadow DOM with `<style>`, `@import` and `javascript:` URLs
rejected. Gates are enforced on save and again when the public config is served, so a downgrade takes
effect immediately.

**D-038: Conversations start in Phase 3.** The channels, contacts, contact_channels, conversations, messages,
message_attachments and handoffs tables were created now, so website chats are stored from day one.
Handoffs notify owners, admins and agents in-app. The Phase 4 inbox is where they get answered. Chat uploads are
private files tagged `chat:<conversation>`, and a message can only attach files from its own conversation.

**D-039: One inbox over the Phase 3 conversation tables.** Every channel writes `conversations`/`messages`;
the inbox reads them with folder counts (all, mine, unassigned, needs a person, snoozed, closed),
keyset pagination on `last_message_at`, and LIKE search across contact fields and message bodies. Internal
notes are `messages.type = 'note'` and system events (`assigned`, `closed`, `snoozed`) are `type = 'event'`.
The widget and every outbound channel skip both. Replies go through `deliverOutbound()`: web chat is
read by the widget's poll. WhatsApp/SMS adapters plug in there in Phase 5 (until then such messages are
marked failed with a clear reason).

**D-040: Replying takes the conversation over.** An agent reply pauses the AI for that conversation, assigns
it to the replier if unassigned and records the first-response time. "Resume AI" clears the handoff and
resolves open `handoffs` rows. Routing rules per workspace (`settings.inbox`): manual or round-robin
assignment (fewest open conversations), keyword handoff, sentiment/low-confidence toggles and auto-close
after N quiet hours. When a conversation is auto-assigned, only the assignee is notified; otherwise
everyone who can reply is.

**D-041: Typing and read receipts without WebSockets for visitors.** Typing state lives in memory for 6 s
(a single-process hPanel app; a lost indicator is harmless). The widget posts `/typing` and polls with
`seen=1` while open, which sets `contact_last_read_at`. The dashboard shows "Seen" on the last agent
reply. Agents get live updates over Socket.IO (`message.new`, `conversation.updated`,
`conversation.typing`, `conversation.read`).

**D-042: Copilot reuses the bot's model and the normal key resolution.** Suggest uses the bot's
knowledge base and guardrail prompt, and drafts only: it never sends. Summarise, translate and tone call
the same model. In Demo Mode, summary and tone use transparent heuristics and translate says it needs a
key. Heuristic results are not metered.

**D-043: Contacts de-duplicate on normalised phone (E.164) and lower-cased email.** Manual create and edit
refuse duplicates (409 with a link to the existing contact). A widget visitor who gives a known email or
phone in the pre-chat form is merged into the existing contact automatically. Merges move conversations,
deals, tasks, timeline, consents, channels and tags, and fill blanks; the other record is soft-deleted
with `merged_into_id`. NDPR/GDPR erase is a hard delete of the contact, its conversations and messages.

**D-044: Lead scoring is explainable rules plus optional AI.** A 0–100 score from owner-tunable points
(email, phone, messages, recent activity, customer, high-value handoff, open deal, buying words), stored
with its reasons. The optional AI adds up to 30 points for buying intent when a real key exists.
Re-scoring is debounced per contact (one job per 5 minutes) on new messages, lead capture, updates and
merges.

**D-045: Outgoing webhooks are Stripe-style signed and at-least-once.** `X-Webhook-Signature:
t=<unix>,v1=<hex HMAC-SHA256(secret, "<t>.<body>")>`, plus `X-Webhook-Id` for idempotency. Delivery goes
through safeFetch (SSRF-safe, no redirects, 10 s timeout) with 6 attempts and exponential backoff on the
job queue. Every attempt is logged. After 15 consecutive failed deliveries the webhook is switched off
and admins are notified. Secrets are shown once and can be rotated.

**D-046: Google Sheets uses a service account and RAW appends.** The owner shares the sheet with the
service account's email. We sign the JWT-bearer assertion ourselves (RS256 via node:crypto), so there's
no Google SDK dependency. Token URL, base URL and scope are settings. Rows are appended with
`valueInputOption=RAW`, so cell text is never evaluated as a formula. A "demo sheet" (mock driver) works
in Demo Mode. Google's developer docs were unreachable from the build environment, so the claim set was
taken from Google's published OAuth service-account flow (iss, scope, aud = token URL, iat, exp = iat +
3600). Verify before production use.

**D-047: Notifications fan out by per-user preferences.** Events × channels (in-app, email, push) with
defaults per event. Email is de-duplicated per user, event and link for 10 minutes. Browser push uses
`web-push` 4 with a VAPID key pair generated on first use (private key encrypted in platform settings).
Subscriptions that return 404/410 are deleted. The dashboard is an installable PWA: the manifest is
served from branding (no hardcoded name), the service worker caches the app shell (network-first for
pages, cache-first for fingerprinted assets) and handles push and notification clicks.

**D-048: CSV import/export guards.** Imports (≤ 5,000 rows, 5 MB) auto-map common headers, de-duplicate,
optionally fill blanks on existing contacts, and create tags from a tags column. Exports neutralise
spreadsheet formula injection by prefixing cells that start with `= + - @` (plain phone numbers and
negative numbers are left alone).

**D-049: One normalised event shape for every channel; idempotency at the door.** Each adapter turns its
webhook into `{kind: message|status, externalId, from, text, media, buttonId…}`. The webhook stores it
in `inbound_events` with a unique (provider, provider id) key, using `id:status` for receipts, and
returns 200 immediately. Processing happens in a job, so provider retries, duplicates and slow AI calls
can't double-reply or time out the webhook. Status events only move a message forward (failed always
wins).

**D-050: Webhook authentication per provider.**

- Meta: HMAC-SHA256 of the raw body with the app secret, either the platform's (Embedded Signup) or the
  customer's own app.
- Twilio: HMAC-SHA1 over `APP_URL + path` plus sorted form params.
- Telegram: our random secret token header, set via `setWebhook`.
- 360dialog, Termii and Africa's Talking don't sign requests, so the URL carries a 32-byte per-channel
  secret.

Every comparison is constant-time. Raw bodies are kept only on `/webhooks`. The platform Meta webhook
routes events by phone-number ID or page ID to the owning channel.

**D-051: Everything said to the customer goes out through one queue.** `addMessage()` queues outbound
delivery for any non-web channel, so AI replies, agent replies, system messages (STOP confirmations,
offline notices) and templates share retries and receipts. The inbox checks `assertCanSend()` first to
give clear errors: opted out, window closed (with a `template` CTA), disconnected, no address. An
opted-out address still receives its STOP confirmation (`payload.optOutConfirmation`).

**D-052: WhatsApp 24-hour window.** It's stored on the conversation (`window_expires_at` = last inbound

- 24 h). Free-form agent replies are refused after it closes; approved templates are allowed. The AI
  only replies to a fresh inbound message, so it is always inside the window.

**D-053: Fee estimator uses an admin-maintained rate card.** Meta's per-message prices change and vary
by country and category. The defaults are sample values, flagged `verify: true`, for NG, US, GH, KE, ZA
and GB. Admins edit them in Admin → Messaging. The estimate is labelled with the rate card's date.

**D-054: US SMS registration: collect and validate in-product, submit where an API is straightforward.**
The wizard enforces what carriers reject on (EIN, https website, two samples including opt-out wording,
opt-in description). Toll-free verification is submitted through Twilio's Messaging API with the
business's own Twilio credentials. A2P 10DLC brand and campaign registration needs Trust Hub customer
profiles under an ISV account, so it is queued for the platform team (ISV SID and token live in admin
settings). Demo channels are decided by a job so the states can be shown.

**D-055: Embedded Signup on the dashboard only.** The Facebook JS SDK is allowed by a separate CSP on the
SPA document (`connect.facebook.net` script, Facebook frames, `same-origin-allow-popups` COOP). The API
and marketing pages keep their strict policies. The server exchanges the code with the app secret,
subscribes the app to the WABA and registers the number (skipped when Coexistence is on). App ID,
configuration ID, Graph and SDK versions are settings. Meta's developer docs were unreachable from the
build environment, so the flow follows Meta's published Embedded Signup steps (FB.login with
`config_id`, `response_type: code`, the `WA_EMBEDDED_SIGNUP` session-info message). Verify with a real
app before launch.

**D-056: Demo channels exercise the real pipeline.** A "demo number" is a normal channel row with
provider `demo`. The simulator writes a real inbound event, so contact matching, windows, keywords, AI
replies, queueing and (simulated) receipts all run the production code. Only the network send is mocked.
Templates on demo channels are reviewed by a job.

**D-057: Official BSPs as the bridge until Meta approval.** Meta's Tech Provider review blocks our own
Embedded Signup, so businesses connect through BSPs that are already approved:

- **Gupshup:** self-serve app name, API key and number. Pay-as-you-go and the cheapest option. Webhook
  via a secret URL, accepting both its v2 format and Meta-format callbacks.
- **360dialog:** one-click Integrated Onboarding. Their hub redirects to `/app/connect/360dialog`, and we
  create the channel API key with the Partner API (`x-api-key`) and register the webhook.
- **Twilio** (already supported).

Admins pick a **recommended** WhatsApp option. "Auto" prefers Meta signup when configured, then
360dialog one-click, then Gupshup. Each provider has an in-app step-by-step guide. Unofficial WhatsApp
Web automation is rejected: it breaks WhatsApp's terms and gets numbers banned.

Gupshup and 360dialog partner docs couldn't be fetched from the build environment. Endpoints and
fields follow their public documentation as found by web search, and base URLs are settings. Verify
with a live account.

**D-058: Service-message fees in the estimator.** Meta started charging Nigerian businesses for service
replies inside the 24-hour window on 1 October 2026 (press reports put it at about $0.0101). The rate
card gains a `service` column (NG 0.0101; other countries 0) and the estimator gains a "Service replies"
option. Verify against Meta's rate card.

**D-059: Businesses get paid into their own gateway accounts.**

- Paystack, Flutterwave and Stripe secret keys are stored per workspace (AES-GCM). The key is checked
  live, and test/live mode is detected from it.
- Payments are created per order or deposit with a unique reference.
- Webhooks are verified per provider (Paystack HMAC-SHA512; Flutterwave `verif-hash` or an HMAC in
  `flutterwave-signature`; Stripe `t`/`v1` HMAC with a 5-minute tolerance) and stored once in
  `payment_events`.
- A success is only trusted after re-verifying the transaction with the provider's API, matching amount
  and currency.
- Stripe's webhook endpoint is created automatically through the API.
- Paystack and Flutterwave need an email, so a non-deliverable `@customers.invalid` placeholder is used
  when the customer gave none.
- A demo gateway page stands in until a provider is connected (Demo Mode). With Demo Mode off and no
  gateway, orders are still placed and the business sends a payment link later.

**D-060: Selling and booking in chat are deterministic actions around the AI.**

- Button taps (`shop:*`, `book:*`), numbered replies on SMS and clear intents ("where is my order",
  "cancel my appointment", "book", "checkout") are handled in code before the AI, so prices, stock, slots
  and order states are never invented.
- Shopping questions still get an AI answer, with product cards (widget) or a numbered list with up to 3
  buttons (messaging) attached.
- The checkout itself happens on a hosted page (delivery or pickup, address, payment). This works the same
  on every channel and keeps card data off chat.

**D-061: The catalogue feeds the knowledge base.** Each assistant gets one "Products & prices (from your
catalogue)" source (`catalog` type with `fromShop: true`). It is regenerated (debounced) whenever products
change, so answers and cards always agree.

**D-062: Bookings rules.**

- Wall-clock hours live in the workspace timezone; everything stored is UTC. Conversions use Intl and are
  DST-safe.
- Each booking keeps its service's buffer after it; a new slot must also leave its own buffer before the
  next booking.
- Unpaid deposit holds block the slot until `payments.depositHoldMinutes` (default 30), then are released
  and the waitlist is told.
- Customers can cancel or move until `cancelUntilHours` before. Reminders go out at 24 h and 2 h, once
  each, and are skipped for bookings made within the hour.
- Google Calendar: busy time (freeBusy) blocks availability; our booking events carry a private
  `bookingId`; events moved or deleted in Google move or cancel the booking. Polling runs every 15 minutes.

**D-063: Phone numbers are bought by the platform and resold.**

- One platform Twilio account (Admin → Voice) buys numbers for businesses. Businesses never sign up with
  a telecom provider.
- Each number gets two channels, Phone and SMS, so missed-call text-backs and lead replies come from the
  same number the customer called.
- Price = cost × (1 + markup %), rounded up to 5 cents. Cost and markup are admin settings.
- Businesses can keep their existing number by forwarding it (carrier codes shown in the dashboard).
  Porting numbers in is left for later.
- Webhooks are signed with the platform auth token and verified on every request. Demo numbers accept
  unsigned requests only while Demo Mode is on.

**D-064: Compliance is enforced in one place (`canContact`).**

- Every automatic text or call checks, in order:
  - the do-not-contact list;
  - STOP opt-outs;
  - marketing consent (marketing messages only);
  - quiet hours in the recipient's time zone (by country code, and by area code for US/Canada, falling
    back to the business's zone).
- Replies to someone who just contacted us (missed-call text-back, a confirmation during a call) are
  transactional. They skip quiet hours but never DNC or STOP.
- Speed-to-lead messages that land in quiet hours are scheduled for the end of the window, not dropped.
- Forms show consent wording, and it is stored with the IP per channel.
- The AI says it is an assistant (setting on by default) and announces recording before it starts.

**D-065: The voice gateway is a dumb audio bridge.**

- It connects Twilio Media Streams to the realtime model with μ-law (`audio/pcmu`) in and out, server
  VAD, and barge-in that clears Twilio's buffer.
- It holds no secrets and no data. On "start" it fetches the session (instructions, voice, tools and the
  model key) from `/voice/session/:call` with an HMAC token from the TwiML `<Parameter>` (4-hour TTL).
  Tool calls are posted back to the app, so the realtime engine and the IVR share the same tools
  (`receptionist/tools.js`).
- It runs embedded (`VOICE_GATEWAY_MODE=embedded`, `/voice/stream` on the same server) or standalone
  (`services/voice-gateway`, for hosts without WebSockets such as shared hosting).
- If the model can't be reached, the call is redirected to the speech IVR mid-call (`fallback`).

**D-066: The speech IVR is the always-available engine.**

- Without realtime voice (Demo Mode, no OpenAI key, gateway off), calls use Twilio `<Gather input="speech">`
  turns. These run through `respond()` (knowledge base, guardrails, metering) plus deterministic steps:
  booking (service → 3 spread-out slots → name → booked and texted), transfer keywords and VIP callers,
  messages, and goodbye.
- The dashboard "Test call" uses the same engine, so owners can rehearse without a phone.
- Post-call analysis uses the workspace's model (JSON summary, sentiment, lead score, next step,
  urgency). In Demo Mode it falls back to transparent heuristics.

**D-067: Phone lines come from Telnyx (default) and Signals (Nigeria), included in the plan.**

- Businesses don't buy or see numbers' prices. "Get my AI phone line" picks the first free number in
  their country and wires it up. The plan's `phone_numbers` limit applies (Starter 1, Growth 1, Pro 3,
  Agency 10). Admin → Voice picks the provider: a default (Telnyx) plus per-country rules
  (Nigeria → Signals). Each number keeps the provider it was bought from.
- **Telnyx:** one TeXML application per number holds its voice and status URLs; the number is ordered
  onto it (`connection_id`). TeXML is Twilio-compatible, so the IVR and transfers are unchanged except
  speech attributes (`timeout`, no `speechModel`). Webhooks are verified with Ed25519 over
  `{telnyx-timestamp}|{raw body}` with the account public key, within 5 minutes. Media streams use
  `bidirectionalMode="rtp"` (PCMU) and `stream_id`. The call id and token ride on the stream URL as well
  as `<Parameter>`s, which works for every provider.
- **Signals:** a voice application per number (our URLs) → hold → quote → assign → route. Purchases
  settle in the background, so routing retries in the `voice.route` job until the block is active.
  Webhooks use Twilio's `X-Twilio-Signature`, keyed with the voice auth token, plus an `AccountSid`
  check. `<Say>` uses Google voices (`woman`, en-US). Live calls can't start a recording, so Signals calls
  aren't recorded (voicemails are, as WAV).
- Telnyx and Signals lines are voice-only here: missed-call text-backs and lead replies use the
  business's SMS channel (e.g. Termii in Nigeria). Twilio lines still get their own SMS channel.
- A booking made during a call outranks a later transfer for the call's outcome. An unclear answer gets
  one "could you say it another way?" before the assistant hands over.

**D-068: Campaigns check consent when each message is sent, not when the campaign is built.**

- Launching a campaign queues everyone in the audience. The `campaigns.batch` job checks each person
  with `canContact(…, 'marketing')` right before sending:
  - consent on that channel;
  - do-not-contact list and STOP;
  - quiet hours in their time zone (deferred, not dropped).
    Ineligible people are kept as "skipped" with the reason. Consent revoked mid-send is honoured.
- The preview runs the same check on up to 5,000 contacts, so the count and cost shown before sending
  match what happens.
- Every link is rewritten to `/r/:token/:n` per person. Opens come from WhatsApp read receipts (SMS has
  none; email opens aren't tracked because pixels are unreliable).
- Revenue attribution: paid orders and bookings by a recipient within N days (default 7) after their
  message. Last touch is not deduplicated across campaigns, so two campaigns can both claim an order.
- A/B: a stable hash of contact + campaign assigns the variant, so retries never switch variants.
- Failed sends count as "sent" for rates, so delivery rate = delivered / attempted.

**D-069: Every customer gets the same public review links (no review gating).**

- The review page shows the business's public review links to everyone. The optional private feedback
  form sits next to them, and submitting it, at any rating, doesn't remove them.
- Asking only happy customers to review publicly ("gating") breaks Google's and Trustpilot's policies,
  and consumer-protection rules in several markets. The settings page says so.
- At most one request per contact every 30 days. Requests respect `canContact()` (transactional purpose:
  they follow a purchase or visit).

**D-070: Content Studio renders text itself and meters images with plan credits.**

- Image models misspell text, so the model is asked for an image with room for text, and headlines are
  drawn server-side with sharp (bundled open-licence fonts, `assets/fonts/README.md`). The clean base
  image is stored, so editing the text is free.
- Images cost plan credits (`image_credits`), counted per month and refunded if the provider fails.
  Provider order: the business's own OpenAI key → the platform key (admin switch) → demo artwork.
- Prompts are checked before any call: built-in rules (weapons, fake documents, sexual content involving
  minors, impersonation…), the admin's blocked terms, and OpenAI moderation when a key exists. Refusals
  are logged with the prompt.
- Social publishing is "coming soon" until Meta app review; the calendar exports CSV/.ics.

**D-071: Platform billing charges saved cards on our own schedule.**

- We run the subscription logic ourselves (periods, proration, coupons, dunning) and use each gateway
  only to take payments: a hosted checkout that saves the card, then off-session charges on renewal
  (Paystack authorization, Flutterwave card token, Stripe PaymentIntent with `off_session`). One model
  works the same for all three gateways and for NGN and USD, which provider-side subscription plans
  don't.
- Money moves only after a server-to-server verify, whether we heard from a signed webhook (each event
  stored once in `billing_events`) or from the customer's return redirect.
- When the bank wants the customer (Stripe `authentication_required`, Flutterwave 3-D Secure), they get
  a "confirm your payment" email with the hosted invoice link. Paying without a saved card (bank
  transfer, USSD) works the same way: an emailed pay link each period.
- Upgrades start a new period now, minus a credit for unused time, rounded to whole units. Choosing a
  plan during a trial adds the remaining trial days. Downgrades and cancellations wait for the period
  end.
- Dunning: retries after 1, 3 and 5 days, then a 7-day grace period, then Free. Data is never deleted
  for non-payment.

**D-072: Limits are plan + add-ons + this month's credits.**

- `effectiveLimits()` adds recurring add-ons and the month's credit grants to the plan. Every existing
  limit check now goes through it.
- Top-ups and admin grants add to the current month only (`credit_grants.period`), so balances never
  carry over: simple to explain and to audit.
- Out of voice minutes: the AI hands calls to voicemail instead of failing them, unless the workspace
  turned on pay-as-you-go, billed per minute on the renewal.
- A 402 `PLAN_LIMIT` from anywhere opens the same upgrade prompt in the dashboard (`plan:limit` event
  from `api()`).

**D-073: Agencies pay wholesale per client and can white-label.**

- An agency is tied to its own Agency-plan workspace (`agencies.billing_workspace_id`). Client
  workspaces carry `agency_id`; their subscriptions have status `agency`, and they aren't billed
  directly. The agency's renewal invoice adds a wholesale line per active client.
- The agency's prices to its clients are recorded for margin reporting; collecting from clients is the
  agency's business.
- White-label applies when the agency's own workspace is on the Agency plan:
  - verified custom domain branding (bootstrap by Host);
  - no widget badge;
  - the agency's name in emails, and its SMTP, resolved to a public IP and connected by IP with TLS
    `servername`, so the host can't be pointed at internal servers.

**D-074: Referrals pay a share of invoices, with a hold.**

- `?ref=CODE` sets a 30-day cookie; registration records the referral (never to yourself).
- Each paid invoice in the first N months earns a commission on the pre-tax total. Commissions are held
  N days against refunds, then become available. Payouts are requested with encrypted bank details and
  processed by finance or admin staff.

**D-075: Phase 10 (billing) and Phase 12 (launch prep) come before Phase 9.**

- At the owner's request after Phase 8: billing turns the product into a business, and launch prep gets
  it onto the server for real-provider testing. The Website Toolkit (9), Business Email (9B) and Phase 11
  follow as post-launch updates.

**D-076: Data retention, workspace export and erase.**

- Each workspace can choose to delete conversations (with messages and attachments) and calls (with
  transcripts and recordings) N days after their last activity (30 days to 2 years, or keep
  everything). Contacts, orders, bookings and invoices are kept: they're business records. Runs daily
  (`privacy.retention`).
- Owners can download the whole workspace as one JSON file (streamed table by table; encrypted
  columns, secrets and embeddings are left out), next to "Delete workspace".

**D-077: Backups are SQL dumps written in JavaScript; security extras.**

- Shared hosting often has no `mysqldump`, so the app writes its own gzipped SQL dump: schema plus data,
  with Buffers as hex and JSON as text, sessions and job queues as schema only. It runs daily, keeps the
  last 7 in `storage/backups` (mode 600, outside the web root), and the owner can download them.
- Verified by restoring into a fresh database and comparing row counts and table checksums.
- `npm run keys:rotate` re-encrypts every `*_enc` column. A test fails if a new encrypted column isn't
  in the list.
- Widget messages have a per-assistant ceiling (600/min) on top of the per-IP limits, so a distributed
  flood can't drain one business's AI quota.
- Emails and phone numbers are masked in logs in production (`LOG_MASK_PII`).

**D-078: Admin sections for modules that aren't built yet come with those modules.**

- Section 5.23 lists blog, help articles, support tickets, waitlists and abuse reports. They belong to
  the Help Centre, Domains and Website Toolkit work (Phases 9, 9B and 11, now after launch, D-075), and
  arrive with them. Everything for the modules that exist is in Admin today.

**D-079: Billing alerts on the owner's phone, and AI billing calls.**

- **Who:** only the workspace owner, and only on a number they verified with a 6-digit code. Each owner
  can turn WhatsApp, SMS and calls on or off (Settings → Notifications). Admin has a master switch and
  a switch per channel.
- **Messages:** sent from the platform's own sender, not the business's channels. WhatsApp is tried
  first, using approved Utility templates (names and variables listed in Admin). SMS is the fallback,
  through Termii, Africa's Talking or Twilio. Each message goes once per billing problem and reason:
  - trial ending and renewal reminders (N days before);
  - first failed payment and payment needing confirmation;
  - grace period ending (the day before);
  - trial's last day;
  - moved to Free.
- **AI calls:** for the first failed payment, the day before the grace period ends and the trial's last
  day.
  - At most `maxPerIssue` (default 2) calls per billing problem; the failed invoice is one problem.
  - The call is a speech menu (like the receptionist IVR, D-067 markup) with deterministic answers:
    - it texts the pay link;
    - it notes call-back requests and refund questions for the team;
    - it answers amount / why / card / deadline / what happens / cancel / "who is this";
    - "stop calling" turns calls off for that owner.
  - It never takes card details. An unanswered call or voicemail sends a text instead.
  - It uses the platform number and keys from Admin → Voice.
- **Quiet hours:** texts and calls wait until morning in the workspace's time zone (20:00–08:00 by
  default). A deferred alert is dropped if the invoice was paid in the meantime.
- **Records:** every message and call is a `billing_outreach` row with an estimated cost (rates in
  Admin). Calls also keep a transcript and summary. Admin → Billing → Reminders & calls shows the log,
  this month's spend and call-backs.
- **Demo Mode:** demo drivers stand in until senders are set up; the verification code is filled in for
  the owner.
- Trial-ending and renewal reminders now also create in-app notifications. The call uses the speech
  menu, not the realtime voice engine, to keep it predictable and cheap.

**D-080: Startup file for shared hosting, self-setup on boot, first staff 2FA.**

- **Why:** the first Hostinger deploy showed a bare "503". hPanel loads the entry file with `require()`,
  and `server.js` (ES module, top-level `await`) can't be required. With no working directory or `.env`,
  and with the database unreachable, the process also exited before listening.
- **Startup:** `server.cjs` is the entry file (and `npm start`). It changes to the app folder, imports
  `server.js` and calls `start()`. Nothing in the module graph uses top-level `await`. If start-up fails,
  it serves a 503 page and `/api/*` JSON that name the problem (variable names and error codes, never
  values), logs to `storage/logs/startup-error.log`, and retries the database every 30 s.
- **Either entry file works:** `server.js` has no top-level `await` in its whole module graph (argon2 is
  loaded with `createRequire`), so hosts can `require()` it too. Loaded as the entry file, it hands over to
  `server.cjs`, so both paths get the same diagnostic page. `tests/unit/entry.test.js` fails if a top-level
  `await` comes back.
- **Configuration:** `.env` is read from the app folder, not the working directory. `PORT` may be a
  socket path. A log folder that can't be written falls back to stdout.
- **Self-setup:** `AUTO_SETUP` (on by default) runs pending migrations on boot. On an empty database it
  runs the non-demo seeds (plans, settings, templates, legal pages, admin).
- **First staff 2FA:** in production, seeded staff no longer get a password-derived 2FA secret. They set
  up 2FA on the Admin gate, which now has the setup card inline, because staff often have no workspace
  and so no Security page.
- **Brand:** the defaults are now Zatai. An existing database keeps its stored branding (Admin →
  Settings → Branding).

**D-081: Faster replies: the worker wakes on new jobs, and chat defaults to a fast model.**

- **Why:** WhatsApp replies felt slow. An incoming message waited for the worker's next poll (up to 5 s
  when idle), and bots used the largest model. With only an OpenAI key, they also failed over from
  Claude first.
- **Worker:** `enqueue()` announces jobs that are due now (`onJobDue` in `src/jobs/queue.js`). The
  in-process worker then runs a tick straight away. Polling stays as the fallback, for jobs from other
  processes and for scheduled runs.
- **Model:** the platform default is now GPT-5.6 Luna, falling back to Claude Haiku 5.5. Migration
  `20261204000001_fast_default_model` moves the saved platform defaults and the bots still on the exact
  old default (Opus 5.5 → Sol). Bots someone set to another model are left alone. Admins can still pick
  any model per bot or as the default (Admin → AI).
- **Prices:** GPT-5.6 Sol, Terra and Luna prices updated to the launch prices reported by several
  sources (still marked `verify`).

**D-082: Content Studio image model gpt-image-2; image settings in Admin.**

- OpenAI shut down `gpt-image-1`, so generation failed with "model does not exist". The default
  `content.imageModel` is now `gpt-image-2`; migration `20261206000001_image_model` swaps a stored
  `gpt-image-1` (and only that value), with a `down`.
- The request shape is unchanged (sizes 1024x1024 / 1024x1536 / 1536x1024, base64 output), so the adapter
  is untouched. Quality accepts `low|medium|high|xhigh|max|auto`.
- Admin → Settings → Content Studio edits the model, quality, credits and cost per image, and whether
  businesses may use the platform key for images, so the next retirement needs no code change.

**D-083: Site chat on the platform's own pages.**

- Admin → Settings → Maintenance & site → Site chat (`marketing.siteChat`): `off`, `bot` (one of the
  platform's bots, by public id, loaded with our widget) or `script` (a provider's embed code, ≤ 10 KB).
- Pasted code runs under the existing nonce CSP: each `<script>`/`<style>` gets the page nonce, and the hosts
  named in the code plus up to 20 admin-listed hosts (wildcards allowed) are added to script/style/
  connect (https + wss)/frame/font/media sources. We did not add `'strict-dynamic'`, which would break our own
  un-nonced scripts.
- Only platform pages get it: business-facing paths (`/s`, `/o`, `/b`, `/pay`, `/book`, `/c`, `/f`, `/r`, `/u`,
  `/review`, `/l`, `/billing`, `/demo-site`) never carry the chat or the wider CSP.
- The homepage live demo uses the same single-instance widget, so the bot bubble is skipped on that page when
  the demo bot is set.

**D-084: Free trial of the platform keys.**

- Settings group `platformKeys.trial` (`enabled` off by default, `days` 7, `noticeDaysBefore` 2). The server
  stamps `startedAt` when an admin turns it on, so existing businesses get the full trial instead of being
  cut off at once.
- Applies only to businesses that don't pay for a plan (subscription not `active`/`past_due`/`agency`, or on
  Free). Paid plans keep following `ai.plans.<code>.allowGlobal` and spend caps, as before.
- One gate, in `globalKeyStatus()`: that already covers chat, embeddings, Content Studio images and the
  realtime voice AI, so every AI tool stops together and own keys keep working. Override `force_on` skips it.
- End date: `workspaces.platform_keys_until` (admin's per-business date) or max(created, startedAt) + days.
- Notices: hourly job `platformKeys.notices`, once per stage per end date (an extension re-arms them),
  skipped for businesses with their own key. In-app + email (event `keys_trial`), plus WhatsApp/SMS through
  the billing-alert senders (reasons `keys_trial_ending`, `keys_trial_ended`; no calls).
- SMS/WhatsApp and voice telephony are not trial-gated: businesses already bring their own WhatsApp/SMS
  provider, and phone lines run on the platform's voice account as part of the plan. A shared platform SMS
  sender for businesses would be a separate feature.

**D-085: WhatsApp "enter your number" through the platform's Gupshup partner account.**

- Admin → Messaging → Gupshup partner picks the mode: off, platform setup (businesses only type their
  number), own keys (businesses paste their Gupshup key, as before), or both. Stored as two switches:
  `messaging.providers.whatsapp.gupshup_partner` and `.gupshup`.
- Flow: the business enters number + business name → we create a Gupshup app under the partner account
  (`POST /partner/app`, name = letters/digits + 6 random hex, retried once on 409) → Gupshup's embedded
  signup link (`/onboarding/embed/link`) opens in a pop-up → the channel waits as `pending` → when
  `/partner/app/:id/details` says `live`, we set callbacks (`/subscription`, version 2 so the existing
  Gupshup parser handles them, secret in the URL path and in the `meta` header) and mark it active.
  Gupshup sends no "signup finished" callback to an app without callbacks, so the dialog checks every 4 s
  and a 5-minute job (`messaging.partner.sync`) covers businesses that closed the tab (7 days).
- Auth (partner-docs.gupshup.io): partner calls use the login token (email + client secret, cached 23 h),
  or a Universal Token. App calls try the Universal Token (`Bearer`, pasted or minted with the partner ID,
  kept encrypted for 59 days), then the legacy Partner App Token, then the app's own token from
  `/partner/app/:id/token/`. Sending uses `/partner/app/:id/v3/message` with Cloud API JSON (needs callback
  billing on the app; Gupshup's error is shown if not). Templates use the partner template APIs.
- Cost control: messages go out on the partner wallet, so every business has a monthly cap
  (`gupshupPartner.monthlyMessageCap`, default 1000, 0 = none; per-business override `settings.whatsappCap`
  from Admin → Workspaces). Over the cap the send fails with a clear reason and the owners are told once a
  month (notification `whatsapp_status`). Pending numbers count toward the plan's channel limit.
- One number can't be connected by two businesses. Pasted credentials can't use provider `gupshup_partner`.
- Test mode (admin switch, Demo Mode only): no Gupshup calls; the "signup link" is our own page
  (`/app/w/:ws/channels/whatsapp-signup/:id`) and messages go to the demo outbox, so the whole flow can be
  tried and E2E-tested before the partner account is approved. Off by default.

**D-086: Warn when uploads or backups sit inside the app folder.**

- Seen in production: after a redeploy every logo and generated image broke. The local driver wrote to
  `storage/files` inside the app folder, which the host replaces on deploy; the database rows survived.
- Admin → System now shows a warning when local uploads or backups resolve inside the app folder, and an
  error when recent local files are missing from disk (`storageCheck()`, sample of the newest 25).
- The fix is configuration, not code: an S3-compatible bucket (already supported) or absolute
  `STORAGE_LOCAL_PATH` / `BACKUP_DIR` outside the app folder. Defaults stay relative for local development.

**D-087: Payment alerts for the business (email, dashboard alarm, owner call).**

- Every payment event raises an alert: `payment.started` (checkout link created), `payment.succeeded`
  and `payment.failed` are emitted by `payments/service.js`; `payments/alerts.js` listens. Orders and
  booking deposits both go through it.
- Email (template `payment_alert`) to owners and admins with the amount, what it's for, items, customer
  name/phone/email, gateway and reference. "Started" emails are skipped when the same order or booking
  started another payment in the last 30 minutes (customers reopening the page).
- Dashboard: Socket.IO `payment.alert` to the workspace room. Money received opens a dialog with a loud
  Web Audio alarm (no audio file) that repeats until "Got it" (max 90 s), flashes the tab title and
  vibrates phones; attempts and failures get a short chime and a toast. Browsers only allow sound after
  an interaction, so the first click or key press unlocks it; each browser can mute itself (local).
- Owner call: opt-in, reuses the billing-alert voice line and webhooks (`billing_outreach` reason
  `payment_received`, `placePaymentCall`) because the owner's verified phone and the platform number
  already live there. Once per payment, optional minimum amount, optional "not at night" (quiet hours
  skip the call instead of deferring it: a call hours later is useless). The call reads who paid, how
  much (spoken currency, e.g. "25,000 naira") and for what, can repeat, texts the customer's details on
  request, and "stop calling" turns payment calls off. Unanswered calls fall back to a text. Admin can
  turn payment calls off platform-wide (`billingOutreach.calls.paymentCalls`).
- Idempotency: `payments.alerts` (JSON) is claimed atomically with `JSON_SET` per kind, so a webhook
  and the reconcile job can't alert twice.
- Also fixed: `settlePayment` without a new payload (reconcile path) wrote the stored `raw` back as an
  object, which MariaDB rejects; it now leaves the column alone.

**D-088: Payment calls ring the team until someone takes the customer.**

- Goal: reach the business when nobody is looking at the dashboard (logged out, busy elsewhere).
  The phone call is the only channel that reliably rings a sleeping phone; web push can't play a
  custom loud sound (browsers use the system sound) and needs "Add to Home Screen" on iPhone. A native
  app with critical alerts would be a separate project.
- Call chain: owners first, then admins/agents who opted in (`workspace_members.payment_calls`; null =
  default, owners yes), verified phones only (same verification as billing alerts). The chain goes
  round `callRounds` times (1–3, default 2), next person immediately, a pause
  (`billingOutreach.calls.paymentRetryMinutes`, default 2) before each new round, capped by
  `paymentMaxCalls` (default 6). Nobody confirms → the owner gets the details by text.
- Confirming: press 1 (TwiML/TeXML `<Gather input="dtmf speech" numDigits="1">`; Telnyx documents the
  attributes, not the callback field names, so we read `Digits` and also accept spoken "I'm on it" /
  "yes"; OneML stays speech-only) or "I'll attend to this customer" in the dashboard. The first one
  wins (`payments.attended_by/attended_at`), everyone's alarm stops (`payment.attended` event), and no
  one else is rung. "Can't"/silence moves on; "stop calling" opts that person out.
- A watchdog job ends a call that never reported its status after 8 minutes, so a lost status
  callback can't stall the chain.
- Push: every payment (orders and deposits) sends an urgent push (`urgency: high`,
  `requireInteraction`, strong vibration) to owners/admins; push subscriptions survive logout. The
  orders module no longer sends its own "order paid" notification (payment alerts do it).

**D-089: Website Toolkit ownership and scope.**

- Anyone can add a website and get a **basic SEO audit** (homepage only, the same thing any visitor or
  search engine sees). The full crawl, monitors and security scans need **ownership verification**
  by an HTML meta tag, a DNS TXT record or a file at `/.well-known/site-verification.txt`. Scanning
  sites you don't own is off the table, even passively.
- Verification names are brand-free (`site-verification`, `sv-…` tokens), so white-label agencies
  can use them without showing our name in their clients' HTML.
- Security checks are **passive only**: normal page loads, `HEAD` requests for well-known sensitive
  paths (compared with a random-path "soft 404" probe so catch-all sites don't false-alarm), the
  first 4 KB of a directory for "Index of", TLS handshake, DNS TXT records. No payloads, no
  brute force, no port scans. Crawls respect robots.txt, pause between pages, and manual runs are
  rate-limited per site (`toolkit.manualGapMinutes`).
- Google APIs: PageSpeed Insights v5 and Safe Browsing Lookup v4 (`threatMatches:find`; v5
  `urls:search` exists, so the endpoint is a setting). Both need an admin key. Without one, Demo
  Mode shows deterministic sample data marked "Sample data", and production skips the check.
- Domain expiry uses RDAP (`rdap.org` bootstrap, configurable), not WHOIS scraping.
- Widget monitors (created automatically when a verified site has the chat widget installed) don't
  count towards the plan's monitor limit; everything else does, and the check interval floor is
  the plan's `scan_interval_min`.
- Status pages live at `/status/:slug` on the main domain (slugs are globally unique). A custom
  subdomain per business can come with Phase 11's domains work. Pages show names, state and daily
  bars only: never URLs, error messages or response times.
- Rank tracking and Google Search Console are not built (they need OAuth review and paid data);
  they stay on the "coming soon" list.

**D-090: SEO score weighting.**

- Each category (content, technical, links, structured data, social, mobile, speed) starts at 100
  and loses 25/12/5 points per high/medium/low issue, scaled by the share of pages affected
  (minimum 40 %).
- The overall score is 60 % a weighted average (content and technical ×3; links, speed and mobile
  ×2; structured data and social ×1) and 40 % the weakest category. A plain average let one bad
  area hide behind six good ones: a shop with broken links, duplicate titles and missing
  descriptions scored 93.

**D-091: Simulated demo websites.**

- Seeded demo businesses use real-looking domains (e.g. `greenbasket.ng`) that we don't own. Their
  toolkit sites are flagged `toolkit_sites.simulated`, and every audit, scan, verification and
  monitor check for them runs inside `withSiteDriver(site, fn)` (an `AsyncLocalStorage` scope in
  `src/adapters/web/index.js`) against the fixture in `src/adapters/web/simulated.js`. The
  scheduler, the dashboard's "Run again" and "Check now", and the seed itself never contact the real
  domains. The dashboard shows a "Sample website" badge. Users can't set the flag through the API.
- The seed runs the real crawler, issue builder and scanner against the fixture, so demo titles,
  fixes and scores are exactly what customers would see.

**D-092: Business email has its own tables; shared mail is mirrored into the inbox.**

- Email lives in `email_domains`, `email_addresses`, `email_threads`, `email_messages` and
  `email_attachments`, not in the chat `messages` table. Email needs things chat doesn't: Message-ID
  threading, CC/BCC, HTML bodies, drafts, scheduled sends, folders and labels.
- Threads on **shared** addresses (info@, sales@) also become a conversation on the workspace's
  "Email" channel in the unified inbox (`mirrorToInbox`). Agents can reply from either place, and a
  reply from the inbox is sent as a threaded email (`deliverInboxReply`).
- Threads on **personal** addresses are visible only to their owner, in both the webmail and the API
  (`visibleThreads`). They never reach the unified inbox, the CRM timeline or the AI.
- An email domain's `option` column defaults to `inbox`. The API reports `option: null` until the
  wizard's step 2 is saved, so the wizard never skips the choice.

**D-093: One platform sending provider and one receiving provider; multi-resolver DNS checks.**

- The admin chooses one sending provider (Resend, Amazon SES, Brevo, Mailgun or Postmark) and one
  receiving provider (Resend, Mailgun or Postmark). Customers never pick or configure a provider.
  New domains use the current choice; existing domains keep the provider they were set up with
  (`email_domains.sending_provider`). Cloudflare Email Routing is chosen per domain by the
  customer, because it needs their own Cloudflare account.
- Base URLs live in settings (`businessEmail.providers.*`), not in code. `mock` is Demo Mode.
- The checker asks three public resolvers (1.1.1.1, 8.8.8.8, 9.9.9.9). A record is `ok` when all of
  them see it, `propagating` when some do, `wrong` when a different value is there and `missing`
  otherwise. If no public resolver answers (blocked egress), the system resolver is used.
- SPF records are merged, never added: one SPF record per root, our includes added to the
  existing one, with a warning above 10 DNS lookups. MX records that already point elsewhere are
  never replaced without an explicit "I understand" confirmation.

**D-094: Domain Connect ships switched off.**

- Domain Connect only works after our service template is accepted by each DNS provider (GoDaddy,
  IONOS, …). Until that's done, the synchronous flow is scaffolded behind
  `businessEmail.domainConnect.enabled`, which is off by default.
- One-click setup today means Cloudflare: the customer pastes a scoped API token, which is stored
  encrypted. The manual table also has step-by-step guides per registrar.

**D-095: Reseller mailboxes are "Coming soon"; IMAP connect is deferred.**

- Selling Google Workspace, Microsoft 365, Zoho or Titan mailboxes needs a signed partner
  agreement and partner API credentials for each. The adapters are scaffolds
  (`src/adapters/mailbox/`). The wizard shows the option as "Coming soon" with a waitlist
  (`feature_waitlist`, shown in Admin → Business Email).
- Option C (a mailbox provider the customer pays for directly) is fully supported. We generate the
  provider's DNS records from the codes the customer pastes, and check them.
- Connecting an existing mailbox over IMAP/SMTP is not built. The `email_mailbox_connections` table
  and the `businessEmail.imapConnect.enabled` flag (off) reserve the shape. A real IMAP poller needs
  a long-lived worker, which shared hosting (hPanel) can't guarantee.
- The Business Inbox is honest about this: it's a team inbox in the dashboard, not a mailbox for
  phone mail apps. The wizard and the settings say so, and point to Gmail "Send mail as" and
  forward-a-copy instead.

**D-096: Deliverability guard rails protect the shared sending reputation.**

- Every workspace sends through the platform's provider account, so one abuser can hurt everyone.
- Sending is capped per day at the lower of the plan's `emails_per_day` and the warm-up step for
  the domain's age (default 50, 100, 200, 400, 800, 1500). Each hour may use a share of that cap.
- Hard bounces and complaints go on a per-workspace suppression list and are never emailed again.
- A domain is paused automatically when, over recent sends, the bounce rate or complaint rate
  passes its threshold, when hourly volume spikes, or when outgoing content scores as spam. The
  minimum sample and the thresholds are admin settings.
- A paused domain can still receive mail. It appears in the admin review queue, where an admin can
  clear it (sending resumes) or suspend it. Either way the workspace is notified.
- New domains start with DMARC `p=none` (monitoring). Customers can tighten it later.
- Business email is for one-to-one mail. Bulk sending belongs in Campaigns, which have consent,
  unsubscribe and throttling.

**D-097: Untrusted mail is verified, sanitised twice and sandboxed.**

- Every inbound webhook is authenticated before its body is read, using the provider's scheme:
  - Resend: Svix signature;
  - Mailgun: HMAC;
  - Postmark: basic auth;
  - our Cloudflare Worker: an HMAC with a per-domain secret;
  - Brevo events: a token.
- HTML is sanitised on the server with an allow-list before it's stored. The dashboard sanitises it
  again with DOMPurify and renders it in an `<iframe sandbox>` without scripts. Links open in a new
  tab with `rel="noopener noreferrer nofollow"`.
- Remote images are off until the reader clicks "Show images", which keeps tracking pixels quiet.
- Dangerous attachment types (executables, scripts, macro documents) are refused.
- Mail that claims to be from our own domain but fails authentication, or uses a look-alike display
  name, is shown with a warning.
- Demo domains are `simulated`: their DNS answers come from `email_domains.sim_dns`, in the same way
  as D-091. Keys listed in `_partial` are seen by only one resolver and show as propagating. They use
  the mock provider, so seeding and the checker never touch the real domains.

**D-098: Files are read from the driver that stored them, and can be moved to the cloud.**

- Each upload records its driver (`files.driver`). Switching to S3/R2 in Admin doesn't move existing
  files.
- `readStored()` reads from the recorded driver first, then from the active one, then from the other.
  Files saved on the server before the switch keep working until a redeploy deletes them. Deletes go to
  both drivers (`deleteStored()`).
- **Move files to cloud storage** (Admin → System, `moveFilesToCloud()`) copies local files to the
  bucket 100 at a time. Files no longer on disk are marked `driver = 'lost'`, so they aren't retried,
  and the System page counts them.
- The storage test no longer passes quietly when S3 is selected but incomplete (that silently fell
  back to local disk). Failures come with a plain-English hint for the usual R2 mistakes:
  - the bucket included in the endpoint;
  - the token value used instead of the S3 keys;
  - the wrong account ID;
  - a misspelt bucket name.

**D-099: Mailbox-provider records accept the provider's other valid formats.**

- Option C records come from each provider's published defaults, and those change or differ by account:
  - Hostinger uses fixed CNAME DKIM records, not a TXT key;
  - Microsoft 365 domains added since May 2025 use DKIM targets under `dkim.mail.microsoft`, with a
    segment that varies per account (and MX records under `mx.microsoft`);
  - Zoho's mail servers depend on the account's data centre;
  - older Google Workspace accounts use the `aspmx.l.google.com` MX set.
- Each provider lists `accept` patterns per record purpose. The checker counts those answers as correct,
  so a customer who copied the provider's own records passes.
- Values the provider shows can be pasted into the wizard: a Zoho region, and Microsoft's MX and DKIM
  values. These replace our generated values in the table.
- `cleanMailboxValues()` validates pasted values on both the option step and later edits.

**D-100: Growth Agent: free business discovery, capped sequences, every stop rule enforced.**

- Admin turns it on for workspaces and runs the platform's own agent from a "house" workspace
  (`growth.houseWorkspaceId`). Every workspace on a paid plan gets its own agent (limit
  `growth_prospects` per month: free 0, then 100/500/2000/5000).
- Discovery uses free OpenStreetMap data: Nominatim turns the place into a box (at most one request a
  second, per its usage policy), and Overpass lists businesses in the chosen categories that publish a
  website or email. Brave Search is optional (admin key). Social handles are kept for reference only:
  we never message people on social networks.
- Each business's own website is read (through `webDriver()`) for a public email, socials and whether it
  already has live chat or online booking. The fit score is a heuristic (no AI cost). Skipped: no
  email, no-reply/legal inboxes, suppressed addresses, existing CRM contacts and countries that require
  prior consent for cold email (EU/EEA, UK, Canada, Australia, South Africa; admin-editable).
- Emails are written by AI when the workspace has AI, from templates otherwise. Each is checked with
  the Business Email spam score. Every email names the sender, says why they got it and ends with a
  one-click unsubscribe (`/g/:token/unsubscribe`). The link is tracked (`/g/:token/:step`; HEAD requests
  from link scanners don't count).
- At most 4 emails over about two weeks (`stepDays` 0/3/7/14), weekdays 08:00–18:00 in the
  workspace's time zone, within the agent's daily cap and the domain's Business Email caps and warm-up.
  Follow-ups reply in the same thread.
- Stops: reply (`email.received` on the thread), click, unsubscribe (suppressed), bounce/complaint.
  Replies and clicks become CRM leads (source `growth_agent`) and notify owners/admins (`growth_lead`).
  Prospects only become contacts when they respond.
- New agents start in approve-before-send mode. Owners pause/resume; staff can pause one agent (the
  owner can't lift it) or all agents (`growth.globalPaused`). A paused or spam-flagged domain pauses the
  agent with the reason.

## D-101: DNS checker explains records it can't see

A record we can't see used to show only "missing", with no reason. When a record is missing, the checker
now looks for the two usual causes:

- **Host entered with the domain on the end.** Some DNS hosts add the domain themselves, so the record
  lands on `host.domain.domain`.
- **CNAME proxied by Cloudflare.** The name answers with Cloudflare's A records, so the CNAME can't be
  seen.

In either case the record is marked "wrong" and gets a plain-language `hint` (new column
`email_dns_records.hint`), shown under the value in the wizard.

The wizard also detects where the domain's DNS is managed (`email/dnshost.js`). It reads the
nameservers and maps them to a provider guide, and stores the result in `email_domains.dns_host`. It
runs at start and on every check. The records card then names that company, shows its steps and a
link to its DNS page, and shows the Cloudflare one-click only for Cloudflare domains (or when the
company is unknown). Owners often buy a domain at one company while another company serves its DNS,
and adding records at the wrong one is the commonest reason nothing ever shows up.

"Send to my web person": `POST /email/domains/:id/share` creates a random link (`email_domains.share_token`)
to `/dns/:token` (`email/share.public.js`). The page is noindex and needs no sign-in. It shows the
records, the detected provider's steps, general tips (`DNS_TIPS`) and live status, and has a
rate-limited "Check again" button. It reveals only what anyone can already read from public DNS. The
owner can turn the link off with `DELETE …/share`. The existing `email_ready` notification tells the
owner when every record passes. The dialog can also email the link itself (`POST …/share/email`,
system template `dns_records_request`, limited to 10 an hour per workspace), because a `mailto:` link
does nothing on phones without a mail app.

The checker also asks the domain's own (authoritative) nameserver along with the public resolvers.
Only a positive answer from it counts, so a record that was just added shows as "propagating" at once,
instead of "missing" while public resolvers still hold a cached answer. The TXT set at `@` stays cached
for its TTL (often an hour), and a "not found" answer stays cached as well.

Lookups go over DNS-over-HTTPS first (`src/adapters/dns/doh.js`, the JSON endpoints of Cloudflare,
Google and Quad9), falling back to plain UDP per resolver. On shared hosting (Hostinger) a domain stayed at
"4 of 8" although every public resolver already returned the new records: plain DNS from the server is
blocked or intercepted and answered from a stale cache, while HTTPS gets through.

Checks no longer reset results. `saveRecords` keeps unchanged rows, with their last status, instead of
deleting and re-inserting them, which used to flash "0 of N" whenever a check was slow. `checkDomain`
runs one check per domain at a time, so concurrent callers join the running one. Records and resolvers
are looked up in parallel, and a transport that fails for a resolver is skipped for 5 minutes.

Root cause of the "4 of 7" Hostinger case: `relevant()` filtered DKIM answers down to TXT key records
(`v=DKIM1…`) even for DKIM published as CNAME, which Hostinger and Microsoft 365 use. The correct
target host was thrown away, so those records could never pass. The filter now applies to TXT DKIM
only. A test runs a Hostinger mailbox domain through the real DNS-over-HTTPS code with that exact zone.

Full mailbox domains (D-101): the last setup step no longer asks for a test email sent and received
through us, which can't happen because MX points to the provider. It shows the DNS checks, a link to the
provider's webmail (`webmail` in `MAILBOX_PROVIDERS`) and how to test there. It also explains that AI
replies and the Growth Agent need the Business inbox option, and suggests a subdomain for it
(e.g. `hello.domain`), so the provider's mailboxes keep working.

## D-102: Fill in missing plan limits at startup

Plans are created once, on an empty database. Live installs created before Business Email had no
`email_domains`/`email_addresses` keys in their plans, and a missing limit reads as 0, so Pro
customers were told the Business Inbox wasn't in their plan. `prepareDatabase()` now calls
`backfillPlanLimits()` on every start: for each built-in plan it adds any limit key the defaults have
and the stored plan lacks. Keys that exist (admin edits, including 0) are never changed, and custom
plans are left alone. New limit keys only need adding to `PLANS`.

Business email domains can also switch option after setup (mailbox provider → Business inbox, for
subdomains): the switch restarts the DNS checks (`status` verifying, `dns_ok_at` cleared), so it
doesn't raise the "a record broke" alert.

Also under D-102 (live install without a mail service): outside Demo Mode, `chooseOption()` refuses
the Business inbox/forwarding for a real (non-simulated) domain unless `providersReady()` finds a
real sending provider with its key (and a real inbound one, or Cloudflare). Before, the stand-in
driver produced `*.demo-mail.invalid` records that would break the customer's mail if published.
Domains that already got them are flagged `placeholder` and the DNS step shows a warning instead of
the records, with "Get the real records" (re-saves the option once a provider is connected).
Hosts are shown relative to the zone that holds them (`zoneHost`, zone from `detectDnsHost`): a
subdomain's `@` reads `hello`, `_dmarc` reads `_dmarc.hello`.

## D-103: Incoming mail log

"Mail doesn't arrive" has four silent causes: the MX record, the provider's webhook not set up, a
wrong signing secret, or no matching address. Every `/webhooks/email/*` inbound attempt now writes a
row to `email_inbound_log` (provider, result, recipient, sender, detail; newest 200 kept): `received`,
`spam`, `forwarded`, `duplicate`, `dropped_<reason>` from `receiveEmail()`, `rejected` (signature or
missing secret, with which one), `error`. Admin → Business Email shows the last 30 in plain words, and
when there are none, the provider-specific checklist and the webhook URL.

## D-104: Connected mailboxes (SMTP + IMAP) for mailbox-provider domains

Supersedes the IMAP part of D-095. A business whose mail already lives at a host (Hostinger, Titan,
Zoho, Google, Microsoft) couldn't send or receive here without moving its MX to the platform's
provider. Now, on a `mailbox` domain, the owner connects an address with the mailbox password
(`POST /api/w/:ws/email/domains/:id/mailboxes`, `src/modules/email/connected.js`):

- We log in once (SMTP + IMAP) before saving; the password is AES-GCM encrypted (`password_enc`).
  Hosts go through `resolvePublic` (no private IPs) and ports are limited to 465/587/25/2525 and
  993/143. Presets per provider live in `MAILBOX_SERVERS`.
- Sending: `email.send` and system sends use the connection's SMTP (nodemailer) and append a copy to
  the mailbox's Sent folder (best effort). No warm-up caps: the host's own limits apply.
- Receiving: scheduler task `email.mailboxes` (every minute) enqueues `email.mailboxes.poll`, which
  reads new UIDs over IMAP (imapflow) for connections due every `businessEmail.imapConnect.pollMinutes`
  (default 1) and passes each message through `receiveEmail()`. The first connect starts at the
  current UIDNEXT (no history import); a UIDVALIDITY change resets the position. Messages are only
  read, never moved or flagged, so phone mail apps keep working.
- A login failure marks the connection `error`, notifies the workspace once, and shows the reason
  on the domain page; reconnecting with the same UIDVALIDITY keeps the position.
- Growth Agent and Compose treat a connected address as ready to send.
- Admins can switch it off with `businessEmail.imapConnect.enabled`.
- On demand: listing the webmail inbox (page 1) calls `checkMailboxesSoon(ws)` (at most every 20 s per
  workspace), which enqueues `email.mailboxes.poll` for that workspace (mailboxes not checked in the last
  15 s); the SPA refetches the list every 30 s. Shared hosting can sleep the process between requests, so
  this gets mail in within seconds while someone is looking, even when the cron backup is missing.
- The connect dialog sets the address's AI mode (off / draft for approval / auto), defaulting to off.
- Connecting a mailbox (and the first received mail on an older connection) creates the domain's
  "Email" channel (`ensureChannel`), so shared mail is mirrored into the unified inbox like Business
  inbox domains. Mail received before that stays in webmail only.
- When the AI reply job fails (no AI key, quota), owners and admins get one notification per address
  every 6 hours with the reason; "Reply automatically" still sends only grounded answers and leaves
  the rest under Needs approval (the notification says so).

## D-105: Growth Agent discovery that the OSM services accept, and every place per run

Overpass (overpass-api.de) answers 406 to generic or browser-like User-Agents and bans clients that keep
retrying, which is what our `Mozilla/5.0 (compatible; GrowthAgent/1.0…)` header got. Now:

- Nominatim and Overpass get `<Brand>-GrowthAgent/1.0 (+APP_URL)` plus a `Referer` of APP_URL
  (`growth.osm.userAgent` overrides). Website enrichment keeps the browser-like `growth.userAgent`.
- Overpass servers are tried in turn (`osm.overpassUrl`, then `osm.overpassFallbacks`, default
  overpass.private.coffee). A server that answers 406/403/429 is skipped for 30 minutes (the policy asks
  clients to back off); 5xx/timeouts for 2 minutes.
- A place whose bounding box is bigger than `osm.maxSpanDeg` (0.6°, roughly a large city) is searched
  around its centre point, so "Texas" or "Nigeria" don't send state- or country-sized queries.
- `discover()` searches all of an agent's places in one run (4-minute budget, the batch shared between
  them, starting place rotating), instead of one place per day. A failed or unknown place is reported in
  plain words (`osmProblem`, never the server's HTML) and the agent tries again after
  `retryAfterErrorMinutes` (60) instead of `discoveryEveryHours` (24).

## D-106: Google Places as a discovery source, and the user's own contacts

The public Overpass servers were often busy (504/timeouts) or limited our server, so discovery could fail
for every place.

- **Google Places API (New) Text Search** (`POST places.googleapis.com/v1/places:searchText`, headers
  `X-Goog-Api-Key` and `X-Goog-FieldMask: places.id,places.displayName,places.websiteUri,
places.internationalPhoneNumber,places.addressComponents,nextPageToken`) is used first when an admin saves
  `growth.google.apiKey` (switch `growth.google.enabled`). Query "<category label> in <place>", 20 a page, up to
  2 pages; places without a website are dropped (we need the site to find an email). OSM tops up, Brave
  after that; a run only fails when every source returned nothing and one errored. Google errors are
  explained separately (bad key / API not enabled, quota).
- **Manual contacts**: `POST /api/w/:ws/growth/prospects { text }` takes pasted lines ("email",
  "email, name, website", "Name <email>"), up to 200, counted against the monthly prospect limit,
  deduplicated by email (free-mail domains are not used as a business domain). They are prospects with
  `source = 'manual'`: qualification skips the fit score and the "already in your CRM" check but keeps
  no-reply, blocked-country and suppression rules. Emails greet the person ("Hi Ada," / "Hi there,") and
  the AI is told the sender knows them.

## D-107: Growth Agent sending hours made visible, "Send now", and other companies' addresses skipped

- The agent only writes on weekdays 08:00–18:00 in the workspace time zone (unchanged), but this was invisible:
  a user who set it up in the evening saw "Ready" prospects and no emails. `GET /growth` now returns
  `sending: {open, nextAt, timezone}` (`sendingWindow()`), and the page shows when emails will start.
- `POST /growth/send-now` runs one agent pass now, ignoring the hours (caps, approval, consent and
  suppression still apply). With approval on, the drafts land in "To approve". Audited as `growth.send_now`.
- Websites often link to a third party's compliance address (for example an auditor's whistle-blowing
  mailbox). An address on another company's domain whose local part looks like tip-offs/ethics/legal/
  privacy/careers/press etc. (`notBusinessEmail()`) is not picked when enriching, and a prospect that already
  has one is skipped ("Email belongs to another company") instead of being emailed.
- End-to-end test (`tests/api/email-mailbox.test.js`): agent → connected mailbox SMTP (From, greeting,
  unsubscribe link, Sent copy) → statuses → reply over IMAP → prospect "replied".

## D-108: Growth Agent follows up until the purchase, answers replies, and sells the platform itself

- A click or reply used to end the agent's work (lead + notification). Now it starts a follow-up series aimed
  at the purchase: the first email `nurture.firstDelayMinutes` (10) after a click, then on `nurture.days`
  counted from the click (never two within 20 hours), `nurtureSteps` (default 8, max 12) emails, then one
  check-in a month (up to `monthlyMax`, 6). Each email takes one theme (welcome, how it works, day-one result,
  price, time objection, direct question, checklist, offer, worries, example, reminder, last). The AI prompt
  forbids invented numbers, testimonials, customers, discounts or deadlines; templates cover demo/no AI.
- Why not "forever": unlimited automatic email to someone who hasn't bought damages the sender's domain
  reputation and turns into spam. A month-long series plus six monthly notes covers the buying window;
  the user can resume any prospect's follow-ups by hand.
- It stops when they buy, unsubscribe (link or "unsubscribe/remove me" in a reply), bounce, say "not
  interested/no thanks", or when the user presses Stop follow-ups / Mark customer. Out-of-office and other
  automatic replies are ignored (`automated` on `email.received`).
- Purchases: `order.paid` for the prospect's CRM contact (any workspace). In the platform's house workspace,
  a click sets a `gref` cookie; sign-up (`recordGrowthSignup`, or matching email) marks them Signed up with
  "go live / choose a plan" follow-ups, and their first paid invoice (`billing.invoice_paid`) makes them a
  customer. Plans quoted there come from the public plans when the owner leaves "Plans and prices" empty.
- Replies: job `growth.reply` writes an AI answer from the thread, offer, prices and special offer; it hands
  off (notification, draft left for approval) when a person should answer or AI is unavailable. The mailbox's
  own FAQ auto-reply skips these threads so prospects never get two answers. A reply pushes the next
  follow-up back by `replyPauseHours` (48).
- Autopilot is the existing approval switch, now shown on the main page. Follow-ups to interested people go
  out every day 07:00–21:00; first emails follow `sendHours` (weekdays 08–18 default, every day 08–20, any).
- Messages carry `kind` (outreach | nurture | reply); tracked links are `/g/:token/<n>`, `/n<k>` and `/r`.

## D-109: Bigger Growth Agent limits

- Places per agent: 10 → 100. A search run starts where the last one stopped (`placeIndex` moves past every
  place tried) and, when its 4-minute budget runs out before the list is done, the next run comes 30 minutes
  later instead of tomorrow.
- Emails a day per agent: the owner's setting goes up to 500 (default 50, was 20); the platform cap
  (`growth.dailyCap`) defaults to 300 (was 40); new businesses per search run 150 (was 30). A migration lifts
  stored settings that still hold the exact old defaults. The plan's `emails_per_day`, the domain warm-up
  (shared sending) and the mailbox provider's own limit still apply on top.
- "Send now" writes up to 25 emails per press (the 10-minute tick does up to 10 each time).

## D-110: Utility products (tokens, airtime, data, TV) sold in chat

- A product kind `utility` with its settings in `products.utility` (service, account label, meter type,
  custom amount min/max or fixed price/plans, service charge, delivery manual|auto, provider service ID,
  instructions). Utilities never track stock and are never pay-on-delivery.
- Each purchase is its own cart line with the customer's details (`items[].utility`, key per line); the order
  line keeps them in `order_items.details`, what was sent in `order_items.delivery`, and progress in
  `fulfil_status` (pending → awaiting | processing → delivered | failed).
- Chat: a deterministic step-by-step flow (`utility-chat.js`, state in `conversations.meta.utility`, 30 min)
  runs before the AI on every channel: plan → account → meter type → amount → confirm → order + payment link.
  An unrelated question during the flow goes to the assistant and the purchase stays open.
- Fulfilment on `order.paid` (job `commerce.utility.fulfil`): manual products alert the team, who type the
  token on the order page; automatic products buy from the business's own VTpass wallet (adapter
  `src/adapters/utilities/`, demo driver in Demo Mode). Pending provider transactions are re-checked by
  request id (`commerce.utility.requery`), never bought twice; failures go to the team with a retry button.
  The order completes when every line is delivered and nothing needs shipping.
- Why the business's own VTU account: the platform never holds money for tokens; payments go to the
  business's gateway and purchases come from its own wallet.
- VTpass: the developer pages couldn't be fetched from the build environment, so field names come from the
  VTpass documentation as indexed by search (POST `/pay` with request_id, serviceID, billersCode,
  variation_code, amount, phone; `api-key` + `secret-key` headers for POST, `api-key` + `public-key` for GET;
  code "000" with `content.transactions.status`; token in `purchased_code`/`mainToken`/`token`). The
  `/merchant-verify`, `/service-variations`, `/requery` and `/balance` paths and the Lagos-time request id
  prefix follow the same docs but should be confirmed against a sandbox account before going live. Base URLs
  are in platform settings (`utilities.vtpass`).

**D-111: VTpass connect fills the utility catalogue for review, never silently.** Connecting VTpass (or
clicking "Fill my products") builds suggested products from the provider's live billers and plans
(`suggestUtilityProducts` in `commerce/utility-catalog.js`): one product per electricity company, airtime
and data per network (plans as variants), TV per provider. Popular billers are preselected; anything
already sold (matched on `utility.serviceId`) is marked and skipped; plans that fail to load leave that item
unticked with the error. The owner edits names, prices, fees and limits in a review dialog and nothing is
saved until they click "Add N products" (`importUtilityProducts` goes through the normal `saveProduct`, so
limits, audit and KB sync apply). Prices are copied, not linked: provider price changes don't move the
shop's prices without the owner.

**D-112: Phase 11 scope.** Analytics are computed on read from existing tables (no event warehouse):
revenue = paid orders + succeeded booking deposits in the range; question themes use keyword rules, so they
work in Demo Mode and cost nothing. The weekly digest is a scheduler task that sends on Monday ≥ 07:00
in each workspace's time zone, at most every 6 days. The public API is `/api/v1` with workspace API keys
(`sk_live_…`, SHA-256 stored, scoped, revocable, 120 req/min per key in memory) and an OpenAPI 3.1 spec at
`/api/v1/openapi.json` rendered on `/developers`. Domains & Hosting ships as a waitlist (reusing
`feature_waitlist`) plus admin registrar config and a Namecheap connection test, without selling domains
yet. Help articles live in code (`help/articles.js`) as the single source for the in-app Help page, public
`/guide` pages and `docs/GETTING_STARTED.md`; videos are admin-attached URLs per article (YouTube-nocookie,
Vimeo or MP4; CSP allows those frames). The in-app support assistant is the platform's own site-chat bot
(dogfooding); tickets are emailed to `help.supportEmail` or all staff.

**D-113: Spoken homepage intro uses the browser's Web Speech API.** Free, no provider, no audio files, and
works offline from the visitor's own voices. Browsers block sound until the visitor interacts, so with
autoplay on the script tries immediately and otherwise starts on the first tap/click/key press (once per
browser session). A pill always offers Listen/Stop and "Voice off" (remembered in `localStorage`); the admin
can disable it, turn autoplay off, change the text, language and speed (`marketing.voiceIntro`). The
default script is built from the brand name and hero copy, so the brand is never hardcoded. The script is an
external file (nonce CSP); long texts are spoken sentence by sentence to avoid Chrome's ~15 s cut-off.

**D-114: Bank transfers and manual payments.** Transfers reuse the `payments` pipeline
(`payments.method = 'transfer'`) so a confirmed transfer runs exactly the same order/booking handlers and
alerts as a card payment (`settlePayment`). Two modes per workspace (`workspaces.settings.bankTransfer`):
_manual_ (the business's own accounts, up to 3; the customer claims with sender name and an optional receipt;
the owner confirms or rejects) and _automatic_ (a one-time account per payment from the business's own
Paystack Pay-with-Transfer `/charge` with `bank_transfer`, or a Flutterwave dynamic virtual account; the
gateway's webhook confirms it, and if the gateway refuses we fall back to the manual accounts). Each transfer
has a short reference code (`PAY-XXXXXX`) for the narration and a public page `/t/:token`. Receipts are
stored privately; automatic checks (duplicate-receipt hash, amount/name/date/account read by AI vision when a
key is available, metered) only produce a verdict for the reviewer: **a receipt never auto-confirms**, because
fake receipts are the common fraud and only the bank statement is proof. Booking holds are kept while a claim
is pending and released an hour after a rejection. Unclaimed transfers expire (default 24 h, job
`payments.transfers.expire`). Platform invoices: workspaces can pay by transfer to the platform's accounts
(`billing.bankTransfer`); staff confirm in Billing → Bank transfers, which records a `billing_payments` row with
gateway `manual`, and dunning waits up to `claimGraceDays` while a claim is pending. Staff can also **Record
payment** on any open invoice for off-platform money (transfer, cash, cheque, POS, mobile money, other), logged
in the audit log. Provider docs: Paystack charge API bank transfers and Pay with Transfer; Flutterwave virtual
account numbers (dynamic, `is_permanent: false`).

**D-115: Spoken page tours, and homepage intro autoplay.** Every dashboard page has a short tour
(`client/src/lib/tours.js`, keyed by route pattern, most specific wins) shown the first time a person opens
that page, as a non-blocking card (`PageTour.jsx`) that highlights what each step explains (page title,
header buttons, section tabs, a sidebar item or a labelled button; a missing target just shows no
highlight). Each step is read aloud with the browser's own voice (`lib/speech.js`, free, the same approach as
D-113). People can skip, go back, replay (compass button in the header, or "Replay" on the last step), turn the
voice off/on, and stop tours opening by themselves; these are per-browser choices in `localStorage`. Tours
don't auto-open in automated browsers (`navigator.webdriver`) so screenshot and E2E runs aren't covered by
cards; the compass button still works there. Homepage intro: browsers only let a page speak after a "user
activation", so true autoplay is only possible where the browser allows it. The script tries at once,
confirms with the utterance's `start` event, and otherwise pulses "Tap anywhere to hear the intro" and starts
on the first activation event (`pointerup`/`touchend`/`click`/`keydown`, which also covers phones; `touchstart`
and scrolling don't count as activation). It only counts as played once it actually starts.

**D-116: Domains & Hosting resold through ResellerClub.** ResellerClub has a free reseller account, a public
HTTP API for domains, DNS and Single Domain Linux Hosting, and a sandbox (`test.httpapi.com`), so the admin
can resell with no monthly fee (Namecheap stays as a legacy test-only provider). Money flow: the business
pays **the platform** through a normal platform invoice (`invoices.kind = 'domain'`, card via the billing
gateway or bank transfer, D-114); when it is paid, the invoice effect marks the `domain_services` rows `paid`
and job `domains.provision` buys them from the admin's **prepaid ResellerClub balance** with
`invoice-option=NoInvoice` (the reseller keeps the margin between their price and ResellerClub's cost). A
registrar error that mentions funds/balance puts the order in `waiting_funds`: staff get one urgent
notification, the owner is told it's being set up, and `domains.tick` (every 15 min) retries until it goes
through; staff can also "Retry now" after a top-up. Other errors retry 3 times 10 minutes apart and then go to
`failed` for staff. Each workspace gets one registrar customer and one contact per provider (cached in
`workspaces.settings.domains`, with a `:test` suffix in sandbox). New domains use the admin's ResellerClub
nameservers so we can add DNS records (manual records, hosting A records, and the Business Email records via
"Connect business email"). Renewals: `renewDaysBefore` days before expiry an invoice is raised (charged to the
saved card when there is one, else the owner is alerted); once paid, job `domains.renew` renews at
ResellerClub. Prices are per TLD/plan in NGN and USD minor units in settings group `domains`; the feature
flag stops being "coming soon" and the marketing feature page appears only while `domains.selling` is on.
Fields not confirmed from ResellerClub's docs (balance response, hosting details) are read defensively.

**D-117: AI-first support tickets.** New Help tickets are answered first by the platform's own support
assistant: the Site chat bot (Admin → Settings → Maintenance & site), the same one behind Help → Ask a
question, called through the normal `respond()` pipeline (retrieval, guardrails, metering on the platform's
workspace, channel `support`). Job `help.ai_reply` writes the answer as an `author = 'bot'` message with up to
three source links, sets the ticket to "waiting for you" and tells the customer in-app and by email. The
ticket is handed to a person (`handler = 'team'`, `escalated_at`, `escalation_reason`) when the assistant
returns no answer, low confidence or a handoff (asked for a person, upset, abuse, high value), when the AI
call fails, after `help.aiMaxReplies` answers (default 3), for feature requests, when the customer presses
"Talk to a person", or when no assistant is configured. Escalation assigns the least-loaded staff member with
platform role support/admin/owner (`assigned_to`, support role preferred on ties), notifies them in-app
(urgent for high-priority tickets), emails the support address, and posts a "a person will reply" note.
Staff only get emails for tickets that need them. A staff reply takes the ticket over from the AI for good.
`help.aiFirst = false` restores the old all-human flow. Tests swap the model with `setTicketResponder`.

## D-118: Built-in support assistant trained on the help guides

- **Context:** AI-first tickets (D-117) needed a bot picked under Site chat. Most admins hadn't, so every
  ticket went straight to the team and the setting was hard to find.
- **Decision:** when no Site chat bot is picked, the platform creates its own assistant on first use
  (`src/modules/help/assistant.js`): a hidden workspace `system-help-centre` (`settings.system = 'help'`,
  named after the brand, `ai_global_key` forced on so the platform-key trial never cuts it off) with one bot
  and one text source per help guide (document URL `/guide/:slug`, so answers end with "Read more" links).
  A hash of the guides + brand is kept in the workspace settings; a change re-trains it. A ticket that
  arrives while the guides are still being read waits (job re-queued every 20 s, up to ~5 min). The same bot
  backs Help → "Ask a question". A Site chat bot, when picked, still wins.
- **Why:** zero setup, and the guides are already the single source of truth for how the product works.

## D-119: Signed file links carry the signature in the path

- **Context:** generated images and chat attachments (private files, served by `/files/<key>?e=&s=`)
  showed as broken images in production while public files (logos) loaded. CDNs in front of the app,
  Hostinger's included, may drop or ignore query strings on `.png`/`.jpg` requests, so the signature never
  reached the app and it answered 403.
- **Decision:** `signedUrl()` now returns `/files/s/<expiry>-<sig>/<key>`; `parseFilesPath()` reads both
  this and the old query form, so links already handed out keep working. The files route now says why a
  file can't be served (`LINK_EXPIRED`, `FILE_MISSING`, `STORAGE_READ_FAILED`, logged), and the Content
  Studio card shows that reason instead of a broken image.
- Widget: attachments waiting to be sent show a thumbnail (images) or a shortened name, with a remove
  button; the sent message shows the image straight away. Phone pickers name photos with long hashes,
  which used to overflow the chat as text.

## D-120: Art-directed image prompts, reference images and share links

- **Prompts:** every image request is built from (1) a design brief the chat model writes from the
  user's short request (creative-director system prompt, 70–120 words; `content.enhancePrompts`, on by
  default, skipped in Demo Mode), (2) art direction for the chosen design type and style, (3) brand
  colours and the business's country for people and places, and (4) a fixed quality bar (magazine-cover
  finish, sharp detail, accurate hands, no artefacts). Text stays out of the picture (our overlay renders
  it) unless the user puts exact words in quotes; then only those words are rendered.
- **References:** up to 4 uploaded images (PNG/JPG/WebP, 10 MB, this workspace only) plus, optionally, the
  brand-kit logo. Each has a role (show it / it's a logo / style only) stated in the prompt. With
  references the request goes to the OpenAI edits endpoint (multiple `image[]` fields, up to 16 per the
  SDK docs: github.com/openai/openai-node `src/resources/images.ts`); without them, to generations. When the
  logo is in the design it isn't stamped again. Variations reuse the same references.
- **Sharing:** a random `share_token` per image gives a public page `/i/:token` (Open Graph image, social
  buttons, phone share sheet with the file itself for WhatsApp/Instagram status) and `/i/:token/image.png`.
  The owner can turn the link off.

## D-121: Finished, typeset flyers in the logo's colours

- **Context:** a user uploaded a logo and the flyer came out off-brand (default brand-kit colours, not the
  logo's) and not like a professional flyer: no typography, no structure. Their reference flyers are
  typography-led: big stacked headline, cut-out hero, services panel, offer badge, call-to-action burst,
  contact bar with phone/WhatsApp icons, themed props, 2–3 colours.
- **Typeset designs:** presets `flyer`, `ad_creative` and `whatsapp_status` are `designed`: the image model
  sets the type itself (current GPT image models render text well). The art director (chat model) now
  replies `BRIEF:` + `TEXT:` lines (headline, tagline, up to 4 services, offer only if the user gave one,
  call to action, contact details exactly as given; never invented prices, dates or numbers); without a
  chat model we fall back to business name + quoted words + headline + contact line. The user's own
  headline and quoted words are always included. Our sharp text overlay is skipped for those designs
  (the item stores `designed` + `copy`). Setting `content.designedText` turns this off. The demo driver
  can't set type (`rendersText: false`), so demo flyers keep the overlay.
- **Logo palette:** when a logo is in the design (or the brand kit still has the default colours and a
  logo), `logoPalette()` takes its main colours with sharp (ignores transparent and near-white pixels,
  merges near-identical shades) and the prompt builds backgrounds, panels and type from them. The logo
  role also asks the model to match the logo's personality.
- **Logo detection:** uploads that look like logos (transparent background, few flat colours, or "logo"
  in the file name) come back with `kind: 'logo'`, so the Studio pre-selects "Logo" instead of
  "Show it" (which treated logos as product photos).
- **Contact bar:** brand kit `phone` and `location` (fall back to the onboarding profile phone and city);
  Studio switch "Put my contact details on it" (default on for designed presets).
- **Quality:** designed presets use `content.designQuality` (default `high`: small text needs it), with
  `content.imageUsdHigh` for usage reports; admins can lower it.

## D-122: Images are created in the background

- **Context:** a user saw `Unexpected token '<', "<html> <h"... is not valid JSON` after tapping Create
  images. A typeset flyer (D-121: art-director brief, then a high-quality image, sometimes with reference
  images) can take one to two minutes; the hosting proxy gives up on the request sooner and returns its
  own HTML error page, which the SPA tried to parse as JSON.
- **Decision:** the dashboard starts generations, variations and edits with `?background=1`: the route
  runs the quick checks (content policy, image provider, credits) and answers `202 { generation }`;
  job `content.images.generate` (queue `ai`, one attempt so credits are never spent twice, 10 min
  timeout) does the work and records the result in `content_generations`; the SPA checks
  `GET /content/generations/:id` every 2.5–5 s (`runImageJob` in `pages/app/content/common.jsx`).
  Failures keep their code (`PLAN_LIMIT` still opens the upgrade dialog). A generation picked up again
  after a restart, or still running after 12 minutes, is marked failed with a plain message. Without
  `?background=1` the routes still answer synchronously (API callers, tests).
- `api()` no longer crashes on non-JSON replies: proxy error pages and network failures become a
  readable message (`plainError(status)`).

## D-123: Growth Agent on every paid plan, with monthly and yearly limits

- **Context:** the owner wants every paid plan, monthly or yearly, to include the Growth Agent, with limits
  the admin sets. The plan editor didn't show the agent's limits at all, and the plan had no daily cap of
  its own (only the agent's setting and the platform cap).
- **Decision:** two plan limits, each with an optional yearly variant: `growth_prospects` (new prospects a
  month) and `growth_daily_emails` (agent emails a day), plus `growth_prospects_yearly` /
  `growth_daily_emails_yearly`. `effectiveLimits()` folds the `_yearly` value in while the workspace's
  subscription interval is yearly (`limitsForInterval`, `YEARLY_KEYS`); empty yearly = same as monthly.
  0 = not included; an empty monthly box = unlimited / no plan cap, like other limits; a missing key
  (old plans) = not included. The day's cap is the smallest of the agent's setting, `growth.dailyCap`
  and the plan's number (`dailyCapFor`). Start/Resume answers `PLAN_LIMIT` when the plan doesn't include
  it; the Growth page shows the allowance (`planAllowance`, `plan` in `GET /growth`).
- Migration `20270215000001_growth_on_paid_plans` gives every paid plan without prospects (or with a 0
  daily cap) starting numbers (Starter 100/150 prospects, 30/50 emails a day; Growth 500/750, 100/150;
  Pro 2000/3000, 200/300; Agency 5000/7500, 300/500; other paid plans get Starter's). Free stays off
  (it has no business email to send from) but the admin can change that.
- Admin → Plans has a Growth Agent section (monthly and yearly columns); plan cards in the app and on
  /pricing show the agent's numbers for the chosen interval.

## D-124: Facebook & Instagram through one Facebook Login (DMs, posting, comment replies)

- **Context:** Messenger and Instagram DMs had a driver and webhook parsing but no way to connect, and
  businesses asked for auto-posting and AI comment replies.
- **Decision:** one Facebook Login (classic, with the permission list `META_SCOPES` in
  `src/adapters/social/index.js`, or a Facebook Login for Business configuration in
  `messaging.meta.pagesConfigId`) returns a code or user token; we exchange it for a long-lived user
  token, read the Pages (`/me/accounts` with each Page token and its `instagram_business_account`), keep
  them encrypted in an `integrations` row (`meta_pages`) until the person picks one, then store the Page
  token in `social_accounts.token_enc`. Page tokens from a long-lived user token don't expire; a Graph
  error 190 marks the account `error` with a "Reconnect" prompt.
- Connecting a Page subscribes it (`/{page}/subscribed_apps`: messages, messaging_postbacks, feed,
  leadgen) and creates Messenger / Instagram channels through `connectChannel` (external id = Page id /
  Instagram account id, so the existing webhook routing and AI replies work unchanged). Instagram webhook
  fields can only be set in the app dashboard (documented in the admin checklist). A Page can belong to one
  workspace at a time.
- Posts (`social_posts`, job `social.publish`, scheduler `social.tick` every minute): Facebook via
  `/{page}/photos` (image) or `/{page}/feed`; Instagram via container → `status_code` → `media_publish`
  → permalink, re-checked once a minute (up to 6 passes) while the container is `IN_PROGRESS`. Images are
  served as JPEG (Instagram accepts JPEG only) from an unguessable public link `/sm/:token.jpg` built with
  sharp. Instagram posts need an image; captions up to 2,200 characters.
- Comments: page `feed` changes (item comment, verb add) and Instagram `comments` changes are stored once
  in `social_comments` (unique comment id), ignoring our own replies, and job `social.comment` answers
  with `respond()` using the account's assistant. Modes: `public` (reply under the comment), `private`
  (one private reply via `/{page}/messages` with `recipient.comment_id`), `both` (private answer + short
  public note) or `off`. Unsure answers (handoff / no answer) are left for a person.
- Demo Mode: `demoSocialDriver()` (a "Demo Page" with a linked Instagram account), demo channels, and
  "test comment" on demo Pages. Feature flag `messenger_instagram` is no longer coming soon; the
  migration turns on `messaging.providers.messenger|instagram`.

## D-125: HubSpot two-way contact sync over OAuth

- **Context:** HubSpot showed in Integrations as a wish; HubSpot no longer lets anyone create legacy
  private apps (from Oct 2026), so a per-business pasted token isn't an option.
- **Decision:** one platform HubSpot app (settings `integrations.hubspot.clientId`, secret
  `integrations.hubspot.clientSecret`, admin Settings → Integrations). Businesses connect through
  `/oauth/hubspot` (state HMAC-signed, 15 minutes, owner/admin only); tokens (30-minute access + refresh)
  are kept encrypted in an `integrations` row (`provider = 'hubspot'`) and refreshed when under a minute
  is left. Adapter `src/adapters/crm/hubspot.js` with a demo driver; the API version (`2026-09`, date
  versioned `/crm/objects/<version>/contacts`) and bases are settings.
- Sync (job `integrations.hubspot.sync`, scheduler `integrations.hubspot.tick` every 5 minutes enqueuing
  connections older than `syncEvery`): **pull** = contact search on `lastmodifieddate > lastPullAt`
  (20 pages of 100 per run); matched by email then phone, new ones created with source `hubspot` (no lead
  notifications), existing ones only get empty fields filled. **Push** = our contacts with an email changed
  since `lastPushAt` (1000 per run) → batch upsert by email. Direction both / pull / push.
- Echoes are harmless: a pushed contact comes back as an unchanged match, so the loop settles.
- Auth failures (401, `invalid_grant`) set `status = error` with "Connect it again"; the tick keeps
  retrying errored rows.

## D-126: Email without a platform email service

- **Context:** with no sending/receiving service connected in Admin → Business Email, choosing the Business
  inbox or forwarding ended in a dead-end error, although two paths work without one.
- **Decision:** the refusal now points to them (`cta: ['use_mailbox']`, one-click buttons in the wizard):
  "Use my mailbox provider" + connect the mailbox over SMTP/IMAP (D-104), or, for forwarding, Cloudflare
  Email Routing. Forward + Cloudflare is accepted without a service: the domain is forward-only
  (`sending_provider` null, no DKIM/return-path records, ready once the Cloudflare MX/SPF pass). When a
  service is connected nothing changes: the existing flow registers the domain as before.

## D-127: SMS through the platform's Termii account

- **Context:** businesses had to open their own SMS account, fund it, get a sender ID approved and paste
  an API key before sending a single text. WhatsApp already has a platform-held option (D-085).
- **Decision:** provider `platform_sms`: one platform Termii account (settings `messaging.platformSms`,
  secret `messaging.platformSms.apiKey`). A business connects with one click; texts go out under the
  platform sender name, or the business's own name once Termii approves it (`termiiSenders` request +
  status list; job `messaging.platformSms.senders` every 30 minutes; `channels.config.sender`).
- Paid from plan credits: new limit `sms_messages` (monthly, plan editor "SMS through us / mo"; empty
  falls back to the admin `monthlyCap`, 0 = not included). One count per 160-character page in the send
  job (`assertSmsQuota` / `countSmsSend`) and for receptionist owner alerts. At the cap sends fail
  permanently and owners get one notice a month.
- Outbound only: customers can't reply to an alphanumeric sender. Own-provider SMS stays available for
  two-way. Test mode (Demo Mode) uses the mock driver and approves names on the next check.

## D-128: Voicebip for Nigerian AI phone lines (platform account or the business's own)

- **Context:** Nigerian +234 numbers that an AI can answer and dial out from are hard to get. Voicebip
  (Temlio Communications) sells geographic and mobile virtual numbers with a "bring your own model" mode:
  it does speech-to-text and text-to-speech and POSTs every caller turn to a webhook that answers with text.
  Source of truth: the official Go SDK (`github.com/voicebip/voicebip-go`, generated from their OpenAPI);
  the npm SDK isn't published and the docs site isn't reachable from our build environment.
- **Decision:** a fourth voice provider `voicebip` (`src/adapters/voice/voicebip.js`, dialect `byom`). Each
  number gets its own BYOM agent whose `webhook_url` is `/voice/byom/:number`; screening requests get our
  greeting (or a transfer / spoken-message mode, like `/voice/incoming`), turns go through `ivrTurn()`, and
  `call.completed` events finish the call. Webhooks are verified with HMAC-SHA256 over
  `{timestamp}.{raw body}` (±300 s, previous-secret header accepted during rotations).
- **Two ways to use it, like AI keys:** the platform's account (Admin → Voice; plan limits `phone_numbers`
  and `voice_minutes` apply), or the business's own account: they paste only their API key, we create
  the signing secret through `POST /v1/workspace/signing-secret/rotate` and keep both encrypted in
  `integrations` (provider `voicebip`). Their lines have `phone_numbers.own_account = true`: no line limit,
  `cost_price` 0, and their minutes are left out of `voiceMinutesUsed`. Admin switch
  `voice.voicebip.allowOwnAccount`. Every driver lookup for an existing number goes through
  `numberDriver(number)`.
- **Limits:** Voicebip has no call recording, so voicemail becomes a spoken message the AI takes down; the
  admin Test creates a platform signing secret when none is saved. Billing-outreach and payment calls stay
  on Telnyx/Signals/Twilio.

## D-129: Cost guards for AI phone calls, and the Voicebip live test

- **Context:** every answered minute (₦50 on Voicebip) and every AI turn costs money, and at full use
  the Pro and Agency plans would cost more in calls than they bring in.
- **Decision:** platform settings `voice.costGuards`, applied to every provider's speech-turn calls:
  - `maxCallMinutes` (default 10): `ivrTurn()` wraps up and hangs up once the call is longer.
  - `callsPerCallerPerHour` (default 6) plus the business's own `receptionist.blockedNumbers`:
    `screenCaller()` (`receptionist/guards.js`) drops those calls before anything is spoken. On Voicebip
    the screening reply rejects the call, so it isn't billed. Dropped calls are logged as `spam` with no
    text-back and no analysis.
  - `replyMaxTokens` (default 160) and a phone line in the system prompt ("one or two short sentences")
    for `channel: 'voice'`; optional cheaper `voiceModel` per AI provider.
- Post-call AI analysis now runs only when the caller actually spoke (rings and hang-ups use the
  heuristic), saving one model call per missed call.
- Text-back stays on SMS: a first WhatsApp message to a caller needs an approved template and Meta's
  per-message fee, which isn't cheaper than an SMS page in Nigeria.
- Live test: admin **Check webhook** posts a request signed with the platform secret to
  `/voice/byom-check` through the public `APP_URL`, and the Voicebip card lists the last 25 webhook
  requests (in memory) with status and reply time. Voicebip turns also accept the caller's words from
  `messages[]` when `transcription` is missing.

## D-130: A separate minute allowance for Nigerian lines

- **Context:** a minute on a Nigerian platform line costs ~₦50 (Voicebip), far more than elsewhere. With
  one shared `voice_minutes` allowance, fully used Pro and Agency plans would lose money.
- **Decision:** new monthly plan limit `voice_minutes_ng` ("Nigerian line minutes"). When a plan sets it,
  minutes on platform lines with `country = 'NG'` count against it and not against `voice_minutes`
  (`voiceSplit`, `voiceMinutesUsed(..., { scope })`, `voiceAllowance(ws, { number })`). Empty = shared,
  as before. Lines on the business's own provider account never count.
- Defaults (seeds, and a migration for existing plans with phone lines): Growth 150, Pro 400, Agency 1,000.
  At ₦50/min plus ₦5,000 per line that is at most ₦12.5k / ₦35k / ₦100k of the ₦35k / ₦75k / ₦150k
  prices. Voice top-ups also add to the Nigerian allowance.
- Pay-as-you-go: setting `billing.overage.voiceMinuteNg` (default ₦100/min), billed as its own invoice
  line. When minutes run out without pay-as-you-go, the AI takes a spoken message.
- The usage count for `phone_numbers` now also leaves out own-account lines (it already did for the
  limit check).

## D-131: Owner alerts by text, then a call

- **Context:** the problems that quietly lose a business customers (allowance used up so the AI stops,
  an own AI key or WhatsApp token that expired, a customer waiting for a person) only showed in the
  dashboard and email, which owners in Nigeria often don't watch. Calls cost money (~₦50 each), so they
  must be rare and useful.
- **Decision:** reuse the billing outreach line (D-079: platform WhatsApp/SMS sender, Telnyx/Signals/
  Twilio calls, the owner's verified phone, quiet hours, the `billing_outreach` log) with new reasons in
  `src/modules/billing/owner-alerts.js`:
  - `usage_warning` (text at `warnAt`%), `usage_exhausted` (text, then a call after
    `callAfterMinutes` if still used up). Checked by job `owner.alerts.usage`, queued by `noteUsage()`
    (throttled to once per business per 10 minutes) after platform AI replies, calls and platform SMS.
    Only allowances that stop something: platform AI messages (not when the business has its own key),
    voice and Nigerian minutes (not with pay-as-you-go), platform SMS.
  - `connection_broken` (text, then a call): `markKeyInvalid()`, own-key credit errors in `respond()`,
    permanent auth-type send failures in `messaging.send`, and `owner.alerts.voicebip` (every 6 h: own
    Voicebip key rejected or balance below `voicebipLowBalance`). One issue per connection per day.
  - `customer_waiting`: listener on `conversation.handoff` (not `offline`) queues
    `owner.alerts.waiting` after `waitingMinutes`; it calls only if no agent replied and the
    assistant's business hours (when set) say open. Never deferred: skipped in quiet hours.
- Every call re-checks the problem first (`stillBroken`), is placed once per problem, respects quiet
  hours, a per-business `maxCallsPerDay` and the owner's switches (`usageCalls`, `connectionCalls`,
  `waitingCalls` in `users.billing_alerts`). The call is short: press 1 / "text me" sends the fix link
  (`fix_link`) and hangs up; press 2 repeats; "stop calling" turns that kind of call off. Unanswered
  calls fall back to a text.
- Settings `billingOutreach.ownerAlerts`; Admin → Billing → Reminders & calls → Owner alerts.

## D-132: Bounces and automatic replies are recognised; the Growth Agent follows suggested addresses

- **Context:** bounce messages ("Mail Delivery Subsystem", "Undelivered Mail Returned to Sender") and
  automatic replies ("Thank you for your interest … please email reservations@…") landed in the inbox as
  customers waiting for the team, paused the AI, and the Growth Agent either stopped or treated them as a
  reply. The address the auto-reply suggested was lost.
- **Decision:** `src/modules/email/classify.js` (`classifyInbound`, pure, no AI cost) labels every received
  email `bounce`, `auto_reply` or `human` from headers (multipart/report, Auto-Submitted, X-Autoreply,
  mailer-daemon/postmaster senders) and wording (only for short texts, so a real reply that says "thanks"
  is not mistaken). Bounces yield the failed addresses (delivery-status report, Postfix `<x>:` lines,
  Gmail "wasn't delivered to"); auto-replies yield up to 3 suggested addresses.
- `receiveEmail()`: machines' emails stay in the mailbox thread but are not mirrored to the unified inbox,
  create no contact, get no AI reply or notification. A bounce suppresses the failed addresses, marks our
  recent outgoing emails to them `bounced` and emits `email.bounced`.
- Growth Agent: `tryAlternate()` switches a prospect (qualified/contacting only) to another address and
  sends the first email again: after an auto-reply, only an address on the same company's domain; after a
  bounce, the next address found on their website (`signals.emails`, saved at qualify). Never a suppressed,
  role-blocked or already tried address, at most 3 tries; else the prospect becomes `bounced`. The
  prospect row shows what happened (`signals.redirect`).
- Outreach copy: the template and AI brief now open with a concrete moment for that kind of business
  ("it's 9pm and someone messages … about a table for Saturday"), frame it as an opportunity they'd hate
  to miss, end with a low-effort "see it working in a few minutes" link, and never invent numbers.
  Subject "An idea for {business}".

## D-133: Products appear as cards with Add to cart / Buy now; new products are known at once

- **Context:** the assistant described products in text and only knew a new product after the knowledge
  base re-indexed, so customers on WhatsApp could not buy straight from the chat.
- **Decision:** `productCardsFor()` (commerce `chat.js`) matches products named in the question or in the
  AI's answer (`catalog.productsNamedIn`, whole names of 4+ characters) plus a search when the message
  sounds like shopping. On WhatsApp (Meta, 360dialog, Gupshup, demo), Messenger, Instagram and Telegram
  each product is sent as its own card after the answer (image header + `[Add to cart] [Buy now]`, or
  "Choose options" / "Notify me"); at most 4 per reply. Other providers (Twilio, SMS) get the numbered
  list and buttons as before (`cardCapable()` in `messaging/outbound.js`). `shop:buy` adds to cart and
  opens checkout in one tap.
- Live product facts: `registerContextProvider(liveProductContext)` puts current price, stock and options
  of matching products into every prompt (`live:products`), so a product added a minute ago is answered
  correctly without waiting for re-embedding. No extra AI call; one indexed query.

## D-134: Google Business Profile: reviews in, AI replies out, posts and hours

- **Context:** competitors (Birdeye, Thryv) manage Google reviews from their dashboard; we only linked
  customers to the Google review page.
- **Decision:** adapter `src/adapters/gbp/` (OAuth with scope `business.manage`, Account Management +
  Business Information v1 for locations and hours, the v4 API for reviews, replies and local posts; a demo
  driver in Demo Mode). `src/modules/reviews/google.js` connects one location per workspace
  (`integrations` provider `google_business`), imports reviews every `syncEvery` minutes (job
  `reviews.google.tick` → `reviews.google.sync`), drafts a reply with `draftReply()` and posts it
  automatically for ratings ≥ `autoReplyMin` (default 4); lower ratings wait for the owner (notification
  `review_new`) who posts the edited draft with one tap. Owners can publish an update (local post) and
  change opening hours (overnight periods close the next day).
- Reviews keep Google's id (`reviews.external_id`, unique per workspace+source) and the posted reply.
- The platform needs Google's Business Profile API access approval and the redirect URI
  `/oauth/google/business`; the admin enters the Google client once (Admin → Settings → Integrations,
  shared with Calendar).

## D-135: AI search visibility check (and the Growth Agent's opener)

- **Context:** more customers ask AI assistants "best salon in Ikeja?"; businesses can't see whether
  they're named. It's also a strong, honest hook for outreach.
- **Decision:** `src/modules/toolkit/visibility.js`: a check asks the workspace's chat model
  `toolkit.visibility.questions` (default 3) local questions with a short numbered-list prompt
  (`maxTokens` 300, metered through `aiText`), reads the business names from each answer, finds the
  business (name or website), tallies the competitors named instead, scores 0–100 (named = 1, lower in
  the list a little less) and lists fixes (Google profile, reviews, website wording/FAQ/structured data,
  consistent listings, learn from the top competitor). Runs as job `toolkit.visibility.check`; the page
  polls. Capped at `monthlyChecks` (default 4) per workspace per 30 days. This measures what the model
  knows (like ChatGPT without browsing), which is what the page says.
- Without AI (Demo Mode) answers are simulated and the check is marked `demo`.
- Growth Agent: when a prospect qualifies (city known, not manual, `growth.visibilityBait`), `lightCheck`
  asks one real question and stores `signals.aiVisibility`. The first email opens with it ("I asked an AI
  assistant … it suggested X and Y, but not you"). Never simulated: no AI, no hook. One short AI call per
  qualified prospect.

## D-136: Monthly "what we earned you" report

- **Decision:** `src/modules/analytics/earnings.js` computes last month (UTC month bounds): money in
  through the AI (paid orders with a conversation + booking deposits), all revenue, customers served,
  AI-handled rate, after-hours conversations (20:00–07:59 workspace time), leads, bookings from chats,
  calls answered by the AI, reviews answered, hours saved (AI replies × `minutesPerReply` + calls ×
  `minutesPerCall`) and what the plan cost (paid invoices), with the multiple. Stored in
  `earnings_reports` (one row per workspace per month).
- Job `analytics.earnings` (hourly) sends it from the 1st at 09:00 workspace time (until the 3rd): email
  `monthly_earnings` to owners/admins and one short text to the owner through billing outreach (reason
  `monthly_report`, WhatsApp template params `workspace, month, summary, url`, quiet hours respected,
  sent once). Months with no activity are stored but not sent. Owners turn it off in Analytics
  (`settings.analytics.monthlyReport`). Dashboard: "What your AI front desk earned you" card on
  Analytics (this month so far + past months).

## D-137: Product cards that always arrive, and "what do you sell?"

- **Problem:** in a live WhatsApp test the AI named a product and said "tap Add to cart", but no card
  arrived, and "What product do you have?" got "I'm not sure". Cards were sent fire-and-forget: a
  provider that refused the photo (WebP/HEIC/large PNG, or accepted then failed it) dropped the card
  silently, and a general question names no product, so neither cards nor live facts were found.
- **Card photos:** cards link to `/pc/<product>.<version>.<sig>.jpg` (`commerce/card-image.js`): the first
  photo converted with sharp to a JPEG ≤ 1024 px, HMAC-signed, version = hash of the photo so a new photo
  gets a new link. Cached in memory for an hour. The widget keeps the original photo.
- **Fallbacks:** each card is tried as photo + buttons → buttons only → text with "Reply 1 for …"
  (`cardAttempts`). Each card is stored as a bot message (`payload.productCard`, with its ticks and
  error), so the inbox shows it. A card the provider later reports `failed` is re-sent in the next simpler
  form (job `messaging.card.retry`). `numberedChoice` skips stored cards that have no numbered options.
- **General questions:** `RE.browse` ("what products do you have", "what do you sell", "send your menu /
  price list / catalogue") shows `catalog.topProducts()` as cards (most asked about, in stock first), and
  `liveProductContext` gives the AI a catalogue overview (up to 15 names and prices + "and N more") when
  a shopping or browsing question names no product. One small query; no extra AI calls.
- **Gupshup (the live failure):** Gupshup's quick reply takes the body in `content.text` for every
  content type; `caption` is the footer. Image cards were sent with the body in `caption` and no `text`:
  Gupshup answered "submitted" and WhatsApp never delivered them. `gupshupMessage` now puts the body in
  `text` (docs: Gupshup API reference, "Quick Replies").
- **Speed:** WhatsApp downloads a card's photo while delivering it, so a slow first conversion delayed
  the card. Photos are now rendered once per photo version (≤ 800 px, quality 78) and kept on local disk
  (`card-images/`, a rebuildable cache) and in memory: on `product.created|updated` (job
  `commerce.card_image`), and while the text answer is being sent (`warmCardImages`, waited for at most
  4 s before the cards go out). Concurrent requests share one render.

## D-138: VTpass authentication, error handling and airtime recipient

- **Authentication:** VTpass offers "Basic" (VTpass email + password), "API Keys" and "All" (either). We use
  API keys only (`api-key` + `public-key` on GET, `api-key` + `secret-key` on POST, per VTpass's
  Authentication page) and never ask for the VTpass password. "Basic" alone therefore always fails with
  401/087. "All" is fine: our requests still use the keys; it only means VTpass would _also_ accept the
  account's email + password, which already open the VTpass dashboard anyway.
- **Connect errors:** a 401/087 on the balance check makes one extra balance call against the other
  environment. If that works, the message says the keys are sandbox (or live) keys. Otherwise it lists
  the steps: authentication type "API Keys"/"All", regenerate the public/secret pair (shown once;
  regenerating voids the old pair), paste all three. The SPA keeps the message on screen and shows
  `lastError` for a connected account.
- **Response codes:** per VTpass's "Response Codes" page, only the codes that mean "not processed" are
  failed (`FAILED_CODES`, plus `000` with status failed/reversed). Anything unexpected is pending and
  re-queried, so a line is never marked failed (and re-sent by the team) when it may have gone through.
  A 4xx from `/pay` is a refusal: the line fails at once, and a 401 saves `last_error` on the integration.
- **Airtime recipient:** VTpass airtime tops up the number in `phone`. We now send the number the
  customer entered there, not the buyer's chat phone.
- **Live refusals that aren't 401:** live VTpass can answer `/balance` with HTTP 200 and a refusal code
  (023 API access not enabled for a live account, 027 server IP not whitelisted). Connect now shows
  VTpass's own reason and code ("… (VTpass code 023)"), with what to ask VTpass support, instead of a
  generic "didn't accept these keys".
- **Voicebip agent fields (D-128 follow-up):** live Voicebip refused `POST /v1/agents` with `400 json: unknown field
"greeting_text"`, although the Go SDK lists that field. `createAgent()` now drops any optional field the
  API calls unknown and retries (required: display_name, ai_provider, webhook_url). Inbound greetings come
  from our webhook anyway, so only the outbound opening line is lost on such accounts.
- **BYOM model (D-128 follow-up):** live Voicebip then answered `400 unsupported model "" for provider
"byom"`, although its docs say `ai_model` is ignored for byom, and its `GET /v1/ai/models` catalogue
  lists no byom model. `createAgent()` now: (1) tries the admin's pinned model
  (`voice.voicebip.aiModel`) and any catalogue byom model; (2) otherwise creates the agent on Voicebip's
  default hosted AI and immediately `PATCH`es it to `ai_provider: byom` + our webhook (the documented
  switch). If the switch fails, the agent is deleted and the error asks Voicebip support to enable BYOM.

## D-139: Branded invoice PDF; platform low balance hidden from businesses

- **Invoice PDF** (`billing/pdf.js`): embeds Inter (the core PDF fonts lack ₦, which showed as "¦"),
  draws the platform logo (Admin → Settings → Branding; only our own stored `/files/public/...` files are
  read, converted to PNG with sharp), the primary colour (top band, table header, totals), a status pill
  (Paid / Payment due / Overdue), billed-to / from / details columns, an amount summary, "how to pay"
  link for open invoices or "paid by … · reference" for paid ones, and a footer on every page. The hosted
  invoice page shows the logo too.
- **Platform voice account out of money** (`receptionist/numbers.js` `lowBalance`): when a line on the
  platform's provider account fails for low balance (HTTP 402 or balance wording), the business sees
  "Phone lines are briefly unavailable…" (503 `LINES_UNAVAILABLE`) and platform owners/admins get an
  in-app + email alert to top up (at most once an hour per provider). Businesses on their own provider
  account still see the provider's real balance message.
- **Order receipts** share the same layout (`src/lib/brandedPdf.js`: `brandedPdf`, `logoFromKey`,
  `logoFromUrl`), branded as the business: Brand Kit logo, first brand colour, phone and location, plus the
  payment reference and the order tracking link.

## D-140: Chat ratings (CSAT) asked when a chat ends; proactive website popups

- **Ratings** (`src/modules/widget/csat.js`): the website widget shows an inline "How did we do?" card
  once the chat has ended, meaning it was closed (by the team or auto-close), or the visitor wrote at least 2
  messages and has been quiet for 3 minutes after our last reply (`askRating`, returned by `/session` and
  `/messages`). The card is off with widget setting `ratingAuto` (or `rating`). Ratings of 3 or less ask
  for an optional comment. On WhatsApp, Messenger, Instagram and Telegram a closed chat gets one text,
  "Reply with a number from 1 to 5" (job `csat.ask`, 60 s after `conversation.closed`, only inside the
  23-hour reply window so it costs nothing on WhatsApp). SMS only asks with Settings → Inbox `csatSms`,
  because every text costs money, and passes `canContact()` first. A 1–5 reply (`parseRating`: "4",
  "4/5", "4 stars", "⭐⭐⭐⭐") within 24 h is recorded, thanked, and the chat closed again, with no AI reply
  (`ratingReply` in the inbound pipeline). Ratings of 1–2 notify owners/admins and the assigned teammate
  (notification `low_rating`).
- **Score**: Analytics `overview.satisfaction` (`csat()`) gives the share of 4–5 star ratings for chats
  started in the period, split by AI-only vs chats where a person replied, a 1–5 spread, the latest low
  ratings and chats started from popups. Ratings show in the inbox list and thread.
- **Popups** (`src/modules/widget/popups.js`, widget `armPopups`): up to 5 rules per widget. Each has a
  message (≤200 chars), a trigger (seconds on page, scroll %, or exit intent on desktop), pages ("contains"
  filters, comma separated) and repeat (once per visit via sessionStorage, or once per visitor). Only one
  popup shows per page view, never while the chat is open or already in use. A click opens the chat with
  the message. The server adds it as the first bot message (`startSession({ popup })`, `conversations.popup_id`)
  so the team sees what was offered. Counters `widget_popup_stats` (shown/clicked/chats per day) are shown
  in the editor's Popups tab. Evaluation is client-side, so SPA route changes are checked when a trigger fires.

## D-141: Photos for the AI assistant and teammates in the chat widget

- One photo pipeline for people and assistants: `storeAvatar()` in `src/lib/avatar.js` (square 256 px WebP,
  EXIF stripped, public file so links never expire) is used by `/api/auth/avatar` (your own photo),
  `POST|DELETE /api/w/:ws/members/:userId/avatar` (owners/admins set a teammate's photo; admins can't
  change an owner's or admin's) and `POST|DELETE /api/w/:ws/bots/:botId/widget/avatar` (assistant photo,
  saved straight away, separately from other unsaved editor changes).
- `widget.avatarUrl` also accepts our own `/files/public/...` paths; the widget prefixes the origin it was
  loaded from (`abs()`), so they work on www/agency domains too.
- Agent replies carry `agentAvatar`: the teammate's current photo, looked up when messages are listed, so
  a new photo also shows on earlier replies. The widget shows it next to the teammate's name, and once a
  teammate has taken over (bot paused) the header shows their name and photo instead of the assistant's.

## D-142: Comment to DM (Facebook and Instagram)

- Rules in `comment_triggers` (`src/modules/social/triggers.js`, max 50 per workspace): keywords with match
  `contains` (word match after normalising), `exact` or `any`, network all/facebook/instagram, optional Page
  and optional single post (`postIdFrom` accepts a post link or ID). Most specific wins: post rule → Page
  rule → global rule, `any` last.
- `recordComment` looks for a rule first and works even when AI comment replies are off. A match sends one
  Meta private reply (`POST /{page}/messages` with `recipient.comment_id`, the only DM Meta allows to a
  commenter: one per comment, within 7 days), then the optional public reply. The same person + rule is
  messaged at most once per 7 days (`alreadySent`). Their reply opens a normal Messenger/Instagram chat
  the AI continues. Counters matched/sent/failed per rule; `social_comments.trigger_id` links comments.
- SPA: Content → Social → "Comment to DM" tab (presets, rule dialog, "Try a comment" preview).

## D-143: Chat forms (WhatsApp Flows + hosted page) and the WhatsApp catalogue

- **Forms** (`src/modules/forms/`): up to 20 per workspace, up to 10 questions (text, long, email, phone,
  number, choice, date). On WhatsApp numbers connected directly to Meta (provider `meta`, plus `demo`) a
  form goes out as a **WhatsApp Flow**: Flow JSON (`flowJson`, version from `messaging.meta.flowJsonVersion`,
  default 7.3) is created and published on the number's WABA the first time it's sent and again after an
  edit (hash per channel in `chat_forms.flows`). If Meta refuses it, that version is remembered and a link
  is sent instead. Flow token `form:<publicId>`; the `nfm_reply` comes back through `handleFlowReply`.
- Every other channel gets the hosted page `/wf/:token` (EJS, no JS). Links sent in a chat carry
  `?c=<conversation>&s=<HMAC>` so the answers land in that conversation; a forged signature still stores the
  answers, just without a chat. Honeypot + rate limit.
- Forms go out when a customer message mentions a keyword (`offerForm`, before the AI, once per chat per
  24 h) or from the inbox ("Send a form" in the composer). Answers: stored in `chat_form_submissions`,
  fill empty contact name/email/phone, add the form's tag, post a summary + thank-you in the chat, notify
  (`form_submitted`) and emit `form.submitted` (webhook event).
- **Catalogue** (`src/modules/commerce/wa-catalog.js`): we don't call Meta's catalogue API (needs extra
  app permissions). Instead `/s/:slug/catalog.csv` is a Meta data feed (products with a photo; retailer id
  = SKU or product public id) the business adds once as a daily scheduled feed in Commerce Manager, then
  links the catalogue to the number and pastes the catalogue ID on the channel (`channels.config.catalogId`).
  Product answers then go as WhatsApp `product` / `product_list` messages (`sendCatalog` in outbound, cards
  as the fallback when WhatsApp refuses). A cart sent from WhatsApp (`order` message) replaces the chat cart
  (`orderFromWhatsApp`) and the customer gets the checkout link straight away. Providers: meta, dialog360,
  gupshup_partner, demo.

## D-144: Custom AI actions (live lookups from the business's own systems)

- `ai_actions` (`src/modules/ai/actions.js`, max 20): an HTTPS endpoint the assistant may call, with a plain
  description, declared params (sent as GET query or JSON body), `{param}` / `{contact.phone|email|name}`
  placeholders in the URL, and an optional secret header (encrypted, in `ENCRYPTED_COLUMNS`). Calls use
  `safeFetch` (SSRF), 8 s timeout, 64 KB limit, and never throw: errors go back to the model as
  `{error}` so it can say it couldn't check. Each call is logged in `ai_action_runs`.
- `respond()` passes the actions as tools to OpenAI/Anthropic drivers (`tools`, `toolCalls`,
  `toolFollowUp`), up to 2 rounds; usage is summed. The demo driver picks an action when the question shares
  ≥2 words with it, so Demo Mode shows the flow. A reply that used an action isn't logged as unanswered.
- SPA: Assistant → Actions tab (templates, test, history).

## D-145: Google reviews without the Business Profile API (Places API)

- Business Profile API access needs Google's approval; many businesses also aren't verified owners. The
  Places API (New) needs only an API key: `src/adapters/places/` (`places:searchText`, `places/{id}` with a
  field mask; demo driver). Key: `integrations.googlePlaces.apiKey`, falling back to the Growth Agent's
  Google key.
- `src/modules/reviews/places.js`: the business searches and picks its place; we import the newest reviews
  (Google returns at most 5) every `syncHours` (job `reviews.places.tick` hourly → `reviews.places.sync`),
  draft AI replies, alert on ≤3 stars and fill the review-request Google link (write-review URL). Replies
  can't be posted through Places, so these reviews show "Reply on Google". Disabled automatically while a
  Business Profile is connected (the better source).

## D-146: Show the server's real outgoing IP when VTpass says "IP not whitelisted"

- VTpass code 027 is often reported after the business already whitelisted its website's IP: on shared
  hosting the outgoing IP can differ from the site's IP, and requests may leave over IPv6. `outgoingIps()`
  (`src/lib/egress.js`, ipify over `providerFetch`, cached 10 min) is asked only when VTpass answers 027,
  and the connect error names the IPv4/IPv6 address(es) VTpass saw plus the mode (live/sandbox, which VTpass
  whitelists separately).

## D-147: VTpass calls go out over IPv4 only

Hostinger shared hosting has both an IPv4 (the website's 195.35.39.81) and an outgoing IPv6 address, and
Node's `fetch` uses IPv6 when the provider has an AAAA record. VTpass whitelists one IPv4 address, so it saw
the IPv6 address and answered 027 even after approving the IPv4. `providerFetch(url, { ipv4: true })` now
sends through `ipv4Fetch()` (node:https with `family: 4`; tests that swap the transport are unaffected), and
the VTpass driver uses it for every call. The 027 message names only the IPv4 address.

## D-148: Image receipt for utility deliveries

When a utility line (airtime, data, electricity, TV) is delivered, `deliverItem()` attaches a branded JPEG
receipt to the chat message (`commerce/utility-receipt.js`: `receiptImage`, `receiptFileFor`). It uses the
Brand Kit's first colour, logo, phone and location; shows the amount, the token or PIN (grouped in fours),
the account number, plan, units, order number, provider reference and date in the workspace time zone.
Rendered with sharp and the bundled Inter fonts (no external service, no cost), stored as a workspace file
(`purpose = 'receipt'`) and sent as an image with the delivery text as its caption on web chat, WhatsApp,
Telegram, Messenger and Instagram. SMS and email get the text only (email keeps the order link and PDF).
The order page and the PDF receipt stay for anyone who wants them. A rendering failure is logged and the
text message still goes.

## D-149: Connect mailboxes from any host without DNS changes

Many businesses already have email at their web host (cPanel hosts such as WhoGoHost, Truehost, Qservers,
Web4Africa), at Namecheap Private Email or elsewhere. The mailbox option now has three providers with
`keepDns: true` (`namecheap`, `cpanel`, `other` in `email/mailboxes.js`, `keepsDns(d)`): they ask for no DNS
records (`desiredRecords` returns none) and skip the DNS step. A successful IMAP/SMTP login in
`connectMailbox` proves the domain is the business's, so it sets `ownership_verified_at`, `dns_ok_at` and
makes the domain active. Server presets come from `serversFor(key, domain)` (`cpanel` → `mail.<domain>`,
993/465; `other` → typed by the user). `detectMailbox(d)` reads the domain's MX (route
`GET /email/domains/:id/mailbox-detect`) and preselects the provider: known MX patterns map to Namecheap,
Titan, Hostinger, Zoho, Google, Microsoft; anything else is treated as a cPanel host. TLS certificate
mismatches (common on shared hosting) are classified as `cert` with a plain-words fix (use the host's server
name from cPanel → Connect Devices). We never relax certificate checks.

## D-150: Connected mailbox fixes (empty inbox, check now, unified inbox)

- A mailbox connected while its inbox was empty stored `last_uid = 0`, which the IMAP adapter treated as "new
  connection" and re-baselined, so the first email ever received was skipped. "New" is now decided by the
  stored `uid_validity` only (connecting always stores it).
- `POST /email/addresses/:addressId/mailbox/check` polls one connection now and returns
  `{ received, error }`; the SPA shows it as **Check now** next to each connected mailbox (Email → Settings
  and the setup page), so a login/server problem is visible instead of silent.
- Opening the unified Inbox (`/inbox/conversations`) also calls `checkMailboxesSoon()`, like the webmail,
  because shared hosting can sleep the process and delay the one-minute poll.
- Spam on connected mailboxes: mail read over IMAP already passed the business's own host filter, so its
  numeric score no longer decides (cPanel/Exim writes `X-Spam-Score` in tenths, "25" = 2.5, which tripped
  our threshold of 5). It goes to Spam only when the host flagged it (`X-Spam-Flag: YES` /
  `X-Spam-Status: Yes`, `spamFlagOf()` in `adapters/mail/inbound.js`), or on our own wording and DMARC checks.
  `spamScoreOf()` now prefers `X-Spam-Status score=` and divides cPanel's tenths.

## D-151: Growth Agent phones, Contacts and self-employed categories

- The agent reads phone and WhatsApp numbers from business websites (`pickPhones()`: `tel:` and `wa.me`
  links first, then visible text; at most 5, de-duplicated by the last 9 digits). The first is stored on
  `growth_prospects.phone`, the rest in `signals.phones`. Phones are for the business to call or message
  by hand: the agent never sends cold SMS/WhatsApp (consent rules, and carriers/Meta block it).
- Setting `addToContacts` (default on) saves qualified prospects, and businesses that have a phone but no
  email, to Contacts (`upsertGrowthContact`: match by email, then `phone_e164`; lifecycle `lead`, source
  `growth_agent`, tag "Growth prospect"). No consents are recorded and `lead.captured` is not emitted, so
  campaigns and speed-to-lead calls don't touch them.
- Fixed `markResponded`, which wrote a non-existent `contacts.phone` column; it now fills `phone_e164`.
- Add contacts takes phones and files: `parseContacts` detects a header row (CSV/TSV/semicolon, quoted
  fields) and maps name/first/last/email/phone/website/company columns; plain lines may hold an email and/or
  a phone. Phone-only rows go to Contacts only. Up to 1,000 rows per request (`MAX_ADD`); the SPA reads the
  file in the browser (CSV/TSV/TXT, under 450 KB; Excel files get a "Save as CSV" tip).
- We do not scrape private individuals (NDPR, spam-trap and blacklist risk). "Individuals" is covered by
  self-employed professional categories found in public business listings (OSM tags): `health_pro`,
  `creative`, `tailor`, `tutor`, `trades`, `it`, and the wider salon/professional labels.

## D-152: Growth Agent writes about what the business sells

- The agent was built around the platform's own pitch (missed enquiries, live chat, "it's 9pm and someone
  messages you"), so a business selling utilities got emails about chat. Emails now take one of two angles
  (`pitchOf()` in `growth/business.js`): `engagement` for the platform's house workspace or an offer about
  chat/AI assistants/answering customers, `offer` for everyone else.
- `offer` emails (AI and templates, first emails and follow-ups after interest) talk only about the business's own
  offer. The AI gets `businessContext()`: profile, products and services with prices, and up to three
  knowledge-base passages matched to the offer and the recipient's kind of business (to their question, for
  replies). Facts are cached for 10 minutes per workspace. Without AI, the templates use the offer text and
  product names.
- Missing live chat or online booking only raise the fit score, and the "an AI assistant didn't name you" check
  only runs, for `engagement` agents.

## D-153: Connected mailboxes ride out network blips

- A single dropped connection (`read ECONNRESET` from imap.hostinger.com) marked the mailbox broken and emailed
  the owner "We can't read …", although the next check a minute later worked. Resets, timeouts and refused
  connections are normal on shared hosting (restarts, the mail host's connection limits).
- The IMAP connector now tries a failed connection once more after 2 s, and resolves the mail server IPv4
  first (D-147: shared hosts often have no working IPv6 route out).
- `pollConnection` records `email_mailbox_connections.failing_since`. Network-type failures (`kind`
  `unreachable`) are logged and retried quietly; the mailbox only turns `error` and the owner is told once
  they have lasted `MAILBOX_GRACE_MS` (30 minutes). A rejected password, bad certificate or unknown server is
  still reported at once. A successful check clears `failing_since`.

## D-154: Phone voice choice and fewer "say that again" turns on Voicebip

- Voicebip speaks with voices from its catalogue (`GET /v1/voice/models`: Deepgram, ElevenLabs, Inworld). The
  receptionist setting `phoneVoice` holds a catalogue `voice_id`; `receptionist/phone-voices.js` lists the
  catalogue (cached 1 h) labelled female/male and Nigerian/African accent from names (accented voices first),
  and a change is sent to every active Voicebip line (`PATCH /v1/agents/{id}` `tts_voice`) before it is saved,
  so a voice Voicebip refuses is never stored. New lines are created with it. The `voice` setting stays the
  OpenAI realtime voice. Whether a Nigerian voice exists depends on Voicebip's catalogue; the picker says so.
- Callers were asked to rephrase too often: `ivrTurn` compared `handoff.reason` but `respond()` returns a
  string, so every handoff (frustrated caller, high-value enquiry, "I want a person") became "say it another
  way". Now an answer is spoken whenever there is one; a rephrase is asked once per call and only for short,
  unclear speech; otherwise the call is transferred or a message is taken.
- Voicebip counts replies slower than 5 s as failures (and re-asks). The BYOM turn now has a 4.2 s budget
  (`timedTurn` in `voice.routes.js`): past it the caller hears "One moment please…" and the finished answer
  is spoken on their next turn. Unclaimed answers are dropped after two minutes.

## D-155: Call a customer back from the dashboard on the number they called

- A call's page has **Call back**. We ring the customer from the line they called (else the workspace's first
  active line), so their phone shows the business number. Two modes:
  - `connect`: when they answer, "{business} returning your call, please hold" and the call is transferred
    to a team member's phone (the number typed, else the user's verified phone, else the receptionist's
    transfer or forward number). The customer is called first so the caller ID they see is the business line
    on every provider; the team member's phone rings as an ordinary transfer.
  - `ai`: the receptionist opens with "returning your call, how can I help?" and carries on like any call.
- `callBack()` / `callbackOpening()` in `receptionist/callback.js`; state `calls.state.callback`. Voicebip
  gets the opening on the first webhook of the outbound call; Twilio/Telnyx/Signals in `/voice/outbound/:call`.
- A person clicking Call is not automatic contact: quiet hours don't apply, the do-not-contact list does.
  Platform lines need minutes left (`voiceAllowance`); the business's own Voicebip lines don't.

## D-156: Prepaid SMS credits and Bulk SMS

- Businesses asked to "add credit and do a bulk SMS". Platform SMS (D-127) only had a monthly plan allowance,
  so texting stopped until next month. Now each workspace has a prepaid balance (`workspaces.sms_credits`,
  history `sms_credit_ledger`): the month's allowance is used first, then credits; 1 credit = one 160-character
  page; credits never expire. `assertSmsQuota(channel, text)` allows a send when allowance + credits cover it,
  `countSmsSend` takes the pages past the allowance from the credits (atomic decrement, never below 0).
- Packs (`messaging.platformSms.credits.packs`, ₦ and $ prices in minor units) are bought through a normal
  platform invoice (`kind = 'topup'`, action `sms_credits`, `registerInvoiceEffect`), so every billing gateway
  (Paystack, Flutterwave, Stripe, bank transfer) works without new payment code. Admins can give credits from
  Workspaces (metric `sms_credits`). A plan with `sms_messages = 0` may still connect platform SMS while
  credits are on sale (they pay per SMS).
- Bulk SMS (`messaging/bulk-sms.js`, `POST /sms/bulk`, page Campaigns → Bulk SMS) is a normal SMS campaign
  underneath: consent, STOP, quiet hours, throttling, link tracking and the report are reused, and it shows in
  Broadcasts. Pasted/imported numbers are saved to Contacts with a "Bulk SMS · <name>" tag; the business must
  confirm these people agreed to get texts, recorded as their consent (`source = bulk_sms_import`), never over
  an earlier refusal. `dryRun` returns the count, SMS pages, allowance and credits needed; a send the credits
  can't cover is refused up front (402 `SMS_CREDITS`).
- More SMS gateways (BulkSMS Nigeria, MultiTexter, EBulkSMS…) were not added: their API hosts aren't reachable
  from the build environment to check the official docs, and Termii already gives DND routes and sender IDs.
  A gateway can be added as a driver in `adapters/channels/sms-africa.js` once its docs can be verified.

## D-157: Growth Agent phone numbers in Bulk SMS

- The Bulk SMS numbers box has three ways in: type or paste, import a file (CSV/TXT), and **From the Growth
  Agent** (also opened by **Text by SMS** on the Growth page, `?from=growth`). `growthNumbers()` in
  `messaging/bulk-sms.js` (`GET /sms/bulk/growth-numbers?which=interested|all&category=`) returns "phone, name"
  lines, newest first, de-duplicated, without unsubscribed/bounced prospects or do-not-contact numbers.
- Default is **Interested** (replied, clicked, signed up, bought). "Everyone with a phone" is offered with a
  warning: those businesses never agreed to texts (D-151 kept prospects out of cold texting), and the send still
  needs the business's consent confirmation. Lines added from any source are merged and de-duplicated by number.

## D-158: Valid stand-in email for chat checkouts

Paystack (and Flutterwave) require an email on every checkout. Chat customers buying airtime or other
products often give only a phone number, and Paystack rejected our old stand-in `…@customers.invalid`
with `400 "email" must be a valid email`, so no payment link was created. `checkoutEmail()` in
`src/lib/checkoutEmail.js` keeps a real address and otherwise uses `pay-customer.<reference>@<APP_URL host>`
(malformed addresses typed in chat are replaced too). Stripe still gets no customer email for stand-ins
(`isPlaceholderEmail`). Used by `startPayment` and automatic bank transfers.

## D-159: Order page after a gateway payment

Paystack returns the customer to the order page with `?trxref=…&reference=…` (Flutterwave `tx_ref`, Stripe
`session_id`), but the page only treated `?paid=1` as "just paid". When the gateway hadn't confirmed yet, the
customer saw "Waiting for payment" and a Pay button with no refresh, and thought nothing happened.
`backFromGateway()` in `commerce/public.js` now accepts any of those, so the page says it is confirming,
asks the customer not to pay again and reloads (every 5 s, up to 2 min). While an airtime/data/token line
is still being sent it also reloads (every 8 s, up to 4 min) so the PIN/token appears by itself
(`public/js/reload.js` reads `data-max`/`data-every`). Delivered utility lines offer the chat receipt as an
image download: `/o/:token/receipt/:n.jpg` (`receiptImage`, line n in id order).

## D-160: Receipts that always arrive

A paid, delivered airtime order reached the customer without the receipt image. The image is rendered with
sharp text (Pango) and the bundled Inter font files; on a host where that fails, `receiptFileFor` swallowed
the error and the delivery text went alone, with no trace for the business. Now:

- `text()` in `utility-receipt.js` retries with the system sans font when the font file can't be used.
- `makeReceiptFile()` returns `{ id, error }`; `deliverItem` writes "Receipt image couldn’t be made: <reason>"
  to the order timeline and, whenever no image goes, adds `Receipt: <order link>/receipt.pdf` (pdfkit, pure JS).
- Team actions on a delivered line: **View receipt** (`GET /orders/:orderId/lines/:lineId/receipt.jpg`) and
  **Send receipt again** (`POST …/receipt`, `resendReceipt`), which shows the exact rendering error if any.

## D-161: One steady voice for the whole call

Callers heard the receptionist change voice mid-call. Voicebip has no per-reply voice field (the BYOM reply is
`{ text, end_call, transfer_to, dtmf }`); every turn is spoken with the agent's `tts_voice`, and an agent with
none uses Voicebip's "platform default". Two fixes on our side:

- **Pin a voice on every line.** `wantedVoice(ws)` (`phone-voices.js`) is the business's choice, else a fixed
  pick (Nigerian female, African female, Voicebip default, any female, first). New lines are created with it
  (`provider_meta.voice`); `ensureLineVoice` sets it on older lines after a call ends (`call.completed`),
  never during a call. Choosing a voice records it the same way.
- **Speak plain words.** `forSpeech()` (`twiml.js`) runs on every BYOM reply and the greeting: no emoji,
  markdown, curly quotes or stray symbols that a speech engine may hand to another voice or language model;
  "₦1,500" is read as "1,500 naira"; long replies are cut at a sentence end.

## D-162: Prices that keep a healthy margin

Costs assumed (₦1,550/$, verify against current price lists): an AI chat reply on the default fast model
≈ $0.002–0.003 (≈ ₦3–5), a plain image $0.042 (≈ ₦65), a typeset (high-quality) image $0.167 (≈ ₦260), a
Nigerian Voicebip minute ≈ ₦50, a realtime-AI phone minute elsewhere ≈ $0.11 (≈ ₦170), a Termii SMS page
≈ ₦4–5. Several allowances could cost more than the plan when fully used (Growth's 10,000 AI replies,
Pro's 1,000 images, designed flyers at one credit, 100 overseas voice minutes for ₦15,000, the 10,000-SMS
pack at ₦4.50). Changes (only values still at the old defaults are migrated; admin edits stay):

- Plans (NGN/month): Free ₦0, Starter ₦15,000 (AI replies 2,000 → 1,500, images 50 → 40, 50 SMS),
  Growth ₦35,000 → ₦39,000 (AI 10,000 → 5,000, images 200 → 150, 200 SMS), Pro ₦75,000 → ₦85,000
  (images 1,000 → 400, 500 SMS; Pro/Agency already use the business's own AI key), Agency ₦150,000 →
  ₦165,000 (Nigerian minutes 1,000 → 800, images 3,000 → 1,200, 1,500 SMS). Yearly stays 10× monthly.
  Plans now carry `sms_messages` (Free 0 = pay with credits), so platform SMS no longer falls back to the
  admin's 200/month cap for every plan.
- Typeset flyers/ads/statuses cost `content.creditsPerDesigned` = 4 credits (their real cost is ~4×).
- Add-ons: extra phone line ₦7,500, 1,000 AI replies ₦6,000, 100 voice minutes ₦25,000, 50 image credits
  ₦5,000. Overseas voice overage ₦250/min (Nigerian stays ₦100/min).
- SMS packs: 500 for ₦3,000, 2,000 for ₦11,000, 10,000 for ₦50,000 (₦6.00 / ₦5.50 / ₦5.00 per SMS).
- Platform-key AI spend caps (safety net under the message allowance): Free $1, Starter $8, Growth $20.

Existing subscribers renew at the plan's current price. All of this stays editable in Admin → Plans and
Admin → Settings (billing, messaging, content).

## D-163: Copy a WooCommerce shop (products, customers, order history) and keep it in sync

WordPress businesses asked to bring everything over at once. The public Store API used by "import from my website" only
gives the first page of products with no variations, customers or orders, so we use the WooCommerce
REST API v3 with read-only keys (official docs: `woocommerce/woocommerce-rest-api-docs`, `wp-api-v3`).

- **Connect:** one click opens WooCommerce's own `/wc-auth/v1/authorize` screen (scope `read`, `user_id`
  = our signed state, `callback_url` = `/webhooks/woocommerce/callback`, which needs this app on HTTPS);
  or the owner pastes a ck_/cs_ key pair. Keys go as HTTP Basic, falling back to query-string keys when
  the host strips the Authorization header (both allowed by WooCommerce over HTTPS). The store must be on
  HTTPS. Every call uses `safeFetch` with redirects off; the final address is found first without keys.
- **Sync** (job `commerce.store.sync`): products (+ variations), customers, orders, 100 per page, in
  steps that re-queue themselves before the job time limit; later syncs ask only for products and orders
  modified since the last one (an hour of overlap). Auto-sync every 3 hours (`commerce.stores.tick`),
  off switch on the card. Products, variants and orders store `external_source`/`external_id`
  (orders also `external_ref` = the store's order number, searchable), so syncs update rather than copy;
  a same-named product already here is adopted; products deleted here stay deleted; utilities are never
  touched.
- **History is not news:** orders and contacts are written directly, without events, so no receipts,
  token deliveries, review requests, campaign triggers, payment alarms or speed-to-lead calls fire.
  Imported orders have no conversation, so the earnings report doesn't credit them to the assistant, but
  they do count in revenue analytics (they are real sales). Contacts get the `WooCommerce` tag and no
  marketing consent is assumed.
- **One way:** WooCommerce stays the source of truth; nothing is written back to the website.
- Mapping: sale price → price with the regular price as "compare at"; stock tracked when WooCommerce
  manages it (or an item is out of stock), untracked variants of a tracked product count as 999; drafts
  stay drafts; grouped products are skipped; order statuses map pending/on-hold → awaiting payment,
  processing → paid + processing, completed, cancelled, refunded, failed → cancelled.
- Demo Mode: "Try a demo store" (keys `ck_demo`) reads a fixed pretend shop.

## D-164: Phone receptionist: understanding callers, not just speaking to them

Callers reported that the Nigerian voice works but the AI "doesn't understand". Voicebip runs the speech-to-text itself
and sends us only the words (no audio, no confidence score, no accent or vocabulary settings; its agent
`language` field takes an unspecified code, so we leave it at `en`). The audit found the breakdowns on our
side of the pipe:

- **Answers one question late.** A turn not ready within Voicebip's 5 s got a holding line, and the
  finished answer was spoken on the caller's _next_ turn, whatever they said, so their new question was
  dropped. Now (`timedTurn`) a new question asked while we're still working is kept and answered too,
  in the same reply when time allows; only "okay / yes / hello / I dey" collects the held answer. The
  holding line ends with "Are you still there?" so the caller answers and brings the next turn (Voicebip
  only calls us when the caller speaks).
- **Half sentences.** The provider ends a turn at every pause ("I want to book for…"). A turn that ends on
  a dangling word (`looksIncomplete` in `receptionist/understanding.js`) gets "Okay, go on." and is joined
  with the rest (twice at most); the AI answers the whole sentence.
- **Transcript race.** The holding line and the caller's words were written at the same moment and one
  overwrote the other; `appendTranscript` now queues writes per call.
- **Follow-ups found nothing.** "How much is it?" was searched in the knowledge base alone. Short turns are
  searched together with the previous question (`searchTextFor`, `respond({ searchText })`).
- **Keyword traps.** "I'm good, how much is delivery?" hung up; "Is the iPhone available?" started a
  booking; "I'm calling about…" set the caller's name to "Calling". `isGoodbye`, `wantsBooking` and
  `nameFrom` are stricter.
- **Prompt.** Phone turns tell the model the words come from speech recognition (work out the meaning,
  Nigerian names/places/numbers), that callers may speak Nigerian English or Pidgin (reply in kind),
  to use earlier turns and corrections, never re-ask, treat "I've paid" as an existing transaction
  (never confirm a payment it can't see), give only prices/policies from the business information, and
  ask one clarifying question when unsure. Unclear short turns are re-asked up to twice, worded
  differently, before taking a message.
- The voice itself is unchanged. The call transcript shows exactly what speech recognition heard: when it
  is garbled the problem is the provider's recognition; when it is right and the answer is wrong, it's ours.

## D-165: Growth intelligence (ICP, evidence, decision-makers, lead temperature)

The Growth Agent found relevant businesses but treated every one alike. It now researches before it writes,
on top of the existing discovery/qualify/send pipeline (nothing replaced; old prospects keep working).

- **ICP** (`growth/icp.js`): built from the offer, ideal customer, products, services and knowledge base
  (`businessContext`) with an AI JSON pass merged over rule themes (`THEMES`; demo uses the rules). It lists
  services, problems, buyer roles, industries, the signals worth looking for and intent search phrases. Stored in
  agent settings (`icp`), rebuilt when the offer/categories/roles change or via `POST /growth/icp`.
- **Search in plain words** (`growth/plan.js`): `POST /growth/plan` turns "private schools in Accra that need a
  portal, find the proprietor" into categories, places, service, roles, quality and a target. The SPA fills the
  form; the user saves.
- **Signals with evidence** (`growth/signals.js`): only signals the ICP cares about, each with the text or page
  that shows it. Levels: `confirmed` (tender/request matching what they sell), `strong` (hiring for it, several
  needs), `potential` (one weak need), `none`. Intent comes from web search (`searchIntent`, Brave only;
  `setIntentSource` in tests) for tenders, job posts and requests, when `intentSearch` is on (admin + agent).
- **Decision-makers** (`growth/people.js`): only names and roles published on the business's own pages (JSON-LD
  Person, "Name, Role" lines, team/contact pages). Their email is used only when that exact address is published
  next to them; we never guess `firstname@domain`. LinkedIn is linked, never scraped.
- **Verification** (`growth/verify.js`): syntax, disposable/placeholder domains, MX (else A) lookup cached 1 h. A
  "domain doesn't exist" answer is believed only when a known domain resolves (sandboxed DNS fails everything).
  No SMTP probing (it's unreliable and looks like abuse). Phones normalised to E.164. Tests use `setMxLookup`.
- **Scoring** (`growth/scoring.js`): relevance 25, need 25, intent 20, decision-maker reachable 15, suitability 10,
  contact quality 5 (`growth.scoreWeights`). Hot needs score ≥ 70 _and_ confirmed demand or strong intent, so a
  complete contact record alone is never hot. Under `growth.minLeadScore` → skipped "Low fit". The agent's
  `quality` (all/warm/hot) decides which temperatures get emails.
- **Outreach** cites the evidence ("I saw that you published a request for…", "I noticed…") and greets the named
  person; the AI prompt forbids claiming needs that weren't seen.
- **Pipeline**: `deal_stage` (meeting, negotiating, lost) plus the existing statuses give `stage`
  (discovered → outreach ready → contacted → responded → follow-up → meeting → negotiating → customer/lost).
  Stats add lead quality and outcomes (reply, meeting, bounce, conversion rates). `followUpDays` sets the gaps.
- **Compliance**: `enrichSite` reads robots.txt first and skips disallowed pages, reads at most ~5 public pages,
  never logs in; opt-out, suppression and bounces are unchanged (D-100, D-132). Business size is a preference only
  (we can't verify headcount).

## D-166: Typeset designs are extended to the format, never cropped

The image model only makes 1024×1024, 1024×1536 and 1536×1024 (D-082). We used to smart-crop to the chosen
format, which is fine for photos but cut typeset flyers: a 9:16 status lost ~16% of its width (logo, the first
service card, the phone icon). Now:

- `compose({ keepAll: true })` is used for designed presets (flyer, ad, status): `extendToRatio()` grows the
  canvas on the short sides to the exact ratio and fills the new strips with a smooth blend of the design's own
  edge colours (sampled, blurred; no stretched details). Photos without typeset text are still cropped.
- The brief tells the model the design must be complete inside the frame, with every word, the logo, panels
  and contact details at least 6% from every edge (the margins are plain background, so the fill blends).
- Logos: a small clean mark straight on the design (no white card unless needed); if the logo would make the
  design look cluttered or amateur, the model may leave it out. A professional result beats showing the logo.

## D-167: Growth emails show the link as a button

Owners testing the agent saw the long tracked address (`/g/<token>/1` on the platform domain) in the email
and asked why it is "masked". It has to stay: that hop records the click, which starts the follow-ups,
moves the lead to "clicked" and feeds the stats, then forwards to the business's own link. What changes
is how it looks:

- Every Growth email (outreach, follow-ups, replies) is sent with an HTML part from `renderHtml()` in
  `growth/compose.js`: plain paragraphs, the tracked link as a button with words on it (`buttonLabel()`:
  the agent's `buttonText`, else "See what we offer" / "See how it works" by pitch), in the brand kit's first
  colour when it's dark enough for white text, and the footer's unsubscribe address as an "Unsubscribe" link.
- The plain-text part (`render()`) is unchanged and keeps the full addresses for mail apps without HTML.
- The approval preview draws the button in place of the address. Setting: "Words on the email's button".

## D-168: Buying airtime and data in WhatsApp works however the customer asks

A utility seller connected WhatsApp through Gupshup. A customer's "Buy now" taps fell through to the AI. Typed
requests like "I want to glo" and "500 glo airtime" also went to the AI. The AI collected the details itself,
then sent the customer to the business's website login. The first reply also offered generic suggestions
("How do I book a session?") that the setup wizard had written from the website.

- **Taps** (`messaging/taps.js` `resolveTap`, called in `inbound.js`):
  - We keep any id we made (`shop:`, `book:`, `qr_N`).
  - Otherwise, when Gupshup sends no postback, its own id, or the Meta format, the tap is matched by the
    button's title. The message it answers (`contextId`: Gupshup `context.gsId`/`id`, Meta `context.gs_id`/`id`)
    is checked first, then our latest messages with buttons.
  - The parsers mark taps with `tapped`.
  - Typed button words count only when they name a single button.
- **Typed requests** (`utilityChat`):
  - A word of a product's own name ("glo", "mtn", "ikeja"), together with a kind of utility, an amount or a
    buying word, starts the purchase. Questions ("How much is MTN airtime?") are left to the assistant.
  - A short "airtime" / "data please" also starts it.
  - "I want to buy from here" shows the starters.
  - The amount and number in the message are kept.
- **Starters**: new button `shop:usvc:<service>`. `utilityStarters()` builds "Buy airtime", "Buy data",
  "Pay electricity" and "Pay for TV". On messaging channels they replace the bot's quick replies on the first
  reply when the business sells utilities. The onboarding prompt now asks for questions about what the business
  actually offers.
- **AI rule**: the context provider `utilitySalesContext` applies when the message is about buying. It tells the
  AI that purchases happen in this chat; never send customers to a website, app or login; and don't collect
  numbers or amounts itself.
- **"Cancel" mid-purchase**: it no longer unsubscribes the customer. CANCEL, END and QUIT opt out only when no
  purchase step is open and no Cancel button was offered in the last 30 minutes. STOP always opts out.

## D-169: Paid utility lines never wait in silence

A customer paid for airtime on WhatsApp and nothing came. Utility products made by hand default to
"My team sends" (`delivery: 'manual'`), so a paid line waited for someone to press Send. The team got an alert,
but the customer was told nothing, and the order page didn't say why the line was waiting.

- `waitForTeam()` in `utility-fulfil.js` handles every paid line the team has to send. A line goes there when
  the product is set to manual, when no VTpass account is connected, or when the product has no service ID. It:
  - stores `delivery.waiting` (`manual` | `no_provider` | `no_service_id`);
  - alerts the team with the reason;
  - messages the customer: "Payment received ✅ We're sending your … to … now".
- The order page explains the reason and offers "Buy it now from VTpass" on waiting lines. This uses
  `retryItem`, which always tries the provider: the owner chose to.
- Airtime products saved without a service ID get one from the network in their name (`serviceIdFor`:
  mtn, glo, airtel, etisalat/9mobile).
- The product editor's Delivery field explains that "My team sends" makes customers wait.

## D-170: Refused utility purchases retry by themselves; customers hear from us once

- **Context:** a paid MTN airtime order failed instantly because VTpass refused it (account problem), and the
  customer got two "please wait" messages while the airtime never came unless someone tapped retry.
- **Decision:** when VTpass refuses for a merchant-account reason (codes 018 low wallet, 023 live access, 027 IP
  whitelist, 028 product whitelist, 087/401 keys: `ACCOUNT_CODES`, `accountProblem` on the result/error), the line
  is retried automatically with a new request id (a refused request charged nothing) by job
  `commerce.utility.autoretry` every `utilities.autoRetryMinutes` (5) up to `utilities.autoRetries` (24, about two
  hours). The team alert names VTpass's reason and is sent once per line. The customer gets one "on its way"
  message per line (`delivery.told`), however many retries or waits happen.
- **Why:** delivery becomes instant again as soon as the owner fixes the account, without anyone watching orders.

## D-171: Buyer posts from social networks and the web; emails only about what the business sells

- **Context:** the owner wanted the Growth Agent to find people who will actually pay, by checking posts
  everywhere the service is asked for, and to write emails based strictly on the business's own description,
  services and products.
- **Decision:** `growth/posts.js` runs search queries like `"looking for" <offer term> <city> site:<platform>` over
  Facebook, Instagram, X, LinkedIn, Reddit, Nairaland, TikTok, Quora, Threads and the open web. It uses Brave
  `searchPosts` with `freshness`, and the admin key `growth.brave.apiKey`. One AI call per batch keeps only real
  buyers (score, need, urgency, why). The rule fallback needs a request phrase and no advert phrase. Posts older
  than a month and duplicates are skipped. Posts go to `growth_posts`. The owner gets a drafted reply to paste
  and marks the post replied, won or dismissed. A post that shares an email becomes a `social` prospect. Its
  stored intent signal always counts (`force` in `detectSignals`), so it is confirmed evidence. Very good posts
  notify the team (`new_lead`).
- Offer emails must name an actual product or service from the facts and must not offer anything else.
  `groundedIn()` rejects AI text that names nothing the business sells; the template is used instead. The
  default lead quality for new agents is `warm`.
- **Why:** we see only public posts that search engines index. We never log in, scrape private groups or post
  as the business. Replies come from the owner, which also keeps their accounts safe. Agents and settings:
  `buyerPosts`, `platforms`, `postMinScore`; platform settings `growth.buyerPosts`.

## D-172: Artist promos: a song preview linked from booking emails, shown only to artists

- **Context:** artists and music producers want bookings from churches, events, concerts and conferences, with a
  part of their song in the email that prospects can play and download.
- **Decision:** a Music tab (`growth/music.js`, table `growth_tracks`) appears only when `isArtist()` matches
  the workspace's industry, profile or offer against the ICP theme `music` (makeup, nail, tattoo and graphic
  artists excluded). The browser decodes the song, picks the loudest sustained window (usually the chorus, skipping
  intro and outro), lets the artist move it, and encodes a mono 128 kbps MP3 with lamejs. Only that clip is
  uploaded unless the artist allows full downloads. Email apps can't play audio, so the email's button reads
  "▶ Listen to “Song”" and the click (`/g/:token/1`) opens the public `/m/:token` page (player with Range support,
  download, Book button). Plays and downloads are counted. New prospect categories `church` and `nightlife`; the
  artist email prompt pitches ministrations, events, concerts and conferences.
- **Why:** browser-side picking needs no audio tooling on shared hosting and uploads ≤ 1 MB per preview.

## D-173: Utilities marketing says we automate the business's own sales

- The marketing feature, spoken intro and help article now say that businesses connect their own VTpass account
  and we automate their sales. We don't sell airtime, data or bills ourselves.
- The platform's own Growth Agent no longer pitches the house workspace's shop products (`businessContext`
  uses empty facts for the house workspace).

## D-174: US dollar subscriptions through Flutterwave, settled to a Nigerian bank

- **Context:** the platform owner wants to charge in US dollars and be paid into a Nigerian bank, with easy setup.
- **Decision:** no new provider. Flutterwave already powers platform billing. Its Standard checkout charges in
  `USD`, and settlements go to a USD domiciliary account or the Flutterwave wallet, where they can be converted
  to naira and withdrawn (Flutterwave docs, Settlements). The default `billing.gatewayOrder.USD` is now
  flutterwave → stripe → paystack. Admin → Billing → Gateways has a "Which gateway takes each currency" card
  (saves `gatewayOrder`, with the others as fallbacks) and a five-step Flutterwave setup guide.
- **Why:** Stripe doesn't offer standard accounts in Nigeria (docs.stripe.com/connect/cross-border-payouts).
  Flutterwave needs one key and one webhook hash.
- Also: business type `music_artist` ("Music Artist") always shows the Music tab (`isArtist`), and the artist
  email opening uses `artistIntro()`.

## D-175: "Payment received" pop-up for every successful payment, with a switch

- **What:** the dashboard pop-up (`PaymentAlarm`, Dismiss / "I’ll attend to this customer") now also shows
  payments that came in while nobody was looking. `missedPayments(ws, user)` in `payments/alerts.js` returns
  successful payments from the last 48 h (`POPUP_WINDOW_HOURS`) that nobody attended and this person hasn't
  dismissed; the SPA loads them from `GET /payments/missed` on start. Dismiss is per person
  (`POST /payments/:id/dismiss` → `payments.alerts.dismissed`); attending clears it for everyone.
- Setting `paymentAlerts.popup` (default on; Settings → Payment alerts). Off: no pop-up, no missed list.
- **Why:** businesses selling airtime/data want to see every sale even if the tab was closed when it landed.

## D-176: Growth Agent finds individuals as well as businesses

- **What:** `growth_prospects.party` (`business` | `individual`), set by `partyOf()` in `growth/party.js`:
  public posts are people unless they name an organisation; added/imported person-like names are people;
  listings in solo trades (`SOLO_CATEGORIES`) under a personal name are people; the rest are businesses.
- Agent setting `audience` (`both` | `individuals` | `businesses`, "Who to find"): `insertProspect` skips
  the other kind (manual adds always kept); `individuals` searches only solo categories plus buyer posts,
  skips intent search, and needs no categories to start. More ways of asking in post searches (`ASKS`).
- Prospects list: `?party=` filter and `parties` counts; SPA "Everyone / Individuals / Businesses" buttons and
  a badge on each row.
- **Why:** owners selling to consumers want the people asking, not only shops. We only use names and
  contact details people published themselves (D-165).

## D-177: PayPal as a payment gateway for businesses

- **What:** businesses connect their own PayPal REST app (Client ID + Secret, live or sandbox) in Settings →
  Payments. Adapter `src/adapters/payments/paypal.js`: OAuth client-credentials token (cached), Orders v2
  `intent: CAPTURE` with `custom_id` = our reference and `payment_source.paypal.experience_context`
  (return/cancel URLs, `PAY_NOW`, `NO_SHIPPING`); the buyer approves at the `payer-action` link.
- **Capture:** an approved order is captured when we verify it (`verify()`: buyer back on the order page, the
  reconcile job, or the `CHECKOUT.ORDER.APPROVED` webhook), with `PayPal-Request-Id: capture-<reference>` so
  a second capture is a no-op; `ORDER_ALREADY_CAPTURED` is read back. `PAYMENT.CAPTURE.*` events settle too.
- **Webhooks:** created in the business's app on connect (`setupWebhook`, id kept as `webhookId` and
  `external_id`), deleted on disconnect, and every delivery is checked with
  `POST /v1/notifications/verify-webhook-signature` (the webhook route now awaits `verifySignature`).
- **Currencies:** PayPal has no NGN (developer.paypal.com/reference/currency-codes). `chargingAccount(ws,
currency)` skips gateways that can't take the order's currency; with only PayPal connected a naira checkout
  gets `CURRENCY_NOT_SUPPORTED`. HUF/JPY/TWD are sent without decimals (rounded up).
- **Why:** businesses selling abroad (exports, artists, freelancers) asked for PayPal. Whether a PayPal
  account can _receive_ depends on its country: a Nigerian personal account may be send-only, so the
  guide says to use a PayPal Business account that can receive payments.

## D-178: WhatsApp calls answered by the AI receptionist

- **What:** a business turns on WhatsApp calling for a connected WhatsApp number (Channels → number → Calls).
  Calls the customer starts from WhatsApp arrive as normal receptionist calls (`/voice/incoming/:line`, TeXML),
  so tools, transfer, transcripts, analysis and owner alerts all work unchanged.
- **How:** the platform's Telnyx account carries the calls (our Meta app is linked to Telnyx as a Multi-Partner
  Solution). `receptionist/whatsapp-calls.js`: `startWhatsappCalls` creates a `phone_numbers` row
  (`line_kind = 'whatsapp'`, `whatsapp_channel_id`), checks `GET /v2/whatsapp/phone_numbers/{e164}` (404 → a
  Telnyx hosted-signup link `POST /v2/whatsapp/hosted_signups` for the owner), then creates a TeXML app,
  enables `calling_settings` and sets BYON `calling_routing`. Job `voice.whatsapp.resume` finishes lines whose
  signup completed. WhatsApp lines don't count as phone lines, have no caller ID for transfers, and text back
  on WhatsApp instead of SMS.
- **Limits:** Meta allows calling only on numbers with a messaging limit of at least 2,000/day, and only
  user-initiated calls in NG/US/CA/EG/VN (`NO_OUTBOUND_COUNTRIES`). Needs Telnyx to link our Meta App ID
  (setting `voice.whatsappCalling.metaAppId`, else `messaging.meta.appId`). Untested against live Telnyx/Meta.

## D-179: Quotes, invoices and e-signatures for a business's own customers

- **What:** table `sales_documents` (separate from `invoices`, which bill the business). Numbers Q-0001 / INV-0001
  per workspace; quotes need a signature by default; invoices default to due in 7 days. Public page `/d/:token`
  (view, sign on a canvas, accept/decline, pay by gateway or bank transfer via payments purpose `document`).
- **Signature:** PNG stored privately with the signer's name, IP and time, plus `signed_hash` (SHA-256 of the
  document's content). Editing a signed document clears the signature; `signatureValid` compares the hash.
  The PDF (`brandedPdf` `signature` block) shows all of it. This is a simple electronic signature, not a
  certificate-based one.
- **Follow-up:** `invoicing.tick` (hourly) expires quotes and sends up to 3 overdue reminders, 3 days apart
  (setting `workspaces.settings.invoicing.reminders`). Paid → `document.paid`, contact becomes a customer.

## D-180: Website & sales-page builder

- **What:** `site_pages` (sections JSON, theme, SEO, status draft|published) published at `/p/:slug` (globally
  unique slugs). Section types: hero, features, products, pricing, testimonials, faq, gallery, text, cta, form,
  contact; zod discriminated union in `sites/service.js` (images only https or our `/files/public/`).
- **Buttons** pick an action (whatsapp, chat, shop, booking, call, form, link) resolved at render time through
  `availableActions()`, so they follow what the business has set up. The chat widget is embedded when on.
- **AI draft:** `draftPage` asks the chat model for JSON sections and keeps only valid ones (`parseDraft`); in
  Demo Mode or on a bad answer it builds `templateSections` from the business's facts. The prompt forbids
  invented prices, numbers and named reviewers.
- **Forms** go through a hidden lead source per page (`pageLead` → `intake`), so consent, Contacts and
  speed-to-lead behave like the hosted lead form. Drafts are visible only with an HMAC `?preview=` token, which
  also allows framing by our own origin (editor preview).
- Plan limit key `site_pages` (unlimited unless set). Custom domains are not part of this step.

## D-181: LINE and Viber channels; TikTok not yet

- **LINE:** business pastes the channel access token + channel secret; we `PUT /v2/bot/channel/webhook/endpoint`.
  Webhook `/webhooks/line/:channel` checks `x-line-signature` (base64 HMAC-SHA256, channel secret); 1:1 user
  events only; `webhookEventId` dedupes redeliveries. Replies use push (reply tokens expire within a minute),
  which counts toward the LINE plan's monthly allowance; buttons are quick-reply postbacks.
- **Viber:** business pastes the bot token; we call `set_webhook`. `/webhooks/viber/:channel` checks
  `X-Viber-Content-Signature` (hex HMAC-SHA256, token) and answers the `webhook` check event. Buttons are a
  reply keyboard whose `ActionBody` is `btn:<id>`. New Viber bots need a commercial agreement with Viber.
- Checked against the providers' official specs on GitHub (line/line-openapi, line-bot-sdk-nodejs,
  Viber/viber-bot-node); their doc sites aren't reachable from the build environment.
- **TikTok:** its Business Messaging API is limited to approved partners and its docs couldn't be checked, so no
  TikTok DM channel was built (no guessing at endpoints).

## D-182: Ready-made automations instead of a drag-and-drop builder

- Small businesses switch on proven follow-ups; they rarely design flows. So we ship eight **recipes**
  (`automations/recipes.js`: thank_you, reorder, win_back, rebook, no_show, quote_nudge, vip_tag, lead_task), each
  with a small zod-checked settings form, instead of a canvas builder. A recipe is one row in `automations`
  (unique per workspace); each planned send is a row in `automation_runs` with a `dedupe_key` (order, booking,
  quote or contact + last order), so retries and rescans never send twice.
- Triggers: domain events (`order.paid`, `booking.completed|no_show`, `lead.received`) queue a waiting run; win-back
  and quote nudges come from hourly scans. Job `automations.tick` (every 5 min) runs scans and due runs.
- **Re-check before sending** (`contextFor`): skip if they ordered/booked again, the booking changed, or the quote was
  answered. Every send goes through `canContact()` with the recipe's purpose (marketing respects consent and quiet
  hours; deferrals keep the run waiting).
- Channel: the customer's last non-web conversation (WhatsApp in-window or with an approved template; Messenger/
  Instagram within 24 h of their last message), then SMS, then email. No channel → skipped with a reason.
- Features that already automate something (review requests, abandoned checkout, booking + invoice reminders,
  missed-call text-back) stay where they are; the page links to them rather than duplicating them.

## D-183: Growth Agent hardening (discovery, sending, replies, clicks)

- **Discovery keeps finding new businesses.** Map/search sources return the same top results every run, so
  after the first run everything was a duplicate. `findBusinesses({ exclude, rotate })` now looks past
  what the agent already has (source refs, website hosts, emails): Overpass asks for a wide window per kind,
  Google reads up to three pages, Brave up to three offsets; kinds are visited in a rotating order and the
  batch is shared between them (`fairMerge`). A place with nothing new for these kinds is left alone for 30
  days (`settings.exhausted`); when every place is done the owner sees `searchNotice`.
- **Allowance:** only prospects worth writing to count against `growth_prospects` (skipped-before-contact
  rows don't); a ceiling of 5× the allowance on everything looked at keeps the searching bounded.
  Prospects stuck in `found` are re-checked after 6 h and given up after 3 days (`sweepUnchecked`).
- **Sending:** each due prospect is claimed (`claim`, a 15-minute lease on its due time) before writing, so
  overlapping runs can't email twice. A refused send keeps the approved email (`status approved`, error
  kept) and retries that same email after an hour; spam-looking or 3-day-old emails are given up.
  Outreach carries `List-Unsubscribe` + `List-Unsubscribe-Post` (RFC 8058) via `email_messages.list_unsubscribe`.
- **Addresses:** a decision-maker's or alternative address goes through `usableAddress` (suppression,
  existing customer, no-reply/other-company) before it replaces the first one.
- **Replies** (`growth/replies.js`): `theirWords` drops quotes and our own footer (which contains
  "Not interested? Unsubscribe"); `classifyReply` = rules, then AI for ordinary-looking replies.
  unsubscribe → suppress; not_interested → deal `lost`, no follow-ups, not counted as positive; later →
  follow-ups wait the time they gave (default 45 days), no sales reply; referral → a new `referral`
  prospect that is told who suggested it. An AI "unsubscribe" only stops follow-ups (only their own words
  suppress the address).
- **Clicks:** scanner user agents and clicks within 30 s of sending don't count as interest (`scannerClick`).
- **AI emails:** `aiEmailProblem` rejects template gaps ("[First Name]"), made-up links or addresses and
  run-on emails; offer follow-ups must pass `groundedIn` too. A bad AI reply goes to approval, never out.
- Loosening the lead filter re-opens prospects that were only held back by the old one.

## D-184: Hide the Google connect buttons until Google verifies the app

Until Google verifies the platform's OAuth app (and approves Business Profile API access), anyone who isn't a
Google test user only sees "access blocked". Setting `integrations.google.calendarEnabled` (new, default on)
and the existing `integrations.googleBusiness.enabled` now hide "Connect Google Calendar" / the Business
Profile connect from businesses, while emails in `integrations.google.testers` still see them, so the admin can
test and record the verification video on the live site. One check for both: `googleOpenTo(feature, user)` in
`src/lib/googleAccess.js` (used by `googleBusinessAvailable(user)` and the bookings staff/calendar routes).

## D-185: Free plan includes 2 Google review replies a month

New plan limit `google_review_replies` (monthly usage counter, bumped when a reply is first posted to Google,
automatically or by hand). Free gets 2 (seed + migration `20270501000001`, only if the admin hasn't set it); paid
plans leave it out, which means unlimited. When it runs out, auto-replies stop and reviews keep their AI draft
with an upgrade notice; a manual post returns the usual 402 `PLAN_LIMIT`. Editing a reply that's already on
Google doesn't count again. Plan cards (app + pricing page) list it; the Google card shows "x of 2 used".

## D-186: Answer reviews already on Google; low ratings stay with the owner

Auto-reply only answers reviews that arrive while it's on. The Google card now counts unanswered reviews by
rating and offers "Answer N now" from a chosen rating up (default: the auto-reply threshold). It runs as a job
(`reviews.google.answer`, many Google calls), within the month's reply allowance, and notifies when done.
We don't hide, filter or remove bad reviews: Google forbids it (and review gating, see D-069). Instead low
ratings are never answered automatically by default, the owner is alerted with a careful drafted reply, and the
help article points to Google's "Report review" for fake or abusive ones.

## D-187: Admin → Review leads (low-rated businesses on Google)

The platform team can search Google (Places API (New) Text Search, one request per search, up to 20
listings with website, phone and up to 5 reviews) for e.g. "restaurants in Ikeja", keep the ones rated at or
below a chosen rating with enough reviews, and see their unhappy (1–2★) reviews. The email is only one the
business publishes on its own website (job `growth.review_leads.email` reads it with `enrichSite`). Emails go
out through the house workspace's Growth Agent: the lead becomes a prospect there, so the tracked link,
unsubscribe line, follow-ups, reply handling and conversion tracking all work as usual. Drafts (AI from the
review themes, else a template) never quote reviewers or promise to remove reviews, and the admin edits
and sends each one by hand. Demo Mode (no Places key) returns pretend listings.

## D-188: Users change their sign-in email from their profile

Settings → My profile → Change email asks for the new address and the current password. Nothing changes
until the link sent to the new address (24 h, one use, one open request per user) is opened; then the new
address becomes the sign-in email, is marked confirmed, and the old address gets a notice
(`email_changed`). Taken addresses are refused when asking and again when confirming. Not allowed while
impersonating. Templates `email_change` / `email_changed` fall back to the defaults until seeded.

## D-189: Audit exceptions for the mailparser → domutils@3 chain

New high advisories for `domutils` ≤ 4.0.2 (deep-nesting CPU and stack issues). `node-html-parser` was
updated to 9.0.22 (domutils 4). `mailparser` (latest 3.15.x) pins `htmlparser2@10`, which needs
`domutils@3`; the fix (`domutils@4`) is ESM-only, and forcing it into that CommonJS chain could crash startup
on Node versions without `require(esm)`. `npm run audit` now runs `scripts/audit.js`: it still fails on every
high/critical advisory except those listed in `ACCEPTED`, and only when they are reached solely through the
named package, until the listed review date. Drop the entry once mailparser moves to htmlparser2 12.

## D-190: Draft booking services and hours from the business's knowledge

**Context:** New businesses (e.g. a home-care company) land on an empty Services tab and have to type every
service, length and price, and set opening hours separately, though the assistant already knows most of it.

**Decision:** "Fill in for me" on Bookings → Services calls `POST /services/suggest`, which gathers the
onboarding profile, products and knowledge-base passages about services, prices and hours, and asks the
assistant's model for strict JSON (services with minutes, price, deposit; hours per day). Prices are never
invented (0 when not stated), lengths are rounded to 5 minutes (5–720), deposits capped at the price, hours
cleaned to `HH:MM` ranges. Without an AI key (Demo Mode) or an unreadable answer, a template for the business
type is used, with prices found next to a service's name and hours read by `parseHours()`. Nothing is saved
until the owner reviews the draft (edit, untick, add rows, adjust hours) and confirms: `POST
/services/suggest/apply` adds the kept services (names already used are skipped) and replaces the business
hours only when the owner ticked "Also set business hours".

Team (same decision): "Fill in for me" on Bookings → Team (`POST /staff/suggest`) drafts, per existing team
member, their own working hours and services from the business info (passages that mention them), and suggests
people the information names as taking appointments (AI only; never invented). A person without their own
days stays on business hours (`hours: null`). Services the model names are matched to the workspace's real
services; others are ignored. Without AI, hours come from `parseHours()` on the sentences that mention the
person. `POST /staff/suggest/apply` saves the reviewed people (hours + service links) and adds new ones.

## D-191: Why individuals weren't found, and fixes (Growth Agent)

A check of the Growth Agent found that individuals were filtered out at almost every step:

- Listings in one-person trades only counted as individuals when the name read as a full personal name
  ("Ngozi Okafor"). Trading names such as "Tolu Stitches" or "Kemi Snaps" were businesses and were dropped
  for people-only agents. `partyOf` now counts a short trading name with no organisation word (`soloName`)
  in a solo category as an individual.
- A people-only agent whose chosen kinds held no solo trade searched no listings at all. It now searches
  every self-employed kind (`SOLO_CATEGORIES`) instead.
- Without AI, the buyer-post rule check needed the offer's exact phrase ("home tutor lessons"), so "who can
  recommend a home tutor" was missed. `termForms()` also accepts the singular and the first two words of
  longer phrases.
- Posts without an email (most of them) never became prospects and were invisible from the Prospects list.
  The Individuals filter now says where they come from, shows `postsWaiting` with a button to Buyer posts,
  and says when post search is not switched on (`searchReady`). A phone number in such a post is saved to
  Contacts when "Add to Contacts" is on (never texted automatically).
- Map searches fail most often because the free OpenStreetMap servers limit shared-hosting IPs. The agent
  now also uses the Google Places key saved for reviews (`integrations.googlePlaces.apiKey`) when it has no
  key of its own.

## D-192: Buyer posts kept searching

Why "No buyer posts yet" stayed empty:

- When the map search failed in every place (OpenStreetMap often refuses shared-hosting servers), discovery
  skipped the buyer-post and intent searches too, though they only use web search. They now run on the
  agent's places whatever the map did.
- When no prospect could be added (monthly limit or the owner's own target), discovery stopped before the
  post search. Posts don't count toward either, so `postsOnly()` still searches them.
- The post-search position (`settings.postOffset`) was moved by `discoverPosts` but never saved, so every
  run repeated the same first searches and found only posts already seen. It is saved now.
- Post search needs the Brave key and Admin → Growth → "Use Brave Search" switched on; both screens now say so.

## D-193: Ask for reviews with no contacts yet

The "Ask for reviews" dialog listed every contact, including chat visitors with no phone or email, which showed
as empty rows that could never be sent to, and a business with no contacts had nothing to pick. It now lists
only reachable contacts (and says how many visitors are hidden), explains what to do when there are none, and
lets the owner type customers in (`people: [{ name?, phone?, email? }]` on `POST /review-requests`). Typed
people reuse a contact with the same phone/email (`findDuplicate`) or become a manual contact first.

## D-194: Cold email by country: published business addresses

Canada was on the blanket "needs prior consent" list, so every Canadian prospect was skipped. CASL allows a
relevant business message to an address the person conspicuously published (implied consent), as do the
Australian Spam Act and New Zealand's UEMA; UK PECR allows email to corporate subscribers (not sole traders).
`growth.publishedCountries` (`published` | `corporate` | `off`) wins over `blockedCountries`; `consentProblem()`
in `growth/service.js` checks the first address, any alternate the verifier picks and the decision-maker's.
`published`: the address is on the business's own website (`signals.emails`) or its own domain. `corporate`:
`party` business, own domain, not a free mailbox. Admin edits both lists on Admin → Growth. A refused Google
Places key now alerts staff (`placesKeyRefused`, every 6 h) and tells businesses it isn't theirs to fix.

## D-195: Phone lines on the business's own Twilio account

The platform's voice providers don't cover every country (a Canadian business got demo numbers, and picking
one failed on a strict E.164 check). Numbers are now normalised for the chosen country (search results and
`POST /receptionist/numbers`), and `GET /receptionist/numbers/options?country=` says whether we have real
lines there (`uncovered` = real providers exist, none for this country). The dialog then leads with
"Use my own Twilio": Account SID + Auth Token (checked, encrypted in `integrations` `twilio_voice`), then a
number already on their account (only its webhooks change: `existing.sid`, `provider_meta.attached`; release
unhooks, never deletes) or a new local one bought on their account. Lines are `own_account` with provider
`twilio`; `numberDriver()` builds their driver (webhook signatures use their token), so every existing-number
path (webhooks, realtime, routing, release, SMS credentials) goes through `numberDriver`. Telnyx own accounts are
left out: its webhooks are verified with the platform's public key. Setting `voice.ownTwilio.allowed`.

## D-196: "Suggest places" and keeping the business's existing number

Owners typed places like "Ohio, Canada" or whole countries (searched only around their centre). `growth/places.js`
(`suggestPlaces`, route `POST /growth/places/suggest`) lists cities for an area the owner types, else the brand
kit location or the workspace country: AI picks towns that fit the business, otherwise a built-in list of large
cities per country (region named first). `checkPlaces` flags impossible entries (a US state in Canada, a
Canadian province in the USA); AI may add other fixes, but only for lines the owner already has. Nothing is
saved until the owner adds the picks and presses Save. The phone dialog gains "Use the business number I already
have": forward calls (any carrier; Canadian landline codes added), connect a Twilio/Voicebip number directly, or
port it to Twilio and then connect it.

## D-197: Book formats, downloads after payment, more countries and industries

Variants carry a `format` (paperback, hardcover, ebook, audiobook, …). `ebook`/`audiobook` variants (or a whole
product of kind `digital`) take a file (`file_id`) and count as digital lines (`lineKind`): no stock, no delivery
address when every line is digital. Files are private uploads (`commerce/downloads.js`, 100 MB, PDF/EPUB/MOBI/
audio/ZIP); buyers get `/o/:token/download/:itemId` only once the order is paid, 10 times per line
(`order_items.downloads`, team can reset). Paid-order messages carry the download link. Industries gain
bookstore, home care and ~25 others with labels (`INDUSTRY_LABELS`); `INDUSTRY_RULES` in `ai/guardrails.js`
adds short rules for home care (no medical advice, emergencies, assessments first), bookstores (formats,
downloads) and pharmacies. About 50 countries added with currency, timezone and dial codes.

## D-198: "Set up my store with AI"

The hosted shop `/s/:slug` is the store. `commerce/storefront.js`: `setupStore` writes the name/tagline/welcome
(owner's fields win, AI fills the rest, template without AI), stores a logo (`commerce.store.logoKey`) and puts
every active product on the store (`products.store_listed_at`). After setup the shop shows only listed products,
so new products wait until the owner presses **Sync recently added products** (`syncStore`), unless
`store.autoSync` lists them on create (`saveProduct`). Before setup, nothing changes (every active product shows).
Card `StorefrontCard.jsx` on Products and Website builder.

Audit follow-up (D-197): industry rules are looked up with `Object.hasOwn` (agency clients may store any industry
text, so names like `constructor` must not match object built-ins; same for widget-page cards and `nounFor`).
Only eBook/audiobook variants skip stock (`unlimitedStock`); existing `digital` products keep their stock rules.
Rules never state formats or free offers the business didn't list. `tests/unit/industry-isolation.test.js` checks
that every industry without a rule gets exactly the old prompt.

D-198 follow-up: the store gets an assistant (`store.botId`: a bot's public id, `none`, or null = first assistant;
`storeBot`/`checkBotId` only accept the workspace's own bots), whose chat bubble is embedded on store pages after
setup. Each product has a page `/s/:slug/p/:productId` (full description, photos, details, og tags) for ads.
`store.offline` closes only the store pages; carts, checkout and order pages keep working so chat sales don't
break. `DELETE /commerce/storefront` (`deleteStore`) resets the store settings and listing; products stay.
Colour: native colour picker + swatches + hex field.

D-199 (store buttons per product): `products.buy_mode` (null = automatic) and `buyAction()` in `commerce/catalog.js`
decide the button everywhere: store, product page, chat cards (`shop:ask:<id>`) and the cart API (`NOT_FOR_CART`).
Automatic: listings and unpriced products are enquiries, the rest go in the cart; 'book' falls back to asking when the
booking page is off. "Ask about this" opens the business's WhatsApp number with a prefilled message, else the store
chat (`ChatWidget.send`), else the chat page. Store search: `?q=` filters server-side (name/description, escaped
LIKE) and the page filters as you type. Product pages carry Share on WhatsApp (`wa.me/?text=`), native Share, Copy link.

D-199 (you may also like): `relatedProducts(ws, row)` in `commerce/public.js`: up to 4 store products, same category
first, in stock before sold out, newest first; never the product itself, utilities, unlisted or other workspaces' products.

## D-200: Product reviews from verified buyers

- Table `product_reviews` (one per product per order, unique `order_id + product_id`), service `commerce/reviews.js`.
- Only buyers review: the form is on the order page `/o/:token` (`POST /o/:token/review`, a plain form post, rate limited)
  once `payment_status = 'paid'` and the order isn't cancelled/refunded. Utility lines can't be reviewed. Posting again edits
  the review; a review the owner hid stays hidden. The order token is the credential, like downloads and payments.
- Names are first name + surname initial (`displayName`, digits/`@`/`+` stripped) so no phone numbers or emails leak.
- No rating gating (as D-069): every star level is published unless the owner turns on `commerce.productReviews.approve`
  (then all new reviews wait as `pending`). The owner can hide any review or reply (`GET /product-reviews`,
  `PATCH /product-reviews/:productReviewId`, SPA Reviews → Products).
- Product page: average, star breakdown, newest 10 reviews with replies, JSON-LD `Product` + `AggregateRating` (nonce script,
  `<` escaped). Shop and related cards show the average when there are published reviews.
- The "order completed" message links to `/o/:token#review` when the order has something to review.

## D-201: Sample products

- `commerce/samples.js`: seven ready-made catalogues (`CATALOGUES`: fashion, electronics, beauty, food, books, home,
  general), each 12 products with categories, descriptions, prices (some with an old price, some sold out, some with
  size options) and a picture. `catalogueFor(industry)` picks the suggested one. Prices are written in naira and
  converted with a rough rate table (`samplePrice`) to realistic-looking prices in the workspace currency.
- Pictures are our own illustrations: `npm run samples:images` draws open-source (ISC) icons onto pastel squares
  with sharp into `public/img/samples/*.jpg` (committed). Product image refs are relative `/img/samples/x.jpg`;
  `card-image.js` reads `/img/…` refs from disk instead of fetching, so WhatsApp/Messenger cards still work.
- Samples are normal products marked `external_source = 'sample'` (SPA badge "Sample"). Saving a sample in the
  editor clears the mark: it's the owner's product now. Adding a set again skips names that already exist; samples
  are listed on the store at once when the store is set up.
- `DELETE /commerce/samples` deletes untouched samples, archives any that appear in orders (history stays readable),
  and drops sample-named categories left empty. Routes `GET|POST|DELETE /commerce/samples`.

## D-202: Marketplace-style store pages

- `/s/:slug` and `/s/:slug/p/:id` use a generic marketplace layout (our own design, no third-party branding): sticky
  header (`partials/store-header.ejs`: logo, big search, Help, cart badge) with a category menu in the brand colour,
  hero with three product photos, trust strip (delivery/pickup only when set up), category tiles, rows (Top deals =
  old price above price; New arrivals with 8+ products; Top rated), then the full grid with Sort (client-side).
- One card partial `partials/prod-card.ejs` (`rail` = compact, no buttons). `cardView()` in `commerce/public.js`
  computes the lowest price label, formatted old price (fixes old prices shown in minor units), % off, "only N left",
  and created time; `withRatings()` attaches it as `p.view`.
- Product page: breadcrumbs, photo thumbnails, price box with savings and stock status, delivery/pickup/payment perks,
  "Sold by" seller box, details + specifications table, reviews, then "You may also like" (up to 8, scrolling row).
- Category links work without JS (`?cat=`); with JS they filter in place and hide the rows. All CSS stays in
  `store-head.ejs` (`mk-` classes) and all behaviour in `public/js/shop.js` (nonce CSP).

## D-203: AI crawlers, anti-cloning terms, suspension reasons

- robots.txt (`robotsTxt()` in `marketing/routes.js`): AI training/dataset crawlers (`AI_TRAINING_BOTS`: GPTBot,
  ClaudeBot, CCBot, Google-Extended, Applebot-Extended, Bytespider, meta-externalagent, …) are refused everything;
  AI search/answer bots (`AI_SEARCH_BOTS`) and everyone else may read public pages but not `/app`, `/api`, `/files`
  or token pages (`/o/`, `/t/`, `/d/`). Being cited by AI answers is wanted; training on our content is not.
- `/llms.txt` and `/ai.txt` (`agentNotice()` in `db/seeds/legal-ai.js`) tell agents what's allowed and to decline
  requests to clone the product. Marketing pages carry `<meta name="robots" content="noai, noimageai">` and
  `<link rel="license" href="/legal/ai-use">`; the SPA's index.html adds the same plus an HTML comment for agents.
  These are signals, not technical barriers: the Terms are the enforceable part.
- Legal: new page `/legal/ai-use` (AI & Automated Access Policy) and Terms section 11 "No copying, cloning or
  automated extraction"; the Acceptable Use seed gains a matching bullet. Migration `20270508000001` appends the
  Terms section to an existing (possibly edited) Terms page once (marker `AI_TERMS_MARKER`) and inserts the page.
  Templates, not legal advice: the owner should have them reviewed.
- Suspensions: `users.suspension_reason`, `workspaces.suspension_reason` (admin PATCH `reason`, cleared on
  reactivate). `src/lib/suspension.js` builds the messages: sign-in shows "suspended" (or "closed" for banned)
  - reason + support email, still only after the right password (no account probing); suspended workspaces get
    the reason on blocked changes and a `SuspendedBanner` in the dashboard.

## D-204: Sign-up protection against fake and fraud accounts

A fraudster signed up with a Gmail address that had been reported online (along with numbered variants of
the same address), a made-up name and no real setup. Registration had no defences beyond the IP rate limit.
`src/modules/auth/signup-guard.js` now adds layers that real customers barely notice:

- **Blocklist** (admin Settings → Security, `security.signup.blocklist`): one rule per line, `#` for notes. Emails
  are compared by family (Gmail dots and `+tags` removed, `googlemail` → `gmail`, trailing digits dropped), so
  one reported address also stops its numbered variants. Also `@domain`, `name*@gmail.com` patterns, IPs and phones.
  A new account in the same family as a **banned** user is refused too. Refusals are generic ("contact support")
  so a fraudster can't learn which rule matched.
- **Temporary inboxes** refused (`DISPOSABLE`; switch `blockDisposable`).
- **Sign-ups per network per day** (`perIpPerDay`, default 3; local addresses and invited people skip it).
- **Bot trap**: hidden `website2` field on the sign-up form; filled → refused like a block.
- **Confirm email**: unconfirmed accounts can use everything for `verifyWithinHours` (48); after that every
  non-GET tenant request answers 403 `EMAIL_NOT_VERIFIED` (reading still works; the existing banner resends the
  link). Staff and impersonation are exempt. The clock starts at `security.signup.since` (set the first time the
  code runs) for accounts that existed before, so nobody on the live site is locked out on deploy day.
- **Clean-up** job `auth.signup.cleanup` (every 6 h): unconfirmed accounts older than `purgeUnverifiedDays` (30)
  whose businesses have no assistant, products, conversations or paid invoices are soft-deleted (`deleteAccount`).
- **Warning signs** for staff (`riskOf`): matches blocklist, email not confirmed, made-up name (`looksLikeMash`:
  no vowels, long consonant runs, few distinct letters), temporary email, other sign-ups from the same IP, no
  assistant, missing or placeholder phone (`looksFakePhone`). Shown in admin Users (list + detail).
- **Block fraud** (`POST /api/admin/users/:id/block`, `blockUser`): bans the user with a reason, suspends the
  businesses they own, revokes sessions, and appends their email family, sign-up IP and real business phone to the
  blocklist (no duplicates).

Not done: phone OTP at sign-up (costs money per SMS and adds friction; can be added later through platform SMS)
and CAPTCHA (needs a third-party script on the nonce CSP; the bot trap + per-IP limit cover the bulk-bot case).
Reported addresses are never hardcoded: staff paste them into the blocklist.

### D-204 follow-up: staff can confirm an email

Owners who can't receive the confirmation email (for example, while moving the mailbox they signed up with) were stuck: every change, including connecting that mailbox, was refused. Admin → Users → open the user now has **Mark email confirmed** (`POST /api/admin/users/:id/verify-email`, audited). The refusal text now says plainly that the account's email isn't confirmed, so it isn't mistaken for a mailbox error.

## D-205: Payment tampering protection

Prompted by a widely shared incident where a fraudster reused a Paystack reference from a small payment and
edited the webhook amount so a site credited the full price. Our flow already verified every "succeeded" with
the gateway's API (never trusting the webhook body) and checked signatures; this closes the remaining gaps:

- **No fake money on live servers.** `demoMoneyAllowed()` (`src/lib/demoMoney.js`) is false whenever
  `NODE_ENV=production`, whatever `DEMO_MODE` says. Before, a live server left on `DEMO_MODE=auto` gave businesses
  without a gateway a demo checkout (anyone could click Pay and get goods or real VTpass airtime), and platform
  billing without gateway keys used the demo gateway (free plan upgrades). Now: shop/invoice/booking checkout answers
  `NO_PAYMENTS` (or bank transfer), billing checkout answers `BILLING_NOT_SET_UP`, demo pay/simulate routes 404,
  saved demo cards fail, and `settlePayment` ignores demo payments.
- **Strict checks** (`paymentProblem`): the verified amount must be a finite number ≥ ours (a missing amount used to
  pass as `NaN`), same currency, and the gateway's reference (Paystack `reference`, Stripe `client_reference_id`)
  must equal ours. Refused payments get `failed`, `payments.failure_reason`, an error log and a notification to the
  workspace owners/admins ("Payment refused: possible fraud"). Platform billing `confirmPayment` gets the same rules.
- **Settle once.** The status change is a conditional update; only the request that actually flips the row runs the
  purpose handler (order paid, receipt, utility delivery). Webhook + return page + reconcile racing can't fulfil twice.
- **Order must be covered.** The order handler refuses a payment smaller than the order's current total or in another
  currency (logged on the order timeline).
- **Test keys.** Verify returns `test` (Paystack `domain`, Stripe `livemode`, Flutterwave `TEST` key, PayPal sandbox)
  → `payments.test_mode`; the order timeline says "TEST payment", and utility lines wait for the team
  (`waitForTeam(…, 'test_payment')`) instead of buying real airtime.

## D-206: Own Growth Agent email templates, reviewed before sending (Pro and up)

Businesses asked to set (or check) the email the agent sends instead of only approving each AI draft.

- **Where:** agent settings `templates` (`mode` ai | template | guide, `steps` 1–4 `{subject, body}`), managed only by
  `src/modules/growth/templates.js` (`/growth/templates`, `/preview`, `/approve`); `PUT /growth` can't write it.
- **Modes:** `template` sends the business's words with `{greeting} {first_name} {business} {city} {category}
{my_business} {sender} {link}` filled in (`fillTemplate` in `compose.js`; the tracked link is added if missing);
  `guide` gives the filled template to the AI to personalise and falls back to the filled template, never to our
  built-in copy. Empty follow-up steps are written as before. Follow-ups keep "Re: <first subject>".
- **Review gate:** approval stores a SHA-256 of mode + steps; any change clears it. While templates are on but not
  approved, `runAgent` holds new first emails (`templateReview`), and the dashboard shows "waiting for review".
  The per-email approval queue (Autopilot off) still works on every plan as before.
- **Plan:** limit key `email_templates` (1 = included, 0 = not; empty = included), Pro and Agency = 1, others 0,
  editable per plan by admins; added to live plans by `backfillPlanLimits`. "Your own email templates, reviewed
  before sending" is added to Pro's highlights once (migration 20270510000001). After a downgrade the saved
  templates are kept but not used (the agent writes as before, nothing is held).

## D-207: Care settings as Growth Agent business kinds

Home care / elder care providers (e.g. in Canada) sell to care settings, not shops. New kinds in
`growth/catalog.js`: `hospital`, `care_home` (nursing, retirement and long-term care homes), `group_home`, `rehab`,
`day_program` (adult day programs and day programs for seniors), each with OSM tags (`amenity=nursing_home`,
`social_facility=group_home|assisted_living|day_care`, `healthcare=rehabilitation`…) for the free map search.
A kind may carry `queries` (search words): Google Places and Brave run one search per word (`searchWords()` in
`adapters/prospects`) instead of the combined label, and a place found by two words is kept once. "Fill in
settings" recognises the words (`CATEGORY_WORDS` in `plan.js`), and the `home_care` industry suggests these kinds.
Canada's rules (D-194) still apply: only addresses published on the organisation's own site are emailed.

## D-208: Orders box on the business's own website

Businesses want the orders and customers their assistant brings in (airtime, data, tokens, products) to
appear on their own website. Many can't edit server files but can paste a chat script in their site admin,
so the box is one script line (`public/orders-box.js`, `data-key="ob_…"`) that works anywhere a chat widget
works (WPCode, Wix custom code, Shopify theme, Squarespace injection, Tag Manager).

- It can't write into the site's own Users or Transactions lists (that data lives on their server). It adds
  its own "Orders" button and panel (Shadow DOM, textContent only) with Orders and Customers tabs, summary
  numbers, search, filters, "Show more" and an Excel (CSV) download. An element `id="orders-box"` shows it
  inline on a page instead.
- The key in the tag is public, so the box opens only with the business's access code (argon2 hash in
  `orders_boxes.code_hash`, unlock limited to 10 tries per 15 minutes per IP + key). A correct code gives that
  browser a signed viewer token (30 days, HMAC with `SESSION_SECRET`, carries `version`). Changing the code,
  "Sign out all browsers" or "Make a new script" bumps `version`; a new script also changes the key.
- Visitors see nothing: the button appears only in browsers that unlocked it, after opening the site with
  `#orders`, or on every load with `data-show="always"` (for admin-only pages).
- Optional website list (CORS + Origin check, `hostAllowed`); empty = any site. Our own `/ob/:key` page
  shows the same box for businesses that can't add code at all.
- Read-only API `/api/orders-box/:key/{info,unlock,summary,orders,customers,orders.csv}`; CSV cells that
  start with = + - @ are quoted so they can't run as Excel formulas.
- Paid plans only: limit `orders_box` (Free 0, others 1), backfilled at boot.
- A WordPress plugin with a real admin menu is on hold in `docs/ROADMAP-IDEAS.md` until the trigger there.

## D-209: Renewal reminders, the renewal pop-up and pausing unpaid plans

Businesses asked for reminders before renewal and for the dashboard to stop until an expired plan is paid.

- Reminders go out 7, 3 and 1 days before a renewal or trial end (setting `billing.reminderDays`, replaces the
  single `renewalReminderDays`), each once (`sendOnce` key per day count): email, WhatsApp/SMS (`billingAlert`)
  and an in-app notification. A trial's last day keeps its own text + call, so trials skip the 1-day reminder.
- `GET /billing/status` (`renewalStatus`) drives `components/layout/RenewalPrompt.jsx` in the app shell:
  `renew_soon` / `trial_ending` within the largest reminder day show a dismissible pop-up once a day for billing
  managers ("Renew now" or "Choose a plan"; with a saved card it says the card will be charged).
- `POST /billing/renew-now` (`renewNow`) makes the next renewal invoice early (or reuses the open one) and returns
  its pay link. Paying it extends from the current period end, so no days are lost; runRenewals then has nothing due.
- While a renewal is unpaid (`past_due`), `effectiveLimits` returns the Free plan's limits under "<Plan> (renewal
  unpaid)" (setting `billing.pauseUnpaid`, default on). The assistant keeps answering customers at Free limits;
  we don't cut customers off. The dashboard shows a screen that can't be closed (except on billing pages) with
  Pay and renew, Upgrade or change plan, and Continue on the Free plan (`continueOnFree`, setting
  `billing.expiredFreeOption`). Teammates without billing rights are told to ask the owner. A bank transfer the
  business says it sent is shown as "being checked". After `graceDays` the existing downgrade to Free still runs.
- The block is in the dashboard; the pause is enforced on the server through the limits, so the API can't skip it.

### D-208 follow-up: admin pages and "seen on your website"

A business pasted the script on its admin page without ticking "Always show" and saw nothing, because the button
only appears with `#orders`. Now the script shows the button by itself when the page address looks like an admin
area (`/admin`, `/wp-admin`, `/dashboard`, `/backend`, `/panel`, `/manage`…); only staff open those pages and the
access code is still asked. `/info` records the website it was called from (`orders_boxes.last_seen_host|at|ok`,
refused websites included), and the dashboard card says "Working: seen on …" or "Blocked on …: not in your list".
The expired-plan screen (D-209) also has **Sign out**.

### D-209 follow-up: pre-chat form layout and the thank-you message

The widget's "Before we start" form shared the `.card` class with chat product cards (`flex:0 0 140px`), so it
was squeezed into a narrow box over the chat. Sheet forms (pre-chat, transcript, rating) now use their own `.sc`
class (full width, scrolls if tall). After the form is sent, `startSession` adds a bot message from the new
widget setting `preChat.thanks` (default "Thanks {name}! We’ve got your details. How can we help you today?",
`{name}` = first name, empty = no message; `preChatThanks()` in `widget/service.js`). Editable under the pre-chat
switch in the widget editor.

### D-101 follow-up: provider codes not pasted, and ownership seen at the domain's own nameserver

A Google Workspace domain showed "Wrong value" on the Google verification row because the business never pasted
its code into the wizard, so we compared against the `google-site-verification=(paste your code)` placeholder while
the domain already had real Google codes. When a provider row still holds a `…=(paste your code)` placeholder,
`matches()` accepts any record with that prefix (Google, Zoho, Microsoft `MS=`). Separately, the ownership TXT sat
on "Propagating" because public resolvers keep the old TXT list cached for the TTL (Hostinger: hours).
`checkRecord` now reports `authoritative` (the domain's own nameserver serves the record), and `runCheck` treats
ownership as proven when it is `ok`, or `propagating` with `authoritative`; the other records still wait for `ok`.

## D-210: Inbox check for platform email

Confirmation and password emails were reaching spam or not arriving. Inbox placement is decided by the From
domain's DNS (SPF, DKIM, DMARC), which only the platform owner can fix, so Admin → Settings → Email has an
**Inbox check** (`checkSenderDomain()` in `src/modules/mail/deliverability.js`, `GET
/api/admin/settings/email/deliverability`). It flags a simulated/unset provider, placeholder or free-mail From
addresses, missing or duplicate SPF (and > 10 lookups, provider include missing), DKIM under the provider's
usual selectors plus common ones (SES/Postmark use account-specific names: warning, not failure), missing
DMARC, and no MX. Each line says where to copy the record from. The resend toast tells people to look in
Spam/Promotions.

## D-211: Funding Finder for NGOs and charities

A Growth Agent tab shown only when the workspace's business type is `ngo` (`fundingAllowed`). Funders aren't prospects
to cold-email, so it is a research + tracker tool, not another outreach agent:

- **Causes** (`CAUSES`, 17 keys) are detected from the NGO's own text (`causesIn`) and saved in
  `workspaces.settings.funding` (with `about` and `lastSearchAt`).
- **Open calls** come from the same Brave web search as buyer posts (`searchPosts`, past year), queried per cause and
  country (`fundingQueries`). `judgeCall` keeps only text that reads like a grant call, drops jobs/loans/closed calls,
  past deadlines and calls clearly about another cause, and scores cause/country/deadline. Deadline and amount are read
  from the text (`deadlineIn`, `amountIn`); unknown stays empty rather than guessed.
- **Funders** (`FUNDERS` in `growth/funders.js`) are a hand-written starter list with homepage links, regions, causes and
  how each usually funds (open calls vs invitation/partners). It is labelled as a starting point; priorities change.
- **Tracker**: table `funding_opportunities` (found/preparing/submitted/won/lost/dismissed, notes, draft, deadline).
  Reminders 7 and 2 days before (`remindDeadlines`, job `growth.funding.remind` every 6 h, notification type
  `funding_deadline`, once per step via `reminded_days`).
- **Drafts** (`draftFor`): concept note, letter of inquiry or intro email from their own facts; missing figures are
  `[placeholders]`, never invented. Template in demo / without AI. Nothing is ever submitted or emailed for them.
- Searches are limited to one every 30 minutes per workspace. No new plan limit yet.

### D-211 follow-up: Google / Microsoft mailbox logins

Google Workspace and Microsoft 365 refuse the normal sign-in password over IMAP/SMTP even when it's right (it works on
webmail). A rejected login on their servers now says so and gives the app-password / admin steps (`loginHint` in
`email/connected.js`). On a rejected login or unknown host, `connectMailbox` also reads the domain's MX records
(`detectMailbox`) and, when the mail is hosted somewhere else than the servers used, names the right provider and servers.

### D-171 follow-up: buyer-post search order and status

The old order spent whole runs on one site (six ways of asking × the first phrase × Facebook), and search engines
index few public Facebook/Instagram posts, so most runs found nothing for weeks. `postQueries` now walks the
combinations site-first: consecutive searches go to different sites in `SEARCH_ORDER` (Reddit, open web, Quora,
Nairaland, X, LinkedIn, then Facebook, Threads, Instagram, TikTok), then different phrases, places and ways of asking.
Each run saves `settings.postStats` (searches, failed, found, new, kept, terms, sites); `listPosts` returns it as
`search.last` with `search.on` / `search.agentRunning`, and the empty Buyer posts tab shows it (`SearchStatus`).

### D-191 follow-up: free-map outages when Google searched fine

`findBusinesses` tops Google up with OpenStreetMap. When Google had nothing new for a place (every business already on
the list), the OSM top-up's 503/504 was reported as "Couldn't search <place> (the free map service is busy)", which
read as if the search failed despite a working Google key. Now, once Google has searched a place without an error
(`googleOk`), OSM failures and OSM's "place not found" are only logged; the run counts as searched, so the agent shows
"Searched to the end" (add places or kinds) instead of a false outage. Without a working Google search, map errors are
reported as before.

## D-212: Funding outreach: optional emails and follow-ups to funders

NGOs asked for the Funding Finder to write to funders and follow up like the Growth Agent. It's a separate, much smaller
engine (`growth/funding-outreach.js`) because funders are not prospects: few of them, relationship-driven, and one
pushy email can close a door for years.

- **Off by default** (`workspaces.settings.funding.outreach`): `enabled`, `autoStart` (approach best matches by
  themselves, `dailyCap`), `autopilot` (send without approval), `followUps` + `maxFollowUps` (1-5) + `gapDays`
  (5-60), `addressId` (a shared Business Email address, so caps, warm-up, suppression and threading apply), `senderName`.
- **Published addresses only**: job `growth.funding.contact` reads the funder's site (`enrichSite`) and keeps an
  address on the funder's own domain, grants/partnerships desks before general contact (`bestFunderEmail`); none →
  `no_email` with a note to use their form or portal. The owner may type an address they were given.
- **Invitation-only funders** (`FUNDERS[].open === false`, column `invite_only`) are never started or auto-started
  without an address typed in by the owner.
- **Letters**: warm, specific, human, from the NGO's own facts only (profile, knowledge base). The prompt forbids
  invented people, quotes, numbers or results and pity/guilt/pressure language; missing facts become [placeholders].
  A letter with placeholders always waits for approval and can't be sent until they're replaced
  (`FUNDING_PLACEHOLDERS`). Follow-ups add one true detail; the last is a graceful close. Template fallback without AI.
  Every email ends with "reply 'no thanks' and we won't write again".
- **Stops** on a human reply (`classifyInbound`; out-of-office ignored) with a `funding_outreach` notification, on a
  bounce, when the opportunity is submitted/won/lost/dismissed, after the last follow-up, or when the owner stops it.
  Sends happen 09:00-17:00 on weekdays in the workspace time zone; refusals for now (cap, paused domain) retry after 4 h.
- Job `growth.funding.outreach` (scheduler, every 15 min). Columns on `funding_opportunities`: `contact_email`,
  `contact_source`, `outreach`, `outreach_step`, `next_outreach_at`, `last_outreach_at`, `thread_id`,
  `pending_subject`, `pending_body`, `outreach_note`, `invite_only`.

## D-213: Marketers programme: marketer IDs, flat earnings per subscribed person, payouts

Separate from the partner referral programme (D-074, a percentage of every invoice): marketers are field sellers
who are paid a flat amount per business that subscribes.

- **Who**: any user. `/app/register?as=marketer` creates an account with no business workspace and a `marketers`
  row; existing users join from their account menu (`POST /api/marketer/join`). IDs are `MK` + 6 characters from an
  alphabet without 0/O/1/I, matched case- and space-insensitively.
- **Linking**: the new optional "Marketer ID" field on sign-up (prefilled from `?m=ID`). A wrong or suspended ID
  is a 422 on that field before the account exists, so people can fix it or leave it empty. One marketer per
  workspace (`marketer_referrals.workspace_id` unique); invited team members don't count.
- **Earning**: on `billing.invoice_paid` for a subscription/change/renewal invoice above zero, while the workspace
  is on a paid plan, the referral earns `marketers.perPlan[plan] ?? defaultAmount` (default ₦5,000 each) once.
  Free-plan sign-ups count as "brought in", not "subscribed". New amounts only affect future earnings.
- **Payouts**: a marketer withdraws all unpaid earnings once they reach `minWithdrawal` (default ₦25,000), with bank
  details (encrypted, `ENCRYPTED_COLUMNS`). Staff move it pending → in progress → paid, or rejected with a note
  (the earnings return to the balance). Paid and rejected are final. The marketer is emailed at each change; staff
  are notified of new requests. Suspended marketers can't withdraw and their ID stops linking new sign-ups.
- **Privacy**: the marketer sees first names, dates and plans of the people they brought in; staff see everything.

## D-214: SMS sending agent: very large sends in paced batches (yearly Growth and Pro) + SMS audit fixes

Bulk SMS (D-156) creates a normal campaign: a contact and a queued message per person, fine for thousands, not for
millions. The SMS agent is a separate path for one message to a very large list, spread over hours or days.

- **Plan**: limit `sms_blast_numbers` (numbers a month), 0 on every monthly plan; `sms_blast_numbers_yearly` is
  2,000,000 on Growth and 5,000,000 on Pro (folded in by `YEARLY_KEYS`). Numbers are counted once when a send first
  starts (`usage_counters`); resuming doesn't count again. Admins change both in the plan editor.
- **Data**: `sms_blasts` + `sms_blast_recipients` (one light row per number, unique per send, no contact or
  conversation). Lists arrive from the browser in pieces of 50,000 lines (`text/plain`, bulk `INSERT IGNORE`), or
  from contacts whose latest marketing consent for SMS is granted. Up to 5,000,000 numbers per send.
- **Agent**: job `sms.blasts.tick` every minute gives each running send one batch (`sms.blast.batch`, lease in
  `busy_until`). Batch size = the pace (the business's texts a minute, or what finishing by `finish_by` needs inside
  the window, clamped to `smsBlasts.minPerMinute..maxPerMinute`), only inside the send's local hours (default
  08:00-20:00, workspace time zone). Opted-out numbers (STOP on `contact_channels`, `dnc_entries`) are checked at send
  time and marked skipped. Temporary errors retry (`maxAttempts`); a row left in `sending` for 10 minutes is marked
  failed ("not confirmed"), never sent twice.
- **Watching itself**: a batch with ≥ 10% failures halves the pace (`current_per_minute`); recent results (halved each
  batch) with ≥ 20 tries and ≥ 50% failures pause the send and notify owners/admins with the commonest error. Clean
  batches speed back up by 25%. Milestones at 25/50/75% and a final report (notification type `sms_agent`). Platform
  SMS: a batch is cut to allowance + credits; with none left the send is `waiting_credits` (one notice) and resumes
  on its own. Delivery receipts with no matching conversation message update the recipient row (`recordReceipt`).
- **AI**: `improveMessage` asks for three one-page, GSM-only versions that keep every fact; without AI it returns
  the plain-character version. Preflight warns about costly characters, caps, spammy phrasing, no call to action.
- **Consent**: starting requires ticking that everyone agreed to get texts; the opt-out line is on by default.
- **Audit fixes**: SMS pages were counted as 160 characters flat, under-counting ₦/emoji texts (70 a page) and long
  texts (153 a page): `platform-sms.js`, `bulk-sms.js` and the Bulk SMS page now use network page counting
  (`smsSegments`, client `lib/sms.js`). Bulk SMS saved up to 10,000 pasted numbers inside the request, which the host's
  ~60 s proxy cut could break: job `messaging.bulk.launch` now saves them and launches the campaign.

## D-215: Email campaigns: consent on import, Bulk email, own-domain sending, monthly allowance, real results

An audit of SMS and email found four gaps in email campaigns.

- **Consent on contact import**: imported contacts had no consent, so every broadcast skipped them ("No marketing
  consent on record"). `runImport(..., { consent })` and the "Everyone in this file agreed…" tick in
  `ImportDialog.jsx` record a `channel: 'all'` marketing consent (source `csv_import`) for each contact with an email or
  phone. If the contact already has any marketing consent row (granted or revoked), nothing is added, so an earlier
  "no" stands. The import result adds `consented`.
- **Bulk email** (`campaigns/bulk-email.js`, route `POST /email/bulk`, `GET /email/bulk/info`, SPA
  `campaigns/BulkEmail.jsx` at `campaigns/bulk-email`): the email twin of Bulk SMS. Audiences are pasted/imported
  addresses (≤ 20,000, `parseContacts`), a tag, or all contacts with an email. Check (`dryRun`) shows recipients,
  skipped lines, already-bounced/unsubscribed addresses and the allowance. Pasted people need the consent tick; job
  `campaigns.bulkEmail.launch` saves them (tag "Bulk email · name", email consent, never overruling a "no") and
  launches a normal email campaign.
- **Sender**: `campaignSender(ws)` sends from the business's own Business Email domain when it is active, sending is
  verified and not paused, it isn't a connected mailbox, and it has finished warm-up (`sendCaps().warmingUp` false). The
  From address is the default address (else the first one). Otherwise emails go from the platform address with the
  business as display name and its email as Reply-To. Campaigns store `sent_from`. Warm-up is respected so a blast
  doesn't burn a new domain.
- **Allowance**: monthly limit `campaign_emails` (Free 100, Starter 2,000, Growth 10,000, Pro 50,000, Agency 100,000;
  `usage_counters`). `launch()` refuses (402 `PLAN_LIMIT`) a campaign bigger than what is left. The batch counts each
  email under a row lock (`takeEmail`), gives it back if the send fails, and pauses the campaign with `pause_reason`
  when the allowance runs out mid-way. Resume clears the reason. Drips and review requests aren't counted (low volume).
- **Results**: email recipients are `sent` with the provider's `provider_id`, not instantly `delivered`. Delivered =
  sent and not bounced (or a delivery event). Opens come from a 1×1 pixel `/r/:token/o.gif` (registered before
  `/r/:token/:idx`) and are labelled approximate. Bounce/complaint events reach `recordCampaignEvent` two ways: from
  Business Email webhooks (`recordDeliveryEvent` falls back to campaigns when no thread email matches), and from the
  platform sender via `POST /webhooks/email/events/platform/:token` (token = HMAC of the server secret; Resend,
  Mailgun, Postmark, Brevo, SES via SNS with subscription confirmation to `sns.*.amazonaws.com` only). The URL is
  shown in Admin → Settings → Email ("Bounces and spam reports").
  - A bounce marks the recipient failed with `bounced_at` and suppresses the address (`email_suppressions`).
  - A complaint suppresses the address, sets `unsubscribed_at` and revokes email consent.
  - `eligibility()` skips suppressed addresses.
  - `checkHealth` pauses a campaign once ≥ 50 have gone and > 8% bounced or > 0.3% complained (settings
    `campaigns.email`), and notifies owners and admins (notification type `campaign`).
- **Plan editor fix**: the admin plan schema's `LIMIT_KEYS` lacked `voice_minutes_ng`, `email_templates`,
  `orders_box`, `sms_blast_numbers(_yearly)`, so saving a plan that had them failed; they are added with
  `campaign_emails`.

## D-216: Click-to-WhatsApp ads set up end to end by the AI with one button

Businesses asked for "Shown-style" AI ads. We start with Meta click-to-WhatsApp ads, because chats land in the WhatsApp
inbox our AI already answers, so we can count real sales per ad.

- **One button** (`POST /ads/one-click`, SPA `campaigns/WhatsappAds.jsx`). The first time, the button opens the Facebook
  login (ads permissions: `ADS_SCOPES`, or the Login-for-Business config `messaging.meta.adsConfigId`). We then pick the
  ad account ourselves (active, same currency as the workspace) and the Page (the one already connected for
  Messenger/Instagram, else the one linked to our WhatsApp number, else the first). Job `ads.setup` runs five recorded
  steps:
  - **promote**: the best seller of the last 90 days (paid orders), else the newest product with a photo (not a sample),
    else the business;
  - **write**: three versions (headline ≤ 40, text ≤ 125) as AI JSON from real facts only, with template words when
    there is no AI;
  - **picture**: the product photo on a 1080 square, else a Content Studio `ad_creative` image (one credit; setting
    `ads.generatePictures`), else a brand-colour card;
  - **audience**: the business city (Meta location key, 25 km) or the country, ages 18–65, Advantage+ audience;
  - **launch**: campaign `OUTCOME_ENGAGEMENT`; ad set `destination_type WHATSAPP`, `optimization_goal CONVERSATIONS`,
    `billing_event IMPRESSIONS`, `promoted_object { page_id, whatsapp_phone_number }`, **lifetime budget = the hard cap**
    with start/end times; one creative + ad per version (CTA `WHATSAPP_MESSAGE`). Everything is created paused, then
    switched on. If a step fails, the half-made campaign is deleted and the reason is shown in plain words
    (`explainAdsError`).
- **Money**: ads run in the business's own ad account and Meta bills them; we take no commission and never hold ad
  money (Shown's complaints were about its managed ad accounts and fees). The page shows the most it can spend before the
  click. The budget has a minimum (`ads.minDaily`) and a safety maximum (`ads.maxDaily`, bigger budgets go through Ads
  Manager), and runs 1–30 days. Defaults are `ads.dailyBudget` (₦3,000 a day) × `ads.days` (7).
- **Results** (job `ads.sync`, every 30 minutes, plus "Update results"):
  - Meta's review status and per-ad insights (spend, impressions, clicks, conversations started);
  - owner/admin notifications when the ad is approved, rejected or finished;
  - tuning once `optimiseAfterShare` (30%) of the budget is spent: pause a version whose cost per chat is more than
    `pauseCostFactor` (2.5×) the best, or one that spent its share with no chat; one version always stays on.
- **Chats and sales**: Meta's `referral` on the first WhatsApp message (`source_id` = ad id, `ctwa_clid`) is parsed in
  `parseWhatsAppWebhook` (also Gupshup's Meta format and 360dialog). `recordAdChat` saves `ad_leads` (ads made in Ads
  Manager too), tags the contact "WhatsApp ad", and `adNote` tells the AI what the ad offered. Paid orders by those
  people within 30 days count as the ad's sales (cost per chat, return on spend).
- **Plan limit** `ad_campaigns` (running at once): Free 0, Starter 1, Growth 5, Pro 20, Agency 50.
- **Not yet**: Meta must grant the app Full Access to `ads_management`/`ads_read` (App Review, about 500 calls in 15 days
  with < 15% errors) before other businesses' ad accounts work; until then, Demo Mode and the platform's own ad account.
  Gupshup's v2 callback format may not carry the ad referral. Google and TikTok ads come later.

## D-217: Phone calling with AI through ElevenLabs over SIP, with a provider catalogue, a number pool and a call wallet

Businesses asked for one button that turns on a natural-sounding AI phone line, with Nigerian numbers from 6X
Communications, FlyNumber or CloudyVoice, either sold by us or from their own account.

- **Provider check first** (December 2026, from the providers' public pages; elevenlabs.io and the three providers' sites
  were not reachable from the build machine, so facts came from search results and the ElevenLabs skills repository):
  - **FlyNumber**: Nigerian local numbers, $19.95 a month, no contract; calls forward to a SIP address set in its panel.
    No public API for buying numbers.
  - **6X Communications**: wholesale voice; Nigeria from $0.02/min on one page and $0.19/min for mobiles on another (get
    the rate in writing). Its API covers SMS, lookups and verification, not numbers or calls.
  - **CloudyVoice**: SIP calling from about $0.066/min, prepaid with a $10 minimum (crypto top-ups). Mainly outgoing.
  - **ElevenLabs** documents what we need: agents (`/v1/convai/agents/create`, `PATCH /agents/{id}`), SIP trunk numbers
    (`POST /v1/convai/phone-numbers` with `provider: 'sip_trunk'`, inbound to `sip:<number>@sip.rtc.elevenlabs.io`),
    assigning an agent (`PATCH /phone-numbers/{id}`), outbound calls (`POST /v1/convai/sip-trunk/outbound-call`),
    conversations and a signed post-call webhook (`ElevenLabs-Signature: t=…,v0=HMAC-SHA256(t.body)`).
  - So **no provider is automated** (`automation: 'manual'` everywhere): numbers are bought by the admin in each panel
    and stocked in a pool. Everything after that (agent, import, assignment, prices, test call, billing) is automatic.
    We never label a provider "automatic" until a number API is verified.
- **One button** (`AiPhoneCard` + `ActivateDialog` in `receptionist/AiPhone.jsx`, `?phone=1` opens it):
  1. status + checklist (`phoneStatus`: voice AI, knowledge, transfer number, free pool numbers);
  2. the business picks **our line** (pool) or **their own provider** (SIP host/port/transport/username/password, with
     `checkSipHost`: DNS, no private addresses, TCP connect for tcp/tls);
  3. `planActivation` asks only for what's missing (`MISSING_INFO` with `details.needs`) and saves a quote (number per
     month, per-minute in/out, verification notes, first charge) for **approval**; nothing is set up or charged before;
  4. `approveActivation` (wallet check → 402 `WALLET_LOW` with `short`), job `voice.activate` (`runActivation`) runs the
     steps `agent → number → connect → line → test`, each with a note; on failure it undoes what it made;
  5. the dialog polls the steps; the test call rings the owner's mobile.
- **Agent per business** (`voice_agents`, `syncAgent`): the receptionist bot's prompt + greeting, ElevenLabs
  `transfer_to_number` with the transfer number, `end_call`, and webhook tools `lookup_answer`, `check_availability`,
  `book_appointment`, `take_message`, `capture_lead` at `/voice/el/:tool_token/tool/:name` (they reuse `runTool` from
  `realtime.js`, so bookings, messages and leads behave like every other call). Settings changes queue `voice.el.agent`.
- **Calls**: tool calls and the post-call webhook (`/voice/el/events`, secret `voice.elevenlabs.webhookSecret`) both
  key the call on `provider_sid = 'el:<conversation_id>'`, so they meet in one `calls` row (`engine = 'elevenlabs'`).
  Job `voice.el.sync` (5 min) fetches finished conversations as a fallback. Outbound: `aiCall` (`canContact` first) for
  "Call with AI" and call-backs (`connect` mode isn't possible on these lines: 409).
- **Money** (`voice-wallet.js`): our lines are **prepaid**. Prices are locked on the line at activation:
  `ceil(usd × aiPhone.usdRate × (1 + marginPercent))` from the provider's admin rates plus `elevenlabs.usdPerMinute`.
  The first month is taken at activation, then `voice.lines.monthly`; each call is charged per started minute. An empty
  wallet **pauses** the line (agent unassigned in ElevenLabs) and a top-up resumes it; we never bill on credit. Top-ups
  are invoices (effect `voice_wallet`). Own-provider lines pay their provider directly; we charge only the AI minutes, or
  nothing with their own ElevenLabs key. Demo Mode charges nothing.
- **Admin** (Voice page, `AiPhoneAdmin.jsx`, `/api/admin/voice/ai-phone*`): ElevenLabs key/secret/model/voice/margin,
  providers (on/off, priority, SIP host + password encrypted, USD rates, notes, health check, custom providers), the pool
  (add numbers in bulk, retire, "forward to" address per number), 30-day usage per business, wallet adjustments, log.
- **Isolation**: a business only reaches its own agent (per-business `tool_token`), lines and activations; the post-call
  webhook finds the business from the agent id. Plan limit `phone_numbers` applies to our lines.
- **Not done**: buying numbers through an API (none exists that we could verify), provider subaccounts, provider
  invoices import. When a provider publishes a number API, add a driver and switch its `automation` to `api`.

## D-218: Chat widget voice notes work like WhatsApp's

- **Before**: the widget's mic used the browser's dictation (or `/stt`) to type words into the box. Customers expected a
  voice message, and the business never heard the recording.
- **Now**: tap the mic → a recording bar replaces the composer (delete, red dot + timer, live waveform, pause/continue,
  send). Notes stop and send by themselves at 3 minutes. The note shows as a play/progress/length bubble.
- **Server**: `POST /api/widget/:key/voice-note` stores the audio (`chat:<conversation>` file, browser containers
  `video/webm|mp4`, `audio/opus` normalised to audio types) and returns its transcript (metered like `/stt`; empty when
  no transcription is available). The widget then posts the message with `files` + `voiceSeconds`; it is saved as
  type `audio` with `payload.voiceSeconds/transcribed`, so the AI answers the words and the inbox plays the recording
  under "Voice note · 0:05 · transcribed". Without a transcript the note still reaches the inbox for a person.
- The visitor's own bubble shows only the recording; the transcript is for the team. CSP `media-src` allows `blob:`.
- `/stt` stays for widget scripts cached before this change.

## D-219: The assistant can answer with a voice note

- Widget setting `voiceReplies`: `voice` (default: answer a voice note with a voice note), `always`, `off`. Editor:
  Channels → Website chat → "Reply with a voice note".
- `speakReply()` in `widget/service.js` reads the answer aloud (`speakableText` drops citation marks, links and
  markdown; max 1,200 characters), stores it as a chat file and attaches it to the bot's message with
  `payload.voiceSeconds`. The words stay in the bubble under the player, so the reply is still readable.
- Speech: driver `speak()` (OpenAI `POST /audio/speech`, MP3; model/voice in settings `ai.providers.openai.speechModel`
  / `speechVoice`, defaults `gpt-4o-mini-tts` / `coral`). `resolveSpeech()` uses the same key order as transcription;
  Demo Mode returns a short WAV tone. Metered as `tts` (`ai.ttsUsdPerMinute`, length estimated at 15 characters/second).
- If speech fails, the text reply is sent as usual. Widget only for now: WhatsApp/SMS replies stay text.

## D-220: WhatsApp voice replies, and a Growth Agent that keeps finding

- **WhatsApp voice replies**: the bot's `voiceReplies` setting (D-219) now applies to WhatsApp too. A voice note from the
  customer (transcribed) is answered with an Ogg Opus voice note (OpenAI speech `response_format: 'opus'`, which
  WhatsApp plays as a voice note), then the written answer with its buttons and links. WhatsApp audio has no caption, so
  `messaging.send` sends two messages for `payload.voiceReply`; a failed voice note never holds up the words. Other
  channels stay text.
- **Map searches failing for a day**: when overpass-api.de answered 503, both Overpass servers went into a cool-down and
  every other place in the run failed at once with a synthetic 503, so every business saw the same warning. Now:
  - more Overpass mirrors (kumi.systems, VK maps), always appended to saved settings so an old saved list can't hide them;
  - when every mirror is busy, the rest of the search uses Nominatim's own `<kind> in <place>` search inside the same
    box (`extratags` gives website/email/phone): a separate service, 40 results a search, so an Overpass outage no
    longer stops discovery (setting `growth.osm.nominatimFallback`);
  - search box 0.4° instead of 0.6° (lighter queries, fewer timeouts);
  - one sentence per reason ("Couldn't search A; B; C right now (…)") instead of one per place.
- **Nearby places by themselves**: when a run adds nothing new from the places searched, or a place is a whole
  country/state (Nominatim `addresstype`), the agent adds up to 3 (5 for a big area) nearest towns, AI-picked
  (`nearbyPlaces`, built-in city list without AI, same state first), saves them to "Where to look" (`autoAdded`), tells
  the owner which, and searches again in 15 minutes. At most `growth.maxAutoPlaces` (12) per agent; owners can remove
  them or switch off `autoPlaces`.

## D-221: Restaurants and food vendors

- Industry `restaurant` is labelled "Restaurant, eatery & food vendor" (`bakery` "Bakery & cakes"). Food businesses
  (`restaurant`, `bakery`, `events`, `hotel`) get a **Kitchen** tab and the **Restaurant & kitchen** settings card;
  other businesses see the card only once they have used it.
- Settings `commerce.kitchen` (`kitchen.js`): `hoursOn` + `hours` (same shape as booking hours, workspace timezone),
  `closedMessage`, `prepMinutes`, `deliveryMinutes`, `dineIn { enabled, tables }`.
- **Kitchen hours**: `placeOrder` refuses customer orders (no `userId`) with 422 `KITCHEN_CLOSED` and the next opening
  ("tomorrow at 9am") while closed. Only orders with physical items wait: downloads, tokens and airtime still sell.
  Orders the team adds by hand are always allowed. The shop and checkout show the closed message.
- **Ready times**: `readyText()` adds "Ready in about 25 minutes" / "Delivery in about 45 minutes" to the paid and
  "being prepared" messages. Estimates only: no countdowns or promises.
- **Table orders**: `orders.fulfilment` gains `table` and `orders.table_label` (migration 20270601000001). A QR code per
  table (`tableLinks`, `GET /commerce/kitchen`) opens `/s/:slug?table=N`; the table is remembered in sessionStorage,
  carried to checkout (`?table=`), priced like pickup (no delivery fee) and shown on the order page, the order detail
  and the kitchen ticket. Ignored when dine-in is off (`NO_DINE_IN`).
- **Kitchen screen** (`orders/kitchen`): `GET /commerce/kitchen/orders` lists the last 24 hours' open orders, oldest first,
  that are paid or pay-on-delivery (unpaid online orders aren't cooked). It polls every 10 s and chimes for new tickets.
  One tap moves each order on through the existing `POST /orders/:id/status`, so customers get the usual messages.
- **AI**: `INDUSTRY_RULES.restaurant` / `.bakery` (menu-only dishes and prices, ask delivery/pickup/eat-in, allergens only
  from the menu, reservations) and a live context provider `kitchenContext` (open/closed now, cooking time, dine-in).
- **Reservations**: a restaurant template in `bookings/suggest.js` (Table for 2/4, group table, celebration).
- Not done: reading a menu from a photo (the chat drivers have no image input yet); kitchen printers.

## D-222: Kitchen printers

- Two ways, so any restaurant can print tickets:
  - **Printers that fetch from us** (no screen, no app, no third-party account): Star **CloudPRNT** and Epson **Server Direct
    Print**. Both poll an HTTPS URL, so they work behind any router and on our shared hosting. Each printer gets a secret
    URL `/print/star|epson/:token` (`kitchen_printers.token`); `print.routes.js` answers the protocol:
    - Star: `POST` status poll → `{ jobReady, mediaTypes: ['text/plain'], jobToken }`, `GET ?type=text/plain&token=` → the
      ticket, `DELETE ?code=&token=` → printed (code `2xx`) or back in the queue.
    - Epson: form `ConnectionType=GetRequest` → ePOS-Print XML (`<PrintRequestInfo Version="2.00">`, text + `cut`) or an
      empty 200; `SetResponse` → `ResponseFile` read for `printjobid` + `success`.
  - **Browser printing** from the Kitchen screen (`lib/printTicket.js`): a hidden frame with an 80 mm ticket, for USB/
    Bluetooth/Wi-Fi printers installed on the kitchen computer or tablet. Per-device switch "Print new orders here"
    (localStorage); Chrome `--kiosk-printing` prints without the dialog.
- Queue `print_jobs` (one row per copy): new kitchen orders (paid, pay on delivery or free; `order.created` / `order.paid`)
  queue once per active printer (`printOrder({ auto: true })`); the ticket's Print button queues a "(COPY)". Tickets are
  plain ASCII text (`ticketText`, `ascii()`: ₦ → N), 32 or 48 characters wide (58/80 mm), rendered when queued. A fetched
  job not confirmed in 2 minutes is sent again; a reported failure retries up to 3 times.
- Unpaid online orders don't print until paid, the same rule as the Kitchen screen.
- The Star/Epson manuals couldn't be fetched from the build sandbox, so the protocol follows the published CloudPRNT and
  Server Direct Print formats from memory; the first real printer should be checked with **Test print**. Other brands
  (Sunmi, Xprinter, generic ESC/POS) use browser printing for now.

## D-223: Menu import from a photo

- Products → Import → **Menu photo** (first tab, and a button on the empty Products page, for food businesses). The browser
  shrinks each photo to ≤ 2000 px JPEG and uploads it raw (`POST /products/import/menu-photo`, one photo per request: the
  API's JSON body limit is 1 MB). Each photo is a `menu_reads` row read by job `commerce.menu.read` (D-122 pattern: the
  hosting proxy cuts requests over a minute); the SPA polls `GET /products/import/menu-photo/:readId` and merges pages.
- The vision call uses the workspace's chat model (`resolveChat`, OpenAI or Anthropic image content, metered like the
  transfer receipt reader). Strict JSON: name, price, description, section (→ category), sizes. `normaliseMenu` cleans
  prices ("2.5k", "4,500"), drops duplicates and empty names; several sizes → option "Size" + variants (price = cheapest).
  Nothing is invented: a dish with no price is imported as a **draft**.
- Nothing is saved until the owner reviews the list (edit names/prices, untick) and clicks Add (`POST /products/import/menu`
  → `saveImported`, existing names skipped). The photo bytes are deleted once read; rows older than 2 days are removed.
- Demo Mode (no AI key) returns a sample menu flagged `demo` so the flow can be tried.

## D-224 Inactive accounts: reminders, then deletion; admin "Delete completely"

- **Set up** (`isSetUp` in `src/modules/auth/inactive.js`) = any business the person owns finished the setup wizard, has a
  knowledge source or Q&A, its own (non-sample) products, a channel other than the website chat, a conversation or a paid
  invoice. Invited team members (any non-owner membership), staff and marketers are never cleaned up.
- Job `auth.inactive.tick` (every 6 h): reminder emails `setup_reminder` on `security.inactive.remindDays` (default 2, 7, 14,
  21, 27 days after sign-up; each step sent once, `users.setup_reminder_step`), then deletion after `deleteAfterDays` (30).
  Days count from `max(created_at, inactive.since)`, so accounts older than the release get the full period from the deploy.
- Safety: nobody is deleted within 3 days of signing in, and confirmed addresses always get the "Last reminder" at least 3 days
  before deletion. Unconfirmed addresses aren't emailed (they may be fake; they already had the confirmation email).
- Dashboard banner `SetupDeadlineBanner` from `mePayload.deletion` (`deletionNotice`), red in the last 7 days, links to onboarding.
- Deletion is a hard erase (`eraseUser`): businesses the person alone owns are deleted row and all (FK cascades; bookings first
  because bookings → services is RESTRICT; tables without FKs: jobs, usage, email logs, audit logs) with their stored files,
  their agency, sessions, avatar files and the user row. Businesses with another owner keep running; only the membership goes.
  The sign-up tombstone soft delete (D-204) still exists for unconfirmed accounts.
- Admin: `GET /api/admin/users/:id/erase` (what goes, what stays) and `DELETE /api/admin/users/:id { confirm: email }`, audit
  `admin.user.erased` (no email stored). Staff accounts can't be erased there. Settings in Admin → Settings → Security.

## D-225 WhatsApp ads are a Growth-and-up feature

- Plan limit `ad_campaigns`: Free 0, Starter **0** (was 1), Growth 5, Pro 20, Agency 50. Migration
  `20270606000001_ads_growth_only` sets Starter to 0 only when it still holds the old default 1 (an admin's own value stays).
- Free and Starter see `LockedCard` in `campaigns/WhatsappAds.jsx` (what the AI does + "See the Growth plan") instead of the
  one-click card; the server already refuses with 402 `PLAN_LIMIT` through `assertWithinLimit` in `oneClick`.
- The ads still run in the business's own Facebook ad account and Meta bills it (D-216). Running them from the platform's
  own ad account (a "managed" mode where the business pays us an ad budget) was not built: it means holding customers' ad
  money, Meta agency rules and a wallet, and is a separate decision.
