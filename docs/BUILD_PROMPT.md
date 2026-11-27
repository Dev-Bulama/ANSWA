# MASTER BUILD PROMPT — AI Customer Engagement SaaS (Chat · WhatsApp · Voice · Growth)

> **Brand:** `Answa` (working name). Store the brand name, logo, colours and support email in the
> admin **Platform Settings** table and read them everywhere at runtime. Never hardcode the brand
> name in code or templates, so it can be renamed from the admin panel in one step.

---

## 0. Your role and how to work

You are a senior full-stack engineer and product designer. You will build a **complete,
production-ready multi-tenant SaaS application** end to end, in phases, with real working code.
Don't build mockups, and don't leave placeholder TODOs in shipped features.

**Working rules (follow strictly):**

1. **Work phase by phase** (Section 12). At the end of every phase:
   - run migrations + seeds from scratch on a clean database,
   - run the test suite (it must pass),
   - start the app and **capture UI screenshots with Playwright** (Section 11),
   - write `docs/progress/PHASE-<n>.md` with what was built, what was tested, the screenshot list,
     known limitations and the next steps,
   - **STOP and wait for my approval** before starting the next phase.
2. Before Phase 1, write `docs/ARCHITECTURE.md` (folder structure, data model ERD in Mermaid,
   module boundaries, job system, security model) and `docs/PLAN.md` (phase checklist). Show them to
   me and wait for approval.
3. Keep a living `CLAUDE.md` at the repo root with conventions, commands and decisions so future
   sessions stay consistent.
4. **Verify against official docs** before integrating any third-party API (Meta WhatsApp Cloud
   API / Embedded Signup, 360dialog, Twilio, OpenAI, Anthropic, Paystack, Flutterwave, Stripe,
   Google APIs). Model names, endpoints and API versions change. **Make every model name, API version
   and base URL configurable in the admin panel**, with sensible defaults, and never hardcode them in
   business logic.
5. Every external provider sits behind an **adapter interface** (e.g. `AIProvider`,
   `WhatsAppProvider`, `SmsProvider`, `VoiceProvider`, `PaymentProvider`, `DomainProvider`), so
   providers can be added or swapped without touching feature code.
6. When there is no real API key in `.env`, the app must still run fully in **Demo Mode**. A
   `MockProvider` returns realistic responses for every adapter, so every screen can be clicked
   through and screenshotted. Show a visible "Demo Mode" badge whenever mocks are active.
7. Ask me only when a decision is irreversible or truly ambiguous. Otherwise choose the sensible
   option and record it in `docs/DECISIONS.md`.

---

## 1. Product summary

An all-in-one **AI customer engagement platform** for small and medium businesses in **Nigeria /
Africa** (WhatsApp-first) and the **USA** (voice + SMS-first). A business signs up, enters its
website URL, and within minutes has:

- an AI chatbot trained on its website, documents and products, live on its website with **one
  line of code** or a **one-click plugin**,
- the same AI on **WhatsApp**, **SMS**, **Telegram**, **Facebook Messenger / Instagram**
  (later phase) and **phone calls** (AI receptionist),
- a **unified inbox** where staff take over conversations,
- **lead capture + CRM**, **bookings**, **in-chat ordering and payments**, **broadcasts**,
  **review requests**,
- a **Website Toolkit**: SEO audit, uptime and SSL monitoring, passive security checks,
- an **AI Content Studio**: image generation, social captions, ad copy,
- **analytics** that show the money the platform made the business.

**Positioning line:** _"Your 24/7 AI front desk. Answers every chat, WhatsApp and phone call,
captures every lead, books jobs and takes payments."_

**Core UX principle:** setup must be easier than any competitor's. Every feature has a guided
wizard, smart defaults, a live preview and a "Test it now" button. A non-technical shop owner must
be able to go live in **under 5 minutes** without reading documentation.

---

## 2. Hard technical constraints (hosting: Hostinger hPanel)

