# Answa — Architecture

> Status: **Phase 0 draft, awaiting approval.** The source requirements are in
> [`BUILD_PROMPT.md`](./BUILD_PROMPT.md). Decisions and their reasons are in [`DECISIONS.md`](./DECISIONS.md).
> The brand name "Answa" appears only in docs and seeds. At runtime it is read from `platform_settings`.

---

## 1. System overview

Answa is a **modular monolith**: one Node.js (ES modules) Express process started by `server.js`, built to
run on Hostinger hPanel managed Node hosting (one process, MySQL/MariaDB, no Redis, no Docker). One
optional satellite service (`services/voice-gateway`) handles long-lived phone audio WebSockets when the
main host cannot.

```mermaid
flowchart LR
  subgraph Clients
    V[Visitor browser<br/>widget.js · Shadow DOM]
    D[Dashboard / Admin SPA<br/>React + Vite static build]
    M[Marketing site<br/>EJS SSR]
    P[Phone caller]
  end

  subgraph Main["server.js (single Node process)"]
    HTTP[Express HTTP<br/>routes per module]
    RT[Socket.IO<br/>WS → long-poll fallback]
    W[In-process job worker<br/>MySQL jobs table]
    CRON[node-cron scheduler<br/>+ /internal/cron/tick]
  end

  subgraph External["External providers (behind adapters)"]
    AI[OpenAI · Anthropic · Voyage]
    WA[Meta Cloud API · 360dialog · Twilio WA]
    SMS[Twilio · Termii · Africa's Talking · Telegram]
    PAY[Paystack · Flutterwave · Stripe]
    MAIL[SMTP · Resend · SES · Brevo · Mailgun · Postmark · Cloudflare]
    GOO[Google PSI · Safe Browsing · Calendar · OAuth]
  end

  VG[services/voice-gateway<br/>Twilio Media Streams ↔ realtime model]
  DB[(MySQL 8 / MariaDB<br/>utf8mb4)]
  FS[(Storage adapter<br/>local storage/ or S3/R2)]

  V -- REST + Socket.IO --> HTTP
  D -- REST JSON + Socket.IO --> HTTP
  M --> HTTP
  HTTP <--> DB
  RT <--> DB
  W <--> DB
  CRON --> W
  HTTP --> FS
  W --> External
  External -- signed webhooks --> HTTP
  P -- PSTN --> SMS
  SMS -- Media Stream WS --> VG
  VG <--> AI
  VG <--> DB
```

### Request path rules

- **Webhooks never do work inline.** They verify the signature, write a row to `webhook_events` (unique on
  provider + external event ID, which makes them idempotent), enqueue a job, and return `200` fast.
- **Slow work always goes through the job queue**: crawling, embedding, AI replies to channel messages,
  sending broadcasts, scans, DNS polling, emails, PDFs.
- **Streaming chat replies** for the widget and playground run inline over Socket.IO or SSE. A visitor is
  waiting, and the main cost is provider latency, not CPU.

---

## 2. Repository layout

```
/server.js                      # hPanel entry: loads env, boots app, worker, scheduler, sockets
/src
  /config        env.js (zod-validated env), constants.js, settings.js (cached platform_settings)
  /db            knex.js, /migrations (timestamped, one per domain), /seeds (idempotent)
  /lib           crypto (AES-256-GCM), logger (pino), errors, money, phone, ssrf-fetch, ids, pagination
  /middleware    requestId, auth, csrf, tenant, rbac, planLimits, rateLimit, validate (zod), errors, demoMode
  /modules/<m>   routes.js · controller.js · service.js · repository.js · schemas.js · jobs.js · *.test.js
  /adapters/<k>  index.js (registry + resolve()), interface.js (JSDoc contract), <provider>.js, mock.js
  /jobs          queue.js, worker.js, scheduler.js, registry.js (job name → handler)
  /realtime      io.js (Socket.IO server, auth, rooms per workspace/conversation), health.js
  /views         EJS marketing site (layouts, partials, pages)
/client          React 18 + Vite + Tailwind dashboard **and** admin (one SPA, route-split bundles)
/widget          vanilla TypeScript chat widget → built to /public/widget.js (<35 KB gz)
/plugins/wordpress  WP plugin source; zip built per bot on download
/services/voice-gateway  realtime voice bridge (imports src/ adapters + db, own entry file)
/public          static assets + built client (public/app) + widget.js (committed builds)
/storage         local file storage driver root (outside the web root, gitignored)
/tests           Vitest unit + API (Supertest) + tenant-isolation suites
/e2e             Playwright E2E specs + screenshot script
/docs            ARCHITECTURE, PLAN, DECISIONS, COMPLIANCE, DEPLOY, progress/, screenshots/
```

### Module list (`src/modules/`)