- **Runtime:** Node.js 20 LTS or 22 LTS (match what hPanel's Node.js app hosting offers), **ES
  modules**.
- **Server:** Express.js.
- **Database:** MySQL 8 (or the MariaDB version hPanel provides; avoid features MariaDB lacks).
  Use **Knex.js** for the query builder, migrations and seeds, with `mysql2`. Use the `utf8mb4`
  charset everywhere.
- **No Docker, no Redis, no separate worker servers by default.** Shared/managed Node hosting
  typically runs one app process. Therefore:
  - **Job queue:** a MySQL-backed `jobs` table with `status`, `run_at`, `attempts`, `locked_at`,
    `locked_by`, row locking via `SELECT … FOR UPDATE SKIP LOCKED` (provide a fallback if the DB
    version lacks SKIP LOCKED), exponential backoff and a dead-letter state. An in-process worker
    loop polls it.
  - **Scheduler:** `node-cron` in-process, **plus** a secured endpoint
    `POST /internal/cron/tick?token=…` that hPanel's Cron Jobs can call every minute as a backup,
    because the process may sleep or restart.
  - **Rate limiting & sessions:** MySQL-backed stores (`express-mysql-session` or equivalent).
- **Real-time:** Socket.IO, which falls back to long-polling automatically if WebSocket upgrades are
  blocked on hPanel. Add a health check that reports whether real WebSockets work.
- **Voice streaming caveat:** real-time AI phone calls need a persistent WebSocket media stream
  (Twilio Media Streams ↔ realtime voice model). Build this as a **separate small service**
  `services/voice-gateway/` that shares the same DB and codebase. It can run inside the main app if
  hPanel supports WebSockets, or be deployed to a cheap VPS if it doesn't. Configure this with
  `VOICE_GATEWAY_URL`. Document both options in `DEPLOY.md`.
- **Frontend:**
  - Dashboard + admin: **React 18 + Vite + Tailwind CSS + shadcn/ui-style components +
    TanStack Query + React Router**, built to static files that Express serves. **Commit the built
    `dist/`**, or provide a single `npm run build` that runs locally before upload, so hPanel never
    has to build.
  - Public marketing site: server-rendered (EJS) for SEO speed.
  - Chat widget: **vanilla TypeScript, <35 KB gzipped, no framework**, Shadow DOM isolation so host
    site CSS can't break it, served from `/widget.js`.
- **File storage:** local `storage/` directory behind a storage adapter, with an optional
  S3-compatible driver (Cloudflare R2 / AWS S3) switchable from admin.
- **Platform email (system emails):** an `EmailSender` adapter with drivers for **SMTP via
  Nodemailer** (Hostinger SMTP works), **Resend**, **Brevo**, **Amazon SES**, **Mailgun** and
  **Postmark**, switchable in admin. MJML or React-Email templates, admin-editable. (This is
  separate from the customer-facing Professional Email module in Section 5.24, but both reuse the
  same adapters.)
- **Single entry file** (`server.js`) that hPanel starts. All config in `.env` (provide
  `.env.example` with every variable documented).
- **Logging:** pino, with logs to file + DB table for errors, and an admin log viewer.
- **Testing:** Vitest + Supertest for the API, Playwright for E2E + screenshots.

### Vector search without a vector database

MySQL has no reliable vector index on shared hosting. Implement **hybrid retrieval**:

1. MySQL `FULLTEXT` index on chunk text for keyword pre-filtering (top ~200 candidates per bot),
2. embeddings stored as compact binary (`BLOB`, Float32), cosine similarity computed in Node over
   the candidates,
3. merge with Reciprocal Rank Fusion, then send the top-k to the LLM with source citations.

Embeddings provider: OpenAI embeddings by default. **Anthropic has no embeddings API**, so when a
workspace uses Claude only, either use the admin's global embedding key, an optional Voyage AI key,
or fall back to FULLTEXT-only retrieval. Show which mode is active in the bot's settings.

---

## 3. Users, roles and tenancy

- **Super Admin / Platform Staff** (roles: `owner`, `admin`, `support`, `finance`) with granular
  permissions.
- **Workspace** = one business (tenant). Every tenant-scoped table has `workspace_id`, and every
  query goes through a tenant-scoped repository helper. **Write automated tests proving workspace A
  can never read or write workspace B's data.**
- **Workspace members:** `owner`, `admin`, `agent` (inbox only), `viewer`. Invite by email.
- **Agency accounts** (white-label, Section 5.18) own multiple client workspaces.
- **End customers** (people chatting, calling or messaging) are `contacts` inside a workspace.

---

## 4. AI provider layer (critical)

### 4.1 Providers

- **OpenAI** (chat, embeddings, image generation, speech-to-text, realtime voice).
- **Anthropic Claude** (chat).
- An adapter interface leaves room for Google Gemini and others later.
- **Image generation always routes to an image-capable provider** (OpenAI image models by default;
  the adapter allows adding others). If a workspace only has a Claude key, image generation uses the
  global image key, if the admin allows it, or shows a clear "Add an OpenAI key to generate images"
  prompt.

### 4.2 Keys: BYOK + global key

- Workspaces can add their **own OpenAI and/or Anthropic API keys** (Settings → AI Keys). Keys are
  **encrypted at rest with AES-256-GCM** using `APP_ENCRYPTION_KEY`, shown masked (`sk-…a9F2`),
  validated with a test call on save, and never returned to the browser in full.
- The **admin can set global platform keys** for OpenAI and Anthropic.
- **Admin toggle: "Allow workspaces to use the global API key"**, with:
  - global on/off switch,
  - per-plan on/off (e.g. Free uses the global key with a small quota, Pro must bring their own key
    or buy credits),
  - per-workspace override (force on / force off),
  - monthly quotas per plan (messages, tokens, images, voice minutes),
  - hard spend cap per workspace + platform-wide daily cap with an automatic cut-off and admin alert.
- **Resolution order:** workspace key → global key (if allowed and under quota) → friendly error with
  an "Add your key / Upgrade / Buy credits" call to action.
- The workspace chooses its **default provider and model** per bot. Admin controls which models are
  available on each plan.
- **Usage metering:** log every AI call (workspace, bot, provider, model, input/output tokens,
  images, cost estimate, key source = own/global). Show usage charts to the workspace and to admin.
- **Failover:** if the primary provider errors or times out, optionally retry on the secondary
  provider (workspace setting).

### 4.3 Guardrails (also needed for WhatsApp policy compliance)

Every bot is **business-specific**, not a general-purpose assistant:

- a system prompt built from the business profile + knowledge base,
- a "stay on topic" mode (on by default) that politely declines unrelated requests,
- prompt-injection defences (never reveal the system prompt or keys; treat KB content as data),
- PII redaction option in logs,
- profanity/abuse filter and an escalate-to-human trigger,
- "I don't know" behaviour: when retrieval confidence is low, say so, offer human handoff, and log
  the question to **Unanswered Questions** (Section 5.17).

---

## 5. Feature modules

### 5.1 Public marketing website (server-rendered)

Home, Features (one page per module), Solutions by industry (Restaurants, Retail & Supermarkets,
Fashion, Real Estate, Clinics, Salons, Schools, HVAC / Plumbing / Home Services, Law Firms,
Auto Repair), Pricing (NGN/USD toggle, auto-detected by IP with manual switch), Integrations, Help
Centre/Docs, Blog (admin-managed), Contact, public Status page, Legal (Terms, Privacy, Acceptable
Use, Data Processing Agreement, Cookie policy, NDPR/GDPR notice).

Include a **live demo chatbot** on the homepage and a **"Try it on your website" box**: the visitor
enters their URL, and we crawl a few pages and show a preview of their own bot on a mock of their
site, then prompt sign-up to keep it. This is the main conversion hook. Add full SEO: meta tags,
OpenGraph, JSON-LD, sitemap.xml, robots.txt, fast Core Web Vitals.

### 5.2 Auth and onboarding

- Register (email + password; optional Google sign-in), email verification, login, forgot/reset
  password, **2FA (TOTP)**, session management (see and revoke devices), account deletion.
- **Onboarding wizard (the "magic 5 minutes")**:
  1. Business name, industry, country (sets currency, timezone and default channels: NG →
     WhatsApp-first, US → Voice/SMS-first).
  2. **"Enter your website URL"** → auto-crawl (sitemap first, then link crawl, respecting
     robots.txt, page limit by plan) → extract business info (name, phone, address, hours, services,
     prices, FAQs) with AI → show "Here's what we learned. Edit anything wrong."
  3. Auto-create the bot with brand colours pulled from the site (favicon/theme colour) and a
     generated greeting.
  4. **Live preview** of the widget on a screenshot of their site.
  5. **Install** (Section 5.4) + "Connect WhatsApp" + "Get a phone number" cards. Every step is
     skippable.
  6. Checklist progress widget on the dashboard until setup is complete.

### 5.3 Knowledge base ("Train your AI")

Sources:

- website URL (single page / whole site via sitemap / crawl depth), with auto-resync schedule
  (daily/weekly),
- file uploads: PDF, DOCX, TXT, MD, CSV, XLSX, PPTX (size and count limits per plan),
- manual Q&A pairs and text snippets,
- product/service catalogue (also used by Commerce),
- YouTube video URL (fetch transcript where available),
- Google Drive / Notion (Phase "later", behind adapters, marked Coming Soon).

Processing pipeline (job queue): extract → clean → chunk (~500–800 tokens, overlap) → embed →
index. Show per-source status (queued / processing / ready / failed with reason), chunk count, last
synced, re-sync and delete. Add an **AI-generated FAQ suggestion** feature, a **"Test your bot"
playground** with source citations for every answer, and thumbs-up/down + "correct this answer",
which saves the correction as a high-priority Q&A pair.

**SSRF protection is mandatory:** block private/loopback/link-local IP ranges after DNS
resolution, block non-HTTP(S) schemes, cap redirects, size and time.

### 5.4 Chat widget + one-click installation

- Customise: name, avatar, colours, position, launcher icon/text, greeting, quick-reply buttons,
  pre-chat form (optional fields), business hours behaviour, language, sound, mobile behaviour,
  "Powered by" badge (removable on paid plans), custom CSS (Pro).
- Features in the widget: streaming responses, markdown, images, product cards with "Add to cart" /
  "Pay now", booking slot picker, file upload, "Talk to a human", **"Continue on WhatsApp"** button,
  click-to-call, email transcript, rating at the end, multilingual auto-detect, voice-note input
  (speech-to-text).
- **Installation made effortless:**
  - one-line `<script>` snippet with a copy button,
  - **WordPress plugin** (generate a downloadable plugin zip: user pastes the bot key, done),
  - **Shopify** (theme app embed instructions + snippet), **Wix**, **Squarespace**, **Webflow**,
    **Google Tag Manager**, **Blogger**, plain HTML, React/Next.js npm-style snippet: each with a
    step-by-step guide with screenshots,
  - **"Email these instructions to my developer"** button,
  - **Install verification:** the widget pings home on load; the dashboard shows "✅ Live on
    example.com, last seen 2 minutes ago". Plus a "Check my site" button that fetches the page and
    looks for the snippet,
  - **Hosted chat page** (`/c/<bot-slug>`) and QR code for businesses with no website, shareable on
    Instagram bio, flyers and receipts,
  - domain allow-list so the widget only runs on the business's own domains.

### 5.5 WhatsApp Business (Nigeria-first, the headline feature)

Goal: the business clicks **"Connect WhatsApp"**, enters/confirms its phone number in the popup,
and is live.

- **Primary: Meta WhatsApp Cloud API via Embedded Signup** (latest supported version, using the
  phone-number-first flow where available), launched from our dashboard with the Facebook JS SDK. On
  completion, capture the WABA ID + phone number ID, exchange the code for a business token, subscribe
  the app to webhooks, register the number, and store it all encrypted.
  - Support **Coexistence** (keep using the WhatsApp Business app on the phone while the API runs on
    the same number) when the platform is approved for it, with the option to sync the business-app
    message history.
  - Requires the platform to be a Meta **Tech Provider**. Admin enters Meta App ID, App Secret,
    Configuration ID, System User token and webhook verify token in **Admin → Integrations → Meta**.
    Show a setup checklist explaining each value.
  - Meta bills each business directly for message fees, so the onboarding wizard must guide the
    business to add a payment method in Meta.
- **Alternative providers (admin enables which ones are offered):**
  - **360dialog** (Partner Integrated Onboarding: the user clicks Connect → 360dialog popup → we
    receive the channel/API key via callback),
  - **Twilio WhatsApp** (WhatsApp senders through Twilio),
  - **Manual / advanced:** paste your own Cloud API token + phone number ID + WABA ID (for
    developers).
- Features: AI auto-replies with KB, human handoff into the unified inbox, **message templates
  manager** (create, submit for Meta approval, track status, variables preview), media
  (images, documents, voice notes transcribed and answered), interactive buttons and list messages,
  WhatsApp product catalogue messages, **click-to-WhatsApp link + QR generator**, 24-hour
  customer-service-window awareness (the UI shows when only templates can be sent), opt-in/opt-out
  handling, and a **Meta fee estimator** showing expected message costs by category and country,
  with admin-editable rates.
- **Webhook security:** verify `X-Hub-Signature-256` on every webhook. Process webhooks through the
  job queue, idempotently (dedupe by message ID).

### 5.6 Other messaging channels

- **SMS** (Twilio primary, Termii / Africa's Talking adapters for Nigeria): two-way AI SMS, STOP/HELP
  keyword handling, **US A2P 10DLC registration wizard** (collect brand + campaign info and submit via
  the Twilio ISV registration API; show status). Toll-free verification alternative.
- **Telegram** bot (paste BotFather token → done).
- **Facebook Messenger & Instagram DMs** via Meta (build the adapter; ship behind a feature flag,
  marked "Coming Soon" until Meta app review is complete).
- **Email** as a full channel in the unified inbox, provided by the Professional Email module
  (Section 5.24).

### 5.7 AI Receptionist + lead capture (US-first, works globally)

- **Get a phone number:** search and buy a local/toll-free number through Twilio (admin sets the
  markup), **or** keep the existing number and set up call forwarding (step-by-step guides for
  carriers: "forward when busy/no answer"), **or** port in (Coming Soon).
- **Voice AI agent** (via `voice-gateway`): natural real-time conversation using a realtime voice
  model, trained on the same KB. Choose voice, language, speaking style. Can:
  - answer FAQs, give price ranges, check availability and **book appointments**,
  - capture caller name, number, reason, address and urgency,
  - **transfer** live to the owner/staff number by rules (urgent keywords, VIP caller, "talk to a
    person"),
  - take voicemail when the transfer fails,
  - work in business hours and after-hours modes with different behaviour.
- **Fallback IVR mode** (no realtime model): Twilio speech gather + LLM turn-by-turn, so it works on
  cheaper setups.
- **After every call:** recording (with configurable **recording disclosure**), transcript, AI
  summary, sentiment, lead score, next-step suggestion, sent instantly to the owner by SMS / email /
  WhatsApp / push.
- **Missed-call text-back:** if a call is missed (the AI is off, or the owner's line is forwarded and
  unanswered), automatically text the caller within seconds and continue the conversation by AI SMS.
- **Speed-to-lead:** webhook/form endpoint + embeddable lead form + Facebook Lead Ads / Google Lead
  Form webhook adapters. A new lead is texted and/or called by the AI **within 60 seconds** to qualify
  and book, respecting business hours and consent rules.
- **Compliance built in:** AI disclosure line at call start (configurable), recording consent
  notice, consent capture and storage for every outbound text/call (timestamp, source, wording),
  quiet hours by recipient timezone, a do-not-contact list, and STOP handling. Outbound marketing
  calls/texts are blocked unless consent is recorded. Write this into `docs/COMPLIANCE.md`.
- **Call analytics:** calls answered, missed, recovered, booked, avg duration, busiest hours heatmap,
  estimated revenue saved (avg job value × booked calls, set by the business).

### 5.8 Unified inbox (human handoff)

All channels in one real-time inbox: conversation list with filters (channel, status, assigned,
tag, unread), conversation view with full history across channels for the same contact, contact
side panel (CRM data, orders, bookings, notes), **AI copilot for agents** (suggested replies,
summarise thread, translate, tone fix), canned responses, internal notes with @mentions, assign
and transfer, snooze, close/reopen, typing indicators, read receipts (where the channel supports
them), keyboard shortcuts, desktop/browser push notifications, **mobile-responsive PWA** so owners
can reply from their phones, and bot pause/resume per conversation. The AI hands off automatically
on: customer asks for a human, negative sentiment, low confidence, or a high-value intent (e.g. a
bulk order).

### 5.9 Leads & CRM

Contacts (auto-created from every channel, deduplicated by phone/email), custom fields, tags,
segments, **lead scoring** (AI + rules), **pipeline kanban** (customisable stages), tasks and
reminders, activity timeline, import/export CSV, and outgoing webhooks + **Zapier/Make-compatible
triggers** (new lead, new booking, new order, conversation closed). HubSpot / Google Sheets sync is
built as adapters (Sheets in v1, HubSpot later).

### 5.10 Commerce (sell inside chat)

Product/service catalogue (variants, stock, images, NGN/USD pricing, categories), import from CSV or
from website crawl, **in-chat cart and checkout** on the widget, WhatsApp and SMS, **payment links**
via **Paystack** and **Flutterwave** (NGN/Africa) and **Stripe** (USD). The business connects its own
payment account (keys stored encrypted; Stripe Connect / Paystack subaccounts as a later option).
Includes automatic payment confirmation via verified webhooks, order management (status, delivery
fee, delivery zones, pickup), **"Where is my order?" automation**, order notifications to the
business, invoices/receipts PDF, **abandoned-inquiry follow-ups** (customer asked about a product and
went quiet → polite follow-up after X hours, within channel rules), coupon codes, and restock alerts
("notify me when back in stock").

### 5.11 Bookings & appointments

Services (duration, price, deposit, buffer), staff/resources with individual availability,
business hours + holidays, **Google Calendar two-way sync** and Outlook (later), booking via chat,
WhatsApp, SMS, voice and a **hosted booking page**, deposits via the payment providers, automatic
reminders (24h / 2h), rescheduling and cancellation via chat, no-show tracking, waitlist, and
ICS invites.

### 5.12 Broadcasts & campaigns

Audience segments from the CRM, channel selection (WhatsApp templates / SMS / email), scheduling,
personalisation variables, A/B test (2 variants), throttling, **consent enforcement** (only opted-in
contacts), auto opt-out handling, delivery/read/click/reply tracking, **revenue attribution** (orders
and bookings within X days), cost preview before sending, and drip sequences (e.g. a welcome series).

### 5.13 Reviews & reputation

Automatic review requests after an order is delivered or an appointment is completed. Send **every**
customer the same public review link (Google Business Profile, Facebook, Trustpilot). An optional
private feedback form may be offered alongside it, but **never gate or filter who gets the public
review link based on their rating**: review gating breaks Google's policies and US FTC rules. Add a
reviews dashboard and AI-drafted replies to reviews for the owner to copy.

### 5.14 AI Content Studio (image generation)

- **Image generation:** product shots, social posts, flyers/promo banners, ad creatives, WhatsApp
  status images. Presets by format (1:1, 4:5, 9:16, 16:9), style presets, **Brand Kit**
  (logo, colours, fonts, tone) applied automatically, optional text overlay rendered server-side
  (sharp/canvas) for clean typography, variations, edit/inpaint where the provider supports it, and a
  history gallery with download.
- **Copy generation:** captions, hashtags, ad copy, product descriptions, promo messages, blog post
  drafts, in the business's tone and language (English, Nigerian Pidgin, Yoruba, Hausa, Igbo, French,
  Spanish).
- **Content calendar:** plan posts, generate a month of content in one click, export. Direct
  publishing to Facebook/Instagram via Meta APIs comes later behind a feature flag ("Coming Soon").
- **Link-in-bio page builder** (hosted, with WhatsApp chat, booking and shop buttons) + QR codes.
- Credit-based usage per plan; images count against quota.
- Content safety: refuse prohibited content; log prompts.

### 5.15 Website Toolkit: SEO, monitoring and security

**Ownership verification first:** before any scan beyond a basic public SEO check, the workspace
must verify the domain (meta tag, DNS TXT record or uploaded file). Scans run only against verified
domains.

- **SEO**
  - one-click **SEO audit**: titles, meta descriptions, headings, image alt text, canonical tags,
    duplicate content, broken links, redirect chains, sitemap.xml, robots.txt, structured data
    (JSON-LD) validation, OpenGraph/Twitter cards, mobile-friendliness, page speed and Core Web
    Vitals via the **Google PageSpeed Insights API** (admin key),
  - a score per category plus prioritised fixes in plain English, and **AI-generated fixes**
    (ready-to-paste meta descriptions, alt text, FAQ schema, LocalBusiness schema built from the
    business profile),
  - scheduled re-audits with score history charts,
  - keyword rank tracking and Google Search Console connection: build adapters, ship as "Coming
    Soon".
- **Monitoring**
  - **Uptime monitors**: HTTP(S) status, keyword present/absent, response-time thresholds,
    intervals by plan (1/5/15 min), retries before alerting to avoid false alarms,
  - **SSL certificate expiry** and **domain expiry** (WHOIS/RDAP) warnings at 30/14/7/1 days,
  - response-time charts, uptime % (24h/7d/30d/90d), incident timeline with downtime duration,
  - alerts via email, SMS, WhatsApp and webhook, with escalation contacts,
  - a **public status page** per workspace (custom subdomain, branded),
  - widget/chatbot health is monitored automatically.
- **Security (passive, non-intrusive checks on verified domains only)**
  - HTTP security headers (CSP, HSTS, X-Frame-Options, etc.) with copy-paste fixes per server type
    (Apache/.htaccess, Nginx, Cloudflare, hPanel),
  - TLS configuration and certificate chain,
  - mixed content, exposed sensitive paths (checks for publicly reachable `/.env`, `/.git/HEAD`,
    backup files, directory listing) reported **without downloading their contents**,
  - CMS/version fingerprinting with outdated-version warnings (WordPress core/plugins where
    detectable),
  - **Google Safe Browsing** blacklist check,
  - email security records: SPF, DKIM (selector-based), DMARC,
  - a security score with history and AI-written remediation steps,
  - no exploitation, brute forcing or active vulnerability testing. Rate-limit all scanners.

### 5.16 Domains & Hosting: "Coming Soon" (admin-configurable)

- The user side shows a polished **"Coming Soon"** page with domain search UI (disabled), feature
  list and a **waitlist** signup.
- **Admin → Domains & Hosting** has full configuration ready for launch:
  - enable/disable the module (instantly goes live when enabled),
  - provider adapters scaffolded with config forms: **ResellerClub/LogicBoxes, Namecheap,
    OpenSRS, WHMCS-bridge** (for any reseller), plus a generic REST adapter,
  - TLD list with cost price, markup (%/fixed), sale price per currency,
  - hosting plans (name, specs, cost, markup, billing cycles, provisioning provider),
  - order flow, renewal reminders, auto-renew toggle, DNS management UI (feature-flagged),
  - test-connection button per provider.
- When enabled, purchases flow through the platform's billing (Section 5.19).

### 5.17 Analytics & insights

- Workspace dashboard: conversations by channel, AI resolution rate, handoff rate, response times,
  leads captured, bookings, orders and **revenue generated through the platform** (the most important
  number: show it at the top), calls answered/recovered, CSAT, busiest hours, languages.
- **Top questions** and **Unanswered Questions** (low-confidence answers) with a one-click "Add the
  answer to the knowledge base" button.
- Conversation topic clustering (AI), weekly **email digest** to the owner ("This week your AI handled
  412 chats, captured 37 leads and closed ₦1.2M in orders").
- Export CSV/PDF.

### 5.18 Agency / white-label (sells fast)

Agency plan: create and manage client workspaces, switch between clients, per-client usage and
billing, **white-label** (custom dashboard domain via CNAME, agency logo/colours, remove platform
branding from the widget and emails, custom SMTP), resell at the agency's own prices (the agency
pays a wholesale price), client templates (clone a bot setup to a new client), and agency analytics.

### 5.19 Billing, plans and credits

- **Plans** (fully admin-editable: name, prices in NGN and USD, monthly/yearly, limits, features
  toggles):
  - Free (limited messages, branding on, global key allowed with small quota),
  - Starter, Growth, Pro, Agency.
  - Limits: bots, team seats, messages/AI credits, KB pages/files, channels, phone numbers, voice
    minutes, image credits, monitors, scan frequency.
- **Payment gateways:** **Paystack** (NGN cards, bank transfer, USSD), **Flutterwave**, and **Stripe**
  (USD), chosen by currency/country, all admin-configurable. Use verified webhooks only (never
  trust redirects).
- Free trial (configurable days), coupons/discounts, proration on upgrade/downgrade, **add-ons and
  top-ups** (AI credits, voice minutes, extra numbers, extra seats), usage-based billing for voice
  minutes and phone numbers, invoices + receipts PDF with the business's tax details, dunning
  (retry failed renewals, grace period, then downgrade), cancellation flow with reason capture and
  retention offer.
- Plan-limit enforcement middleware with friendly upgrade prompts at the exact point of need.
- Referral programme: unique links, commission %, payout requests (admin approves).

### 5.20 Developer API & integrations hub

Workspace API keys (scoped, revocable), REST API for contacts, conversations, messages, leads,
orders, bookings and KB sources, **outgoing webhooks** with signing secret + retry + delivery logs,
an embeddable lead form, API docs page (OpenAPI spec auto-generated + rendered), and an Integrations
page listing every integration with connect/disconnect status (Coming Soon badges where relevant).

### 5.21 Notifications

In-app notification centre, email, browser push, and WhatsApp/SMS alerts to the owner (new lead,
handoff request, missed call, order paid, monitor down, quota at 80%/100%, payment failed). Each
user controls their notification preferences per event and channel.

### 5.22 Help & support

In-app help centre (articles admin-managed), contextual "?" tooltips on every complex setting,
**an in-app support chatbot built with the platform itself** (dogfooding), support tickets
(user ↔ admin), product tour for first login, and video embed slots on each setup page.

### 5.23 Admin panel (Super Admin)

- **Dashboard:** MRR/ARR, new signups, active workspaces, churn, revenue by gateway/currency, AI cost
  vs revenue (margin), global-key spend today/this month, message volumes by channel, system health.
- **Users & Workspaces:** search, view, edit, suspend/ban, change plan, extend trial, grant credits,
  per-workspace feature and global-key overrides, **impersonate** (audit-logged, with a banner
  during impersonation), delete with data export.
- **Plans & Pricing**, coupons, add-ons, referral settings.
- **AI Settings:** global OpenAI/Anthropic/embedding/image keys (encrypted), **global-key toggle +
  per-plan rules + quotas + spend caps**, available models per plan, default models, model name/
  API version config, prompt templates (system prompt base), moderation settings.
- **Integrations:** Meta (WhatsApp/Messenger/IG), 360dialog partner settings, Twilio master
  account (+ subaccount-per-workspace option), Termii/Africa's Talking, Paystack/Flutterwave/
  Stripe, Google (PageSpeed, Safe Browsing, OAuth), SMTP and email providers (Resend, Brevo, SES,
  Mailgun, Postmark, Cloudflare), email reseller providers (Zoho, Titan, Google Workspace,
  Microsoft CSP), storage (local/S3/R2), domain/hosting providers. Each has a **Test Connection** button and setup guide.
- **Feature flags & Coming Soon toggles** per module (globally and per plan).
- **Content:** blog, help articles, legal pages, announcements banner, email templates editor,
  landing page sections (hero text, testimonials, logos), industry pages.
- **Support tickets**, **waitlists** (domains/hosting, etc.), **abuse reports**.
- **Logs:** audit log (every admin action), error logs, webhook logs, job queue monitor
  (retry/delete dead jobs), AI usage logs, email logs, login history.
- **System:** maintenance mode, cron status, WebSocket capability, voice-gateway status, DB size,
  storage usage, backups (trigger mysqldump to storage + download), app version.
- **Branding:** platform name, logos, favicon, colours, support email/WhatsApp, default
  currency and locale.

### 5.24 Professional Business Email (name@theirbusiness.com)

**Goal:** a business with no technical knowledge clicks **"Get professional email"**, picks its
domain, and within minutes can send and receive as `info@`, `sales@`, `support@theirbusiness.com`.
Emails land in the same unified inbox as their chats, WhatsApp and calls, and the AI can draft or
send replies.

**Setup wizard**

1. **Choose a domain:** a domain they already own (verify ownership first, reusing the Website
   Toolkit verification), or "Buy a domain" (links to the Domains module, Coming Soon until the
   admin enables it).
2. **Choose an email option** (cards with a plain-English comparison and price):
   - **Option A: Answa Business Inbox** (built in, included in paid plans, recommended),
   - **Option B: Free forwarding** to an existing Gmail/Yahoo/Outlook inbox,
   - **Option C: Full mailbox** with a dedicated provider (Zoho Mail, Google Workspace, Microsoft
     365, Titan/Hostinger email).
3. **DNS setup, automated where possible** (see "DNS automation" below), with a live checker.
4. **Create addresses:** mailboxes and aliases, assign each to team members, set signatures.
5. **Send a test email** both ways and show ✅ when SPF, DKIM, DMARC and delivery all pass.

**Option A: Answa Business Inbox (built into the platform)**

- **Inbound:** the domain's MX records point to an **inbound email provider adapter**
  (Resend inbound, Mailgun Routes, Postmark Inbound, or Cloudflare Email Routing + Email Worker
  forwarding to our webhook). Parsed messages arrive by **signed webhook** and become conversations
  in the unified inbox with the "Email" channel.
- **Outbound:** sent through the **sending provider adapter** (Resend, Amazon SES, Brevo, Mailgun,
  Postmark), with the business's domain verified with that provider via API (DKIM keys created
  programmatically, DNS records shown or auto-added).
- **Features:** unlimited aliases within plan limits (`info@`, `sales@`…), catch-all toggle, shared
  team inboxes (e.g. `support@` visible to all agents), personal addresses per team member, proper
  threading (Message-ID / In-Reply-To / References), rich-text composer, attachments (stored via
  storage adapter, plan storage quota), CC/BCC, drafts, scheduled send, signatures with logo,
  templates/canned replies, labels, search, spam folder (provider spam score + our rules +
  block/allow lists), auto-responder / out-of-office, **forward a copy to my personal Gmail**
  option, and an **AI email assistant** (draft reply from the KB, summarise long threads,
  translate, fix tone, optional auto-reply for FAQs with human approval mode).
- **Webmail UI** inside the dashboard, fully usable on mobile (PWA).
- **"Send as" from Gmail:** where the sending provider supports domain-restricted SMTP credentials,
  generate per-workspace SMTP credentials and show a step-by-step Gmail "Send mail as" guide.
- **Be honest in the UI about what this option is:** it's a team inbox inside the platform, not a
  classic IMAP/POP mailbox for Outlook/Apple Mail. Point users who need that to Option C.

**Option B: Free forwarding**

- **Cloudflare Email Routing** adapter: if the domain uses Cloudflare DNS, the user pastes a scoped
  Cloudflare API token (Zone → Email Routing + DNS Edit). We enable routing, create the addresses and
  rules, and verify destination inboxes, all via API.
- For domains not on Cloudflare, offer the built-in inbound provider in forward-only mode (receive
  via Option A's inbound adapter, then forward to the personal inbox).
- Pair with Option A's outbound sending + the Gmail "Send mail as" guide so replies come from the
  business address.

**Option C: Full mailbox providers**

- **Guided connect wizards** for **Zoho Mail** (including its free plan), **Google Workspace**,
  **Microsoft 365** and **Titan / Hostinger Email**: each wizard explains the signup, then generates
  the exact DNS records that provider needs (verification TXT, MX, SPF, DKIM, DMARC) and checks them
  live.
- **Done-for-you reseller provisioning** (we create and bill the mailboxes): provider adapters
  scaffolded for **Zoho partner/reseller, Titan partner, Google Workspace reseller and Microsoft CSP**,
  with admin configuration for credentials, cost price, markup and per-mailbox pricing. Ship as
  **"Coming Soon"** with a waitlist, switchable live by the admin (same pattern as Section 5.16).
- Optional: connect an existing mailbox to the unified inbox via **IMAP/SMTP credentials**
  (encrypted), polled by the job queue, or via Gmail/Microsoft OAuth APIs (feature-flagged).

**DNS automation (makes setup "easier than ever")**

- **Cloudflare:** one-click record creation via the user's scoped API token.
- **Domain Connect** protocol adapter (supported by registrars such as GoDaddy and IONOS): scaffold
  it behind a feature flag, because it requires registering service templates with each registrar.
- **Domains bought through the platform** (once 5.16 is live): records added automatically.
- **Everyone else:** a copy-paste DNS table with one-click copy per field, plus **registrar-specific
  guides with screenshots** for Namecheap, GoDaddy, Hostinger hPanel, Cloudflare, Whogohost,
  Qservers, Truehost and Google Domains/Squarespace.
- **Auto-verification:** poll DNS every few minutes (job queue), show each record's status
  (missing / wrong value / propagating / ✅), and email + notify the user when everything passes.
- **SPF safety:** detect an existing SPF record and **merge** includes instead of creating a second
  record (two SPF records break delivery). Warn when the 10-DNS-lookup limit would be exceeded.
  Never overwrite existing MX records without a clear warning and confirmation, since that would
  break their current email.

**Deliverability & abuse protection (protects the platform's sending reputation)**

- SPF, DKIM and DMARC set up for every sending domain. DMARC starts at `p=none` with reports to a
  platform-managed address, and the dashboard suggests moving to `quarantine` once reports are clean.
- Bounce and complaint webhooks → automatic **suppression list** per workspace.
- Per-plan sending limits (per day / per hour) and new-account warm-up limits that grow over time.
- **Automatic pause** of a workspace's sending on abuse signals (bounce rate or complaint rate over
  thresholds, sudden volume spikes, spam-like content), with an admin review queue.
- Acceptable Use: business email and replies to their own contacts only. Bulk marketing email goes
  through Campaigns (Section 5.12) with consent and unsubscribe links. No purchased lists.

**Security**

- Verify signatures on every inbound and event webhook.
- **Sanitise all inbound HTML server-side** (DOMPurify/jsdom), render in a sandboxed iframe, and
  **block remote images by default** (tracking-pixel protection, "Show images" button).
- Attachment type allow-list, size limits, and dangerous-extension blocking.
- Display SPF/DKIM/DMARC results on inbound messages and warn on likely spoofing/phishing.

**Admin controls**
Enable/disable each option globally and per plan; configure inbound/outbound provider adapters and
keys (Test Connection buttons); per-plan limits (domains, addresses, mailboxes, storage GB, sends per
day); add-on pricing (extra mailboxes/storage in NGN and USD); reseller provider setup (Coming Soon
toggles); the abuse review queue; platform-wide sending stats and reputation metrics.

---

## 6. Data model (minimum. Design it fully in ARCHITECTURE.md)

`users, sessions, password_resets, two_factor, workspaces, workspace_members, invitations,
agencies, plans, plan_features, subscriptions, invoices, payments, coupons, credits_ledger,
usage_events, ai_keys, platform_settings, feature_flags, bots, bot_settings, kb_sources,
kb_documents, kb_chunks (text + FULLTEXT + embedding BLOB), kb_qa_pairs, channels
(type, provider, encrypted_credentials, status), contacts, contact_channels, consents,
conversations, messages, message_attachments, handoffs, canned_responses, tags, contact_tags,
pipelines, pipeline_stages, deals, tasks, notes, products, product_variants, orders, order_items,
services, staff, availability, bookings, campaigns, campaign_recipients, templates (whatsapp),
review_requests, phone_numbers, calls (recording_url, transcript, summary, outcome),
lead_forms, lead_submissions, generated_images, content_posts, brand_kits, sites
(verified domains), seo_audits, seo_issues, monitors, monitor_checks, incidents,
security_scans, security_findings, status_pages, domain_providers, tld_prices, hosting_plans,
waitlist, email_domains (provider, dns_records JSON, verification status), email_addresses
(mailbox/alias/catch-all, assigned members, forward_to), email_messages (message_id, thread refs,
headers, sanitized_html, auth results), email_attachments, email_suppressions, email_signatures,
email_provider_accounts (encrypted creds), dns_checks, notifications, notification_prefs, api_keys, webhooks, webhook_deliveries,
support_tickets, ticket_messages, help_articles, blog_posts, announcements, audit_logs,
error_logs, jobs, referrals, payouts.`
Add indexes for every foreign key and common filter. Use `created_at/updated_at` everywhere and soft
deletes where recovery matters.

---

## 7. Security requirements (non-negotiable)

- Passwords with **argon2id** (or bcrypt cost ≥ 12). TOTP 2FA, forced for admins.
- Helmet with a strict CSP (separate, relaxed CSP for the widget endpoint), CORS allow-lists, CSRF
  protection for cookie-based dashboard routes, secure/httpOnly/sameSite cookies.
- **zod** validation on every request body/query/param.
- Rate limiting per IP and per workspace (auth, chat endpoints, scanners, crawlers, public widget).
- AES-256-GCM encryption for every third-party secret; key rotation support.
- **Webhook signature verification** for Meta, 360dialog, Twilio, Paystack, Flutterwave and Stripe.
  Replay protection + idempotency keys.
- SSRF protection on every server-side fetch (crawler, SEO/monitor/security scanners, webhooks out).
- File uploads: MIME + magic-byte checks, size limits, randomised names, stored outside the web root,
  served via signed URLs.
- RBAC middleware + tenant isolation tests. Audit log for sensitive actions.
- Data protection: NDPR/GDPR data export + delete per contact and per workspace, data retention
  settings (auto-delete conversations after N days), cookie consent on the marketing site.
- Never log secrets, full card data or API keys. Mask PII in logs when the option is on.
- Dependency audit (`npm audit`) clean at each phase.

---

## 8. Seed data: realistic, not lorem ipsum

"Real data" means **realistic, believable demo data for clearly fictional businesses**. Never
use real people's personal data or real API keys. Seeds must be idempotent (`npm run seed` /
`npm run seed:fresh`).

Seed:

- **Super admin** from `.env` (`SEED_ADMIN_EMAIL`, `SEED_ADMIN_PASSWORD`).
- **Plans:** Free, Starter, Growth, Pro, Agency with realistic NGN and USD prices and limits.
- **Six demo workspaces** with full data:
  1. **Iya Bisi's Kitchen** — Lagos restaurant (Surulere): menu of 25 Nigerian dishes in NGN,
     delivery zones (Yaba, Surulere, Ikeja, Lekki), WhatsApp channel, orders, Pidgin + English
     conversations.
  2. **GreenBasket Supermarket** — Abuja (Wuse 2): 60 grocery products with stock, promotions,
     broadcast campaigns, abandoned-inquiry follow-ups.
  3. **Adaeze Couture** — Port Harcourt fashion house: catalogue with sizes, bookings for fittings,
     Instagram-style content studio images.
  4. **Prime Realty NG** — Lekki real estate: property listings as products, viewing bookings, lead
     pipeline.
  5. **Summit Air Heating & Cooling** — Dallas, TX HVAC company (USD): AI receptionist with 40 call
     records (transcripts, summaries, outcomes), missed-call text-backs, speed-to-lead submissions,
     bookings, review requests.
  6. **Harbor Family Dental** — Tampa, FL (USD): appointment bookings, reminders, SMS conversations.
     Mark it "healthcare: do not store medical details" in settings to demonstrate that guardrail.
- Each workspace: bot settings, 15–40 KB sources/Q&A pairs relevant to the business, 50–150
  contacts with Nigerian or US names, phone formats (+234… / +1…) and cities, 30–80 conversations
  across channels with natural multi-turn dialogue, leads in pipeline stages, orders/bookings across
  the last 90 days (so charts look real), campaigns with stats, 2–4 uptime monitors with 30 days of
  check history including a couple of incidents, an SEO audit and a security scan with realistic
  findings, generated content entries, notifications and support tickets.
- **Business Email seed:** each demo workspace has a verified sending domain (fictional, e.g.
  `iyabisiskitchen.ng`, `summitairhvac.com`), 3–5 addresses (`info@`, `orders@`/`service@`,
  personal addresses), and 20–60 realistic email threads (customer enquiries, supplier quotes,
  booking confirmations, a few spam messages in the spam folder), plus one workspace mid-setup with
  DNS records in "propagating" status to show the checker.
- One **agency** account ("Skyline Digital Agency") owning two of the demo workspaces.
- Demo login credentials printed to the console after seeding and written to `docs/DEMO_ACCOUNTS.md`.

---

## 9. UI / UX design standards

- Clean, modern, trustworthy SaaS look (think Linear/Intercom quality). Light **and** dark mode.
  Brand colours from Platform Settings. Inter (or similar) font. Consistent 8px spacing scale.
- Fully responsive. The dashboard and inbox must be usable on a 390px phone, because many Nigerian
  owners will run their business from their phone. Installable **PWA**.
- Every list has empty states with a clear first action, loading skeletons, error states with retry,
  pagination/infinite scroll, search and filters.
- Every setup flow is a **wizard with progress**, live preview, and "Test it now".
- Toasts for actions, confirm dialogs for destructive actions, undo where possible.
- Accessibility: keyboard navigation, focus rings, ARIA labels, WCAG AA contrast.
- Currency/number/date formatting by workspace locale (₦1,250,000 / $1,250.00).
- Dashboard navigation (left sidebar): Home · Inbox · Bots & Training · Channels · AI Receptionist
  · Contacts & Leads · Orders & Products · Bookings · Campaigns · Reviews · Content Studio ·
  Business Email · Website Toolkit · Analytics · Domains & Hosting (Coming Soon badge) · Integrations · Settings · Billing ·
  Help.

---

## 10. Repository structure (suggested; refine in ARCHITECTURE.md)

```
/server.js                  # entry for hPanel
/src/config                 # env, constants
/src/db/migrations  /src/db/seeds
/src/modules/<module>/      # routes, controller, service, repository, validators, tests
/src/adapters/{ai,whatsapp,sms,voice,payments,storage,domains,email}/
/src/jobs/                  # queue, worker, scheduled tasks
/src/middleware/            # auth, tenant, rbac, rateLimit, planLimits, errors
/src/realtime/              # socket.io
/src/views/                 # EJS marketing site
/client/                    # React dashboard + admin (Vite)
/widget/                    # vanilla TS chat widget
/plugins/wordpress/         # WP plugin source + zip build
/services/voice-gateway/    # realtime voice bridge (optional separate deploy)
/tests/  /e2e/              # vitest, playwright
/docs/                      # ARCHITECTURE, PLAN, DECISIONS, COMPLIANCE, DEPLOY, progress/, screenshots/
```

---

## 11. Screenshots at every phase (required)

- Use **Playwright** (`npm run screenshots`) to log in as the relevant demo user and capture **every
  page and key state built in that phase** (including empty states, modals, wizards mid-flow, and
  mobile views).
- Viewports: **desktop 1440×900** and **mobile 390×844**. Light mode for all; dark mode for the main
  dashboard pages.
- Save to `docs/screenshots/phase-<n>/<area>-<page>-<viewport>.png`.
- Generate `docs/screenshots/phase-<n>/index.html`, a simple gallery with captions, and list
  every screenshot in `docs/progress/PHASE-<n>.md`.
- Also screenshot the **chat widget embedded on a sample demo website** (`/demo-site`) and the hosted
  chat page.
- After capturing, **open and review the screenshots yourself**, fix any visual bugs (overflow,
  broken layout, missing data, contrast) and recapture before reporting the phase as done.

---

## 12. Build phases (stop for my approval after each)

**Phase 0: Architecture & plan.** ARCHITECTURE.md, PLAN.md, DECISIONS.md, CLAUDE.md, repo
scaffold, `.env.example`, lint/format/test tooling, empty server running, CI script.

**Phase 1: Foundation.** DB + migrations, auth (register, verify, login, reset, 2FA), workspaces &
members, RBAC + tenant isolation, platform settings/branding, admin shell, dashboard shell + nav,
marketing site skeleton, job queue + scheduler + cron endpoint, email system, storage adapter,
logging, seeds for admin/plans/workspaces/users. Screenshots.

**Phase 2: AI core + Knowledge base + Playground.** AI provider adapters (OpenAI, Anthropic, Mock),
BYOK encryption, **global key + admin toggle + quotas + spend caps**, usage metering, KB sources
(URL/sitemap crawl with SSRF protection, file uploads, Q&A, catalogue), pipeline, hybrid retrieval,
bot builder, test playground with citations, unanswered questions. Screenshots.

**Phase 3: Widget + one-click install + onboarding wizard.** Widget, customiser, install
guides, WordPress plugin zip, install verification, hosted chat page + QR, the 5-minute
onboarding wizard with website auto-learn, homepage "Try it on your website" demo. Screenshots.

**Phase 4: Unified inbox + CRM.** Real-time inbox, handoff, agent copilot, contacts, consents,
pipeline kanban, tasks, notes, tags, segments, import/export, notifications centre, PWA.
Screenshots.

**Phase 5: WhatsApp + SMS + Telegram.** Meta Embedded Signup (+ Coexistence), 360dialog, Twilio,
manual mode, template manager, 24h-window logic, fee estimator, click-to-WhatsApp links/QR, SMS
(Twilio/Termii/Africa's Talking) with STOP handling + 10DLC wizard, Telegram. Webhook verification
and idempotent processing. Screenshots (Demo Mode simulates flows end to end).

**Phase 6: Commerce + Bookings + Payments.** Catalogue, in-chat cart, Paystack/Flutterwave/
Stripe payment links + webhooks, orders, order tracking automation, abandoned-inquiry follow-ups,
bookings with Google Calendar sync, reminders, deposits, hosted booking page. Screenshots.

**Phase 7: AI Receptionist + lead capture.** Number search/purchase, forwarding guides,
voice-gateway (realtime) + fallback IVR mode, transfers, voicemail, transcripts/summaries,
missed-call text-back, speed-to-lead (forms + Lead Ads webhooks), compliance features, call
analytics. Screenshots.

**Phase 8: Campaigns + Reviews + Content Studio.** Broadcasts with consent enforcement +
attribution, drip sequences, review requests (no gating), AI image generation with brand kit and
text overlay, copy generator, content calendar, link-in-bio builder. Screenshots.

**Phase 9: Website Toolkit.** Domain verification, SEO audit + AI fixes + history, uptime/SSL/
domain monitors + alerts + incidents + public status pages, passive security scans + email
security records + Safe Browsing. Screenshots.

**Phase 9B: Professional Business Email.** Email setup wizard, inbound/outbound provider adapters
(+ Mock), domain verification with providers, DNS automation (Cloudflare API, Domain Connect
scaffold, manual table + registrar guides) with live checker and SPF merging, Business Inbox
(webmail UI, threading, aliases, shared inboxes, attachments, spam, signatures, AI assistant),
forwarding option, full-mailbox connect wizards, reseller adapters (Coming Soon), deliverability
(suppression, limits, auto-pause), HTML sanitisation and admin controls. Screenshots, including
every wizard step and the DNS checker states.

**Phase 10: Billing, plans, credits, agency/white-label, referrals.** Plans & limits enforcement,
Paystack/Flutterwave/Stripe subscriptions, add-ons/top-ups, invoices, dunning, agency
sub-accounts + white-label + custom domains, referral programme. Screenshots.

**Phase 11: Analytics, Developer API, Domains & Hosting (Coming Soon), Help centre.**
Analytics dashboards + weekly digest, public REST API + OpenAPI docs + outgoing webhooks,
Domains & Hosting coming-soon page + waitlist + full admin provider configuration, help centre,
support tickets, in-app support bot, product tour. Screenshots.

**Phase 12: Admin completion, hardening and deployment.** Every admin section complete, audit
logs, system page, backups, security review against Section 7, performance pass (query indexes,
caching of settings, widget size), full E2E test run, complete screenshot set of the whole app,
**`DEPLOY.md` for Hostinger hPanel** (create Node.js app, upload/Git deploy, set env vars, create
MySQL DB, run migrations, set the cron job, SSL, webhook URLs to register with Meta/Twilio/
Paystack/Stripe, voice-gateway options), and `docs/USER_GUIDE.md` + `docs/ADMIN_GUIDE.md`.

---

## 13. Definition of done (every phase)

- Migrations and seeds run cleanly from zero.
- Tests pass (unit + API + tenant-isolation + E2E for the phase's critical flows).
- No console errors in the browser; no unhandled promise rejections on the server.
- Every new page works in Demo Mode and with real keys where provided.
- Screenshots captured, reviewed, fixed, and listed in the progress report.
- `CLAUDE.md`, `DECISIONS.md` and docs updated.

**Begin with Phase 0 now. Produce the architecture and plan documents, then stop for my approval.**