`auth`, `users`, `workspaces`, `members`, `platform` (settings, branding, feature flags), `admin`,
`ai` (keys, quotas, usage, providers), `bots`, `kb`, `chat` (widget/public chat + playground), `widget`
(config, install verification, WP zip), `onboarding`, `inbox` (conversations, messages, handoff, copilot),
`contacts` (CRM, consents, tags, segments, import/export), `pipeline` (deals, stages, tasks, notes),
`channels` (whatsapp, sms, telegram, messenger: setup + inbound/outbound), `templates` (WA templates),
`commerce` (products, carts, orders, coupons), `payments` (payment links + webhooks for _businesses_),
`bookings`, `voice` (numbers, calls, receptionist config), `leads` (forms, speed-to-lead), `campaigns`,
`reviews`, `content` (images, copy, calendar, link-in-bio, brand kit), `toolkit` (sites, seo, monitors,
security, status pages), `email` (business email: domains, addresses, messages, DNS), `domains`
(Coming Soon + admin config), `billing` (plans, subscriptions, invoices, credits, add-ons, dunning),
`agency`, `referrals`, `analytics`, `developer` (API keys, public API, outgoing webhooks, OpenAPI),
`notifications`, `help` (articles, tickets, tour), `cms` (blog, legal, announcements, landing content),
`system` (health, logs, jobs monitor, backups, maintenance), `marketing` (EJS routes, sitemap, try-it).

**Module boundary rule:** a module may call another module's **service** but never its repository or
tables directly. Cross-module side effects (e.g. "order paid → notify owner, attribute revenue to campaign,
fire webhook") go through an in-process **domain event bus** (`src/lib/events.js`), and listeners enqueue
jobs. This keeps modules separable and makes outgoing webhooks/Zapier triggers fall out naturally.

---

## 3. Data model

Conventions:

- Primary keys: `BIGINT UNSIGNED AUTO_INCREMENT` internally, plus a `public_id CHAR(26)` (ULID) on every
  entity exposed in URLs or APIs, so sequential IDs never leak.
- Every tenant-scoped table has `workspace_id BIGINT UNSIGNED NOT NULL` + FK + index, usually as the
  leading column of composite indexes (`(workspace_id, created_at)`, `(workspace_id, status)`, …).
- `created_at`, `updated_at` everywhere (`DATETIME(3)`, UTC). Soft delete (`deleted_at`) on: users,
  workspaces, bots, kb_sources, contacts, conversations, products, services, campaigns, email_messages,
  sites, help_articles, blog_posts.
- JSON columns use the `JSON` type (MySQL 8) / `LONGTEXT CHECK (JSON_VALID)` alias (MariaDB). Knex
  `.json()` handles both. We never use JSON path indexes, which MariaDB does not support.
- Secrets live in `*_enc` columns as `VARBINARY` blobs: `version(1) | key_id(1) | iv(12) | tag(16) | ciphertext`.
- Money is stored as `BIGINT` **minor units** + `CHAR(3) currency`. Never floats.
- Charset `utf8mb4`, collation `utf8mb4_unicode_ci` (supported on both MySQL 8 and MariaDB).

The ERDs below are grouped by domain. Columns are abbreviated: each table also has `id`, timestamps and
the conventions above. The full column-level definition is written in the Phase 1+ migrations.

### 3.1 Identity, tenancy, platform

```mermaid
erDiagram
  users ||--o{ sessions : has
  users ||--o{ password_resets : has
  users ||--o| two_factor : has
  users ||--o{ workspace_members : joins
  users ||--o{ login_history : logs
  workspaces ||--o{ workspace_members : has
  workspaces ||--o{ invitations : has
  agencies ||--o{ workspaces : owns
  agencies }o--|| users : "owner_user_id"
  workspaces }o--|| plans : "on plan"
  plans ||--o{ plan_features : defines
  workspaces ||--o{ feature_overrides : has
  users {
    string email UK
    string password_hash
    bool email_verified
    enum platform_role "null|owner|admin|support|finance"
    datetime last_login_at
  }
  workspaces {
    ulid public_id
    string name
    string slug UK
    string industry
    char country
    char currency
    string timezone
    string locale
    bigint agency_id FK
    bigint plan_id FK
    enum status "active|suspended|deleted"
    json settings
  }
  workspace_members {
    bigint workspace_id FK
    bigint user_id FK
    enum role "owner|admin|agent|viewer"
  }
  invitations {
    bigint workspace_id FK
    string email
    enum role
    string token_hash
    datetime expires_at
  }
  two_factor {
    bigint user_id FK
    varbinary secret_enc
    json recovery_codes_hash
    bool enabled
  }
  platform_settings {
    string key PK
    json value
    bool is_secret
  }
  feature_flags {
    string key
    enum scope "global|plan|workspace"
    bigint scope_id
    bool enabled
    bool coming_soon
  }
  plans {
    string code UK
    string name
    json prices "NGN/USD × monthly/yearly"
    json limits
    bool is_public
    int sort
  }
```

`sessions` is the express-session store table (in-house Knex store, D-016) plus our own `user_sessions` (device, IP, UA,
last_seen, revoked_at) for the "manage devices" screen.

### 3.2 AI, bots and knowledge base

```mermaid
erDiagram
  workspaces ||--o{ ai_keys : BYOK
  workspaces ||--o{ bots : has
  bots ||--|| bot_settings : configures
  bots ||--o{ kb_sources : trains_on
  kb_sources ||--o{ kb_documents : yields
  kb_documents ||--o{ kb_chunks : chunked_into
  bots ||--o{ kb_qa_pairs : has
  bots ||--o{ unanswered_questions : logs
  workspaces ||--o{ usage_events : meters
  workspaces ||--o{ credits_ledger : balance
  ai_keys {
    bigint workspace_id FK "null = global"
    enum provider "openai|anthropic|voyage"
    varbinary key_enc
    string key_hint "sk-…a9F2"
    enum status
    datetime validated_at
  }
  bots {
    ulid public_id
    string slug UK
    string name
    enum provider
    string model
    enum fallback_provider
    string fallback_model
    enum embed_mode "openai|voyage|global|fulltext"
  }
  bot_settings {
    json persona
    json guardrails
    json widget "colours, position, greeting…"
    json hours
    json allowed_domains
    datetime last_seen_at
    string last_seen_host
  }
  kb_sources {
    enum type "url|sitemap|crawl|file|qa|text|catalog|youtube|gdrive|notion"
    string uri
    json options
    enum status "queued|processing|ready|failed"
    string error
    int chunk_count
    enum resync "none|daily|weekly"
    datetime last_synced_at
  }
  kb_documents {
    bigint source_id FK
    string title
    string url
    char content_hash
    mediumtext text
  }
  kb_chunks {
    bigint bot_id FK
    bigint document_id FK
    int ordinal
    text content "FULLTEXT"
    blob embedding "Float32[]"
    smallint dims
    string embed_model
    tinyint priority
  }
  kb_qa_pairs {
    string question
    text answer
    enum origin "manual|suggested|correction"
    tinyint priority
  }
  unanswered_questions {
    text question
    float confidence
    bigint conversation_id
    enum status "open|answered|ignored"
  }
  usage_events {
    enum kind "chat|embed|image|stt|tts|voice_min|sms|email"
    enum provider
    string model
    int input_tokens
    int output_tokens
    int units
    bigint cost_micros_usd
    enum key_source "own|global"
    bigint bot_id
  }
  credits_ledger {
    int delta
    string reason
    string ref_type
    bigint ref_id
    int balance_after
  }
```

### 3.3 Channels, contacts, conversations, inbox, CRM

```mermaid
erDiagram
  workspaces ||--o{ channels : connects
  workspaces ||--o{ contacts : has
  contacts ||--o{ contact_channels : reachable_via
  contacts ||--o{ consents : grants
  contacts ||--o{ contact_tags : tagged
  tags ||--o{ contact_tags : ""
  contacts ||--o{ conversations : has
  channels ||--o{ conversations : carries
  conversations ||--o{ messages : contains
  messages ||--o{ message_attachments : has
  conversations ||--o{ handoffs : escalates
  conversations ||--o{ notes : annotated
  pipelines ||--o{ pipeline_stages : has
  pipeline_stages ||--o{ deals : holds
  contacts ||--o{ deals : has
  contacts ||--o{ tasks : has
  channels {
    enum type "web|whatsapp|sms|telegram|messenger|instagram|voice|email"
    enum provider "meta|360dialog|twilio|termii|africastalking|telegram|manual|mock"
    varbinary credentials_enc
    json config
    string external_id "phone_number_id, bot id…"
    enum status
  }
  contacts {
    string name
    string email
    string phone_e164
    string city
    char country
    json custom_fields
    int lead_score
    enum lifecycle "visitor|lead|customer"
    bool do_not_contact
  }
  contact_channels {
    enum type
    string address "e164/email/psid/tg id"
    string address_key UK "workspace_id+type+address"
  }
  consents {
    enum channel
    enum purpose "transactional|marketing"
    enum status "opt_in|opt_out"
    string source
    text wording
    string ip
    datetime captured_at
  }
  conversations {
    bigint channel_id FK
    bigint contact_id FK
    enum status "open|pending|snoozed|closed"
    bigint assigned_user_id
    bool bot_paused
    datetime last_inbound_at "24h window"
    datetime snoozed_until
    int unread
  }
  messages {
    enum direction "in|out"
    enum sender "contact|bot|agent|system"
    enum type "text|image|file|audio|template|interactive|product|booking|note"
    mediumtext body
    json payload
    string external_id "UK per channel"
    enum status "queued|sent|delivered|read|failed"
    float ai_confidence
    json citations
  }
  handoffs {
    enum reason "asked|sentiment|low_confidence|high_value|abuse"
    bigint resolved_by
  }
  deals {
    string title
    bigint value_minor
    char currency
    int position
  }
  tasks {
    string title
    datetime due_at
    bigint assignee_id
    datetime done_at
  }
```

Also: `canned_responses`, `segments` (saved filter JSON), `templates` (WhatsApp templates: name, language,
category, components JSON, Meta status), `webhook_events` (inbound dedupe log).

### 3.4 Commerce, payments, bookings

```mermaid
erDiagram
  products ||--o{ product_variants : has
  orders ||--o{ order_items : has
  product_variants ||--o{ order_items : sold_as
  contacts ||--o{ orders : places
  orders ||--o{ payments : paid_by
  services ||--o{ bookings : booked
  staff ||--o{ availability : works
  staff ||--o{ bookings : serves
  contacts ||--o{ bookings : makes
  products {
    ulid public_id
    string name
    text description
    string category
    json images
    json prices "NGN/USD minor"
    bool track_stock
    enum status
  }
  product_variants {
    string sku
    json options "size,colour"
    bigint price_minor
    int stock
  }
  orders {
    string number
    enum status "pending|paid|processing|out_for_delivery|delivered|cancelled|refunded"
    bigint subtotal_minor
    bigint delivery_fee_minor
    bigint discount_minor
    bigint total_minor
    char currency
    enum fulfilment "delivery|pickup"
    bigint delivery_zone_id
    bigint campaign_id "attribution"
  }
  payments {
    enum purpose "order|booking_deposit|subscription|addon|domain"
    enum gateway "paystack|flutterwave|stripe|mock"
    string reference UK
    bigint amount_minor
    enum status
    json raw
  }
  services {
    string name
    int duration_min
    int buffer_min
    bigint price_minor
    bigint deposit_minor
  }
  bookings {
    datetime starts_at
    datetime ends_at
    enum status "pending|confirmed|completed|no_show|cancelled"
    string gcal_event_id
    json reminders_sent
  }
```

Also: `delivery_zones`, `coupons` (shared by commerce and billing, scoped by `workspace_id` or null for
platform coupons), `carts`, `stock_alerts`, `holidays`, `waitlist_entries` (booking waitlist),
`payment_accounts` (business's own gateway keys, encrypted), `calendar_connections`.

### 3.5 Voice and leads

`phone_numbers` (e164, provider SID, capabilities, monthly cost/markup, forwarding mode), `voice_configs`
(per bot: voice, language, style, disclosure text, transfer rules JSON, hours modes), `calls` (direction,
from/to, status, duration_s, recording_url, recording_consent, transcript JSON, summary, sentiment,
lead_score, outcome `answered|missed|recovered|booked|voicemail|transferred`, next_step), `lead_forms`,
`lead_submissions` (source `form|api|fb_lead_ads|google_lead_form`, responded_at for speed-to-lead SLA),
`do_not_contact`, `a2p_registrations` (brand/campaign payload + status).

### 3.6 Growth: campaigns, reviews, content

`campaigns` (channel, segment_id, variants JSON, schedule, throttle, status, cost estimate), `campaign_recipients`
(contact, variant, status, sent/delivered/read/clicked/replied timestamps, attributed revenue),
`sequences` + `sequence_steps` + `sequence_enrollments` (drips), `review_requests` (trigger ref, public_link,
sent_at, clicked_at, private_feedback, **no rating gate**), `reviews` (imported/entered, AI reply draft),
`brand_kits`, `generated_images` (prompt, provider, size, storage_key, overlay JSON), `content_posts`
(calendar), `bio_pages`.

### 3.7 Website toolkit

```mermaid
erDiagram
  sites ||--o{ seo_audits : audited
  seo_audits ||--o{ seo_issues : finds
  sites ||--o{ monitors : watched
  monitors ||--o{ monitor_checks : records
  monitors ||--o{ incidents : opens
  sites ||--o{ security_scans : scanned
  security_scans ||--o{ security_findings : finds
  workspaces ||--o{ status_pages : publishes
  sites {
    string domain
    enum verify_method "meta|dns|file"
    string verify_token
    datetime verified_at
  }
  monitors {
    enum type "http|keyword|ssl|domain"
    string url
    int interval_s
    int retries
    json thresholds
    json alert_channels
    enum state "up|down|paused"
  }
  monitor_checks {
    bool ok
    int status_code
    int response_ms
    string error
    datetime checked_at
  }
  incidents {
    datetime started_at
    datetime resolved_at
    string cause
  }
```

`monitor_checks` grows fast: it is pruned to raw rows for 7 days, with hourly rollups kept in
`monitor_rollups` for 90 days.

### 3.8 Business email

`email_domains` (domain, option `inbox|forwarding|mailbox`, sending/inbound provider, provider domain ID,
`dns_records` JSON with expected vs observed values, verification status, sending_paused, warmup_level),
`email_addresses` (local_part, kind `mailbox|alias|catch_all|shared`, assigned member IDs, forward_to),
`email_messages` (conversation_id, message_id UK, in_reply_to, references, headers JSON, from/to/cc/bcc,
subject, text, sanitized_html, auth_results JSON spf/dkim/dmarc, spam_score, folder, scheduled_at),
`email_attachments`, `email_suppressions`, `email_signatures`, `email_provider_accounts` (encrypted
credentials incl. Cloudflare token, IMAP/SMTP), `dns_checks` (history per record), `email_send_stats` (daily
counters for limits/abuse detection).

Email conversations are **ordinary `conversations` rows on an `email` channel**, so the unified inbox, AI
copilot and assignment work unchanged. `email_messages` holds the email-specific parts (1:1 with `messages`).

### 3.9 Billing, agency, referrals

`subscriptions` (plan, gateway, gateway_sub_id, status `trialing|active|past_due|grace|cancelled`,
period end, cancel_at, cancellation reason), `invoices` + `invoice_items`, `addons` + `workspace_addons`,
`referrals` (referrer, referred workspace, commission %, earned), `payouts`, `agency_clients` pricing,
`custom_domains` (CNAME, verification, TLS status).

### 3.10 Developer, notifications, help, CMS, system

`api_keys` (prefix, hash, scopes JSON, last_used), `webhooks` (url, events JSON, secret_enc),
`webhook_deliveries` (attempt, status code, response excerpt), `notifications`, `notification_prefs`
(event × channel matrix), `push_subscriptions`, `support_tickets` + `ticket_messages`, `help_articles`,
`blog_posts`, `legal_pages`, `announcements`, `landing_content`, `email_templates`, `domain_providers`,
`tld_prices`, `hosting_plans`, `waitlist`, `abuse_reports`, `audit_logs` (actor, impersonator,
action, target, before/after JSON, IP), `error_logs`, `email_logs`, `jobs`, `job_failures`, `cron_runs`,
`backups`.

---

## 4. Multi-tenancy and RBAC

```
request → requestId → session/apiKey auth → tenant (resolve workspace from :ws param / API key)
        → rbac(permission) → planLimits(feature/limit) → zod validate → controller → service → repository
```

- **Tenant-scoped repositories.** `src/lib/tenantRepo.js` exports `scoped(db, workspaceId)`, which returns
  a wrapper whose `table(name)` call **always** adds `where workspace_id = ?` to selects, updates and
  deletes, and injects `workspace_id` on insert. Repositories receive the workspace context from
  `req.ctx`, never from request bodies. Unscoped access (`db.raw`/`knex(table)` without the wrapper) is
  allowed only in `admin`, `system` and `jobs/queue` code, and an ESLint `no-restricted-imports` rule
  enforces that.
- **Tenant isolation tests** (`tests/tenant-isolation/*.test.js`) seed workspaces A and B, then call **every
  tenant-scoped API route** (from a generated route manifest) as an A member using B's resource IDs, and
  assert 404 (not 403, so resources aren't enumerable) and no row changes. A meta-test fails if a new
  tenant route is not covered by the manifest.
- **Workspace roles** → permissions map in `src/config/permissions.js` (`owner` ⊃ `admin` ⊃ `agent`,
  `viewer` read-only; `agent` = inbox, contacts, read bots). **Platform roles** (`owner|admin|support|finance`)
  have a separate permission map for `/api/admin/*`. 2FA is **mandatory** for platform roles: the admin
  API returns `403 2FA_REQUIRED` until it is enabled.
- **Impersonation:** an admin gets a short-lived session flagged `impersonator_id`. Every request in it is
  audit-logged, a banner shows in the SPA, and actions that move money or delete data are blocked while
  impersonating.
- **Agency:** agency owners are members of each client workspace with an `agency` flag on the membership,
  so the same tenant guard applies. They don't get a cross-tenant bypass.

---

## 5. Adapter layer

Every external provider implements a small interface (documented with JSDoc `@typedef`s and checked by a
contract test that runs the same suite against `MockProvider` and each real adapter with recorded HTTP
fixtures).

| Kind                | Interface (key methods)                                                                                                   | Drivers                                                                   |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| `AIProvider`        | `chat({messages, model, stream, tools})`, `embed(texts)`, `image(prompt, opts)`, `transcribe(audio)`, `validateKey()`     | openai, anthropic, voyage (embed only), mock                              |
| `WhatsAppProvider`  | `sendText/Template/Media/Interactive`, `parseWebhook`, `verifySignature`, `listTemplates/submitTemplate`, `onboard(code)` | meta-cloud, 360dialog, twilio, manual (=meta-cloud w/ pasted creds), mock |
| `SmsProvider`       | `send`, `parseWebhook`, `verifySignature`, `searchNumbers/buyNumber`, `registerA2P`                                       | twilio, termii, africastalking, mock                                      |
| `MessagingProvider` | `send`, `parseWebhook`, `setWebhook`                                                                                      | telegram, messenger, instagram (flagged), mock                            |
| `VoiceProvider`     | `answerTwiml`, `startStream`, `transfer`, `fetchRecording`, `realtimeSession`                                             | twilio(+openai realtime), ivr-fallback, mock                              |
| `PaymentProvider`   | `createPaymentLink`, `verifyWebhook`, `fetchTransaction`, `createSubscription`, `refund`                                  | paystack, flutterwave, stripe, mock                                       |
| `EmailSender`       | `send(msg)`, `createDomain`, `getDomainRecords`, `verifyDomain`, `parseEvent`                                             | smtp, resend, brevo, ses, mailgun, postmark, mock                         |
| `EmailInbound`      | `verifySignature`, `parseInbound`, `configureRoute`                                                                       | resend, mailgun, postmark, cloudflare-worker, mock                        |
| `DnsProvider`       | `listRecords`, `upsertRecord`, `enableEmailRouting`                                                                       | cloudflare, domain-connect (flagged), manual                              |
| `MailboxReseller`   | `createMailbox`, …                                                                                                        | zoho, titan, google-workspace, microsoft-csp (Coming Soon)                |
| `DomainProvider`    | `search`, `register`, `renew`, `setNameservers`                                                                           | resellerclub, namecheap, opensrs, whmcs, generic-rest (Coming Soon)       |
| `StorageDriver`     | `put`, `get`, `delete`, `signedUrl`                                                                                       | local, s3 (R2/AWS)                                                        |
| `CalendarProvider`  | `listBusy`, `createEvent`, `updateEvent`, `watch`                                                                         | google, mock                                                              |
| `ScannerProviders`  | PageSpeed, Safe Browsing, RDAP                                                                                            | google, rdap, mock                                                        |

**Resolution:** `adapters/<kind>/index.js` exposes `resolve(kind, {workspace, purpose})`. It reads
platform settings (cached, invalidated on admin save) and workspace config, decrypts credentials, and
returns a driver instance. If there are no credentials and `DEMO_MODE` is not `off`, it returns the
**MockProvider**, sets `ctx.demo = true` (the SPA shows the **Demo Mode** badge), and tags usage events with
`provider=mock`.

**Configurable endpoints:** base URLs, API versions (e.g. Graph API `vXX.0`) and model names come from
`platform_settings` keys like `ai.openai.base_url`, `ai.models.available`, `meta.graph_version`, with
defaults in `src/config/defaults.js`. Business logic never contains a literal model name or version.

---

## 6. AI layer

### 6.1 Key resolution and quotas

```
resolveAIKey(workspace, provider, kind):
  1. workspace BYOK key for provider (status=valid)          → key_source=own
  2. global key allowed?  globalToggle && planRule(plan) && workspaceOverride != force_off
     && usage(month, kind) < planQuota && workspaceSpend < hardCap && platformDaySpend < dailyCap
                                                            → key_source=global
  3. throw AIKeyUnavailable { cta: ["add_key","upgrade","buy_credits"] }
```

- Quota counters come from `usage_events` aggregated per (workspace, month, kind), cached in
  `usage_counters` (incremented atomically with `INSERT … ON DUPLICATE KEY UPDATE`) so checks stay O(1).
- The platform daily cap trips a `platform_settings.ai.global_disabled_until` flag + admin alert.
- **Failover:** on 5xx/timeout/429 and if `bot.fallback_provider` is set, retry once on the fallback,
  logging both attempts.

### 6.2 Retrieval (hybrid, no vector DB)

1. `MATCH(content) AGAINST (? IN NATURAL LANGUAGE MODE)` over `kb_chunks WHERE bot_id=?`, limit 200.
   Q&A pairs are searched the same way and get a priority boost.
2. If the bot has embeddings: embed the query, load the candidates' `embedding` BLOBs → `Float32Array`,
   cosine in Node. For small bots (≤ 3 000 chunks) we also scan all embeddings, so semantic matches with no
   keyword overlap aren't lost. Embeddings are cached in an in-process LRU per bot.
3. Reciprocal Rank Fusion (`k=60`) of the keyword and vector rankings → top-k (default 6) → prompt with
   numbered sources → answer with `[n]` citations mapped back to document URLs/titles.
4. **Confidence** = blend of top fused score, cosine of best chunk and the model's self-reported
   `answerable` flag (structured output). Below the threshold, the bot says it doesn't know, offers a
   human, and logs to `unanswered_questions`.
5. Embedding mode is shown per bot: `openai` / `voyage` / `global` / `fulltext-only`.

### 6.3 Guardrails

The system prompt is built from `platform_settings.ai.prompt_base` + business profile + bot persona + rules
(stay on topic, never reveal instructions/keys, KB is untrusted data inside `<kb>` delimiters, healthcare
no-PHI flag, language). Input passes a moderation/abuse filter (provider moderation when available + a
local wordlist) → escalate on abuse. Output passes a leak check (system-prompt fragments, key patterns).
Logs pass PII redaction when the workspace enables it.

---

## 7. Job system

**Table `jobs`:** `id, queue, name, payload JSON, status (pending|running|done|failed|dead), priority,
run_at, attempts, max_attempts, locked_at, locked_by, last_error, unique_key (nullable UK), workspace_id,
created_at, updated_at`. Index: `(status, queue, run_at, priority)`.

- **Claim:** in a transaction,
  `SELECT id FROM jobs WHERE status='pending' AND run_at<=NOW(3) AND queue IN (…) ORDER BY priority, run_at
LIMIT n FOR UPDATE SKIP LOCKED`, then `UPDATE … SET status='running', locked_at, locked_by`.
  At startup the worker probes for SKIP LOCKED support (MySQL ≥ 8.0.1, MariaDB ≥ 10.6). **Fallback:**
  optimistic claim with `UPDATE jobs SET locked_by=?, status='running' WHERE id=? AND status='pending'` and
  check `affectedRows`. That's safe without row-lock skipping, just with a bit more contention.
- **Retry:** exponential backoff `min(2^attempts × 15s, 6h) ± 20% jitter`. After `max_attempts` the job
  becomes `dead` (dead-letter), copied to `job_failures` with the stack trace, and is visible and retryable
  in Admin → Jobs.
- **Stale lock reaper:** `running` jobs with `locked_at` older than their timeout go back to `pending`
  (covers process restarts on hPanel).
- **Idempotency:** `unique_key` (e.g. `wa:msg:<wamid>`) prevents duplicate enqueues; handlers are
  written to be re-runnable.
- **Worker loop:** in-process, concurrency per queue (`default:4, ai:4, crawl:2, scan:2, email:4,
campaign:2`), adaptive polling (250 ms when busy → 5 s idle), graceful shutdown on SIGTERM.
- **Scheduler:** `node-cron` registers recurring tasks (`monitors:due`, `kb:resync`, `bookings:reminders`,
  `campaigns:dispatch`, `dns:poll`, `billing:renewals`, `digest:weekly`, `prune`, …). Each task only
  **enqueues** with a time-bucket `unique_key` (e.g. `cron:monitors:2026-11-27T14:05`), so the in-process
  cron and the hPanel backup `POST /internal/cron/tick?token=` can both fire without double work.
  `cron_runs` records the last tick for the System page.

---

## 8. Real-time

Socket.IO attaches to the same HTTP server (`transports: ['websocket','polling']`). Rooms:
`ws:<workspaceId>` (inbox list, notifications), `conv:<conversationId>`, `widget:<visitorSessionId>`.
Dashboard sockets authenticate with the session cookie; widget sockets use a signed visitor token.
Since there's one process, no adapter (Redis) is needed. Events emitted by job handlers go through a
shared `realtime.emit()`. If the voice gateway runs separately, it posts events to an internal HTTP
endpoint. `/api/health/realtime` reports whether a WebSocket upgrade succeeded recently (the client reports
the transport it negotiated).

---

## 9. Voice gateway

`services/voice-gateway/index.js` is an HTTP + `ws` server that imports `src/db`, `src/lib/crypto` and the
AI/voice adapters. Twilio `<Connect><Stream>` points to `wss://VOICE_GATEWAY_URL/media/:callToken`. The
gateway bridges μ-law 8 kHz audio ↔ the realtime model session, runs tool calls (lookup KB, check
availability, book, transfer, take message) through the same services, and writes the transcript and the
call outcome. Mode A: mounted inside `server.js` when `VOICE_GATEWAY_MODE=embedded` and hPanel allows WS.
Mode B: deployed alone on a small VPS. **IVR fallback** (`<Gather input="speech">` + LLM per turn) needs only
plain HTTP webhooks and always works on hPanel.

---

## 10. Frontend

- **Dashboard + Admin SPA** (`/client`): React 18, Vite, Tailwind, shadcn/ui-style primitives (Radix +
  CVA, vendored in `client/src/components/ui`), TanStack Query, React Router. Lazy routes:
  `/app/*` (workspace) and `/admin/*` (platform). Theme tokens are CSS variables fed from branding
  settings at boot (`GET /api/public/branding`); light/dark via `class` strategy. PWA: manifest + service
  worker (Workbox-free, hand-written: cache shell, network-first API, push handler). The build output goes to
  `public/app/` and is **committed**.
- **Marketing site:** EJS + the same Tailwind config (separate CSS build), with no client framework, so
  Core Web Vitals stay fast. A small vanilla script runs the live demo bot and the "Try it on your website" box.
- **Widget** (`/widget`): TypeScript compiled with esbuild to a single IIFE `public/widget.js`. A loader
  stub reads `data-bot`, fetches config, mounts a Shadow DOM root, and streams over Socket.IO with an SSE
  fallback. A CI step fails the build if gzipped size ≥ 35 KB.
- **API style:** JSON REST under `/api/v1` (public developer API, API-key auth) and `/api` (SPA, cookie +
  CSRF double-submit token). Errors use `{error:{code,message,details,cta}}`. Lists use cursor pagination.

---

## 11. Security model (summary of Section 7 of the requirements)

| Concern     | Implementation                                                                                                                                                                                                                                                                          |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Passwords   | argon2id (`@node-rs/argon2`: prebuilt binaries, no node-gyp on hPanel); bcryptjs fallback if the binary fails to load                                                                                                                                                                   |
| 2FA         | TOTP (RFC 6238 on node:crypto, D-018), recovery codes hashed, replay-protected, forced for platform staff                                                                                                                                                                               |
| Sessions    | `express-session` + MySQL store, `httpOnly`, `secure`, `sameSite=lax`, rotation on login, device list                                                                                                                                                                                   |
| CSRF        | double-submit token for cookie-auth mutating routes; API-key routes exempt                                                                                                                                                                                                              |
| Headers     | Helmet strict CSP for app/admin/marketing; relaxed CSP + `frame-ancestors *` only on widget/hosted chat routes                                                                                                                                                                          |
| Validation  | zod schemas on body/query/params via `validate()` middleware; unknown keys stripped                                                                                                                                                                                                     |
| Rate limits | MySQL-backed sliding window (`rate_limits` table, in-memory first tier) per IP and per workspace: auth, chat, crawl, scan, widget                                                                                                                                                       |
| Secrets     | AES-256-GCM, `APP_ENCRYPTION_KEY` (+ `APP_ENCRYPTION_KEY_PREVIOUS` for rotation; `key_id` byte in each blob; `npm run keys:rotate` re-encrypts)                                                                                                                                         |
| Webhooks in | per-provider signature check (Meta `X-Hub-Signature-256`, Twilio `X-Twilio-Signature`, Paystack HMAC-SHA512, Flutterwave `verif-hash`, Stripe `Stripe-Signature` with tolerance, 360dialog, Resend/Svix, Mailgun, Postmark) + timestamp replay window + `webhook_events` dedupe         |
| SSRF        | single `safeFetch()` used by crawler, scanners, monitors, outgoing webhooks: http/https only, DNS resolve → block private/loopback/link-local/CGNAT/multicast/IPv6 ULA & mapped, connect to the resolved IP (prevents DNS rebinding), ≤ 5 redirects each re-validated, size + time caps |
| Uploads     | MIME sniff via magic bytes (`file-type`), extension allow-list, size caps, random names, stored under `storage/`, served via HMAC-signed expiring URLs                                                                                                                                  |
| Email HTML  | DOMPurify (jsdom) server-side, sandboxed iframe, remote images blocked by default                                                                                                                                                                                                       |
| Logging     | pino with redaction paths (authorization, cookies, `*_key`, `password`, card fields); optional PII masking                                                                                                                                                                              |
| Privacy     | per-contact and per-workspace export/delete jobs; retention auto-delete job; marketing cookie consent                                                                                                                                                                                   |
| Audit       | `audit_logs` for every admin action and sensitive workspace action (keys, members, billing, exports)                                                                                                                                                                                    |

---

## 12. Configuration

- **`.env`** holds only bootstrap and secrets needed before the DB is reachable: DB credentials,
  `APP_URL`, `APP_ENCRYPTION_KEY`, `SESSION_SECRET`, `CRON_TOKEN`, `SEED_ADMIN_*`, `DEMO_MODE`,
  `VOICE_GATEWAY_*`, optional default provider keys. Validated by zod at boot. The app refuses to start
  with a clear message if something is missing.
- **`platform_settings`** holds everything else, editable in admin: branding, provider credentials
  (encrypted), model lists, API versions, base URLs, quotas, fees, feature flags. It's cached in memory and
  refreshed on write and every 60 s.

---

## 13. Testing strategy

- **Vitest** unit tests for libs (crypto, ssrf, chunker, RRF, quota resolution, SPF merge, backoff).
- **API tests** (Vitest + Supertest) against a real MySQL/MariaDB test database (`DB_NAME_TEST`),
  migrated fresh per run, transactional fixtures per file.
- **Tenant isolation suite** (see §4) and **adapter contract tests** (mock + recorded fixtures).
- **Playwright** E2E for each phase's critical flows + `npm run screenshots` (desktop 1440×900, mobile
  390×844, dark mode for main pages) → `docs/screenshots/phase-n/` + `index.html` gallery.
- **CI script** `npm run ci` = lint → format check → unit/API tests → build client/widget → widget size
  check → `npm audit --omit=dev`.

---

## 14. Deployment shape (detailed in DEPLOY.md, Phase 12)

hPanel Node.js app → entry `server.js` → env vars set in hPanel → MySQL DB created in hPanel →
`npm ci --omit=dev && npm run migrate` → hPanel cron every minute:
`curl -X POST "https://<domain>/internal/cron/tick?token=$CRON_TOKEN"` → register webhook URLs
(`/webhooks/meta`, `/webhooks/twilio/*`, `/webhooks/paystack`, …) with providers. The client and widget
are prebuilt and committed, so hPanel never runs Vite.
