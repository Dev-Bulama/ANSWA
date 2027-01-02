# CLAUDE.md: working conventions for this repo

Answa is a multi-tenant AI customer engagement SaaS (chat widget, WhatsApp, SMS, voice, CRM, commerce,
bookings, campaigns, website toolkit, business email). Requirements: `docs/BUILD_PROMPT.md`.
Architecture: `docs/ARCHITECTURE.md`. Phase checklist: `docs/PLAN.md`. Decisions: `docs/DECISIONS.md`.

## Process

- Build **phase by phase** (docs/PLAN.md). At the end of each phase: fresh migrate + seed, tests green,
  Playwright screenshots captured and reviewed, `docs/progress/PHASE-<n>.md` written, then **stop for
  the user's approval**.
- Record any non-obvious choice in `docs/DECISIONS.md` (D-NNN). Ask only about irreversible or truly
  ambiguous decisions.
- Check official provider docs before integrating any third-party API. Model names, API versions and
  base URLs go in `platform_settings` (defaults in `src/config/defaults.js`), never in business logic.

## Commands

| Command                                                   | What it does                                                              |
| --------------------------------------------------------- | ------------------------------------------------------------------------- |
| `npm run dev`                                             | start with `--watch`                                                      |
| `npm start`                                               | start (`server.cjs` → `server.js`; hPanel entry file is `server.cjs`)     |
| `npm test`                                                | Vitest unit + API tests                                                   |
| `npm run lint` / `npm run format`                         | ESLint / Prettier                                                         |
| `npm run ci`                                              | lint → format check → tests → build → audit                               |
| `npm run migrate` / `migrate:rollback` / `migrate:status` | Knex migrations (`scripts/db.js`)                                         |
| `npm run seed` / `npm run seed:fresh`                     | idempotent seeds / drop everything, migrate, seed                         |
| `npm run build`                                           | marketing CSS (Tailwind CLI) + SPA (Vite → `public/app`)                  |
| `npm run dev:client`                                      | Vite dev server on :5173 proxying the API on :3000                        |
| `npm run screenshots`                                     | Playwright captures → `docs/screenshots/phase-<n>/` (app must be running) |
| `npm run e2e`                                             | Playwright E2E specs in `e2e/` (app must be running, seeded)              |
| `npm run totp -- admin`                                   | current 2FA code for the seeded staff account                             |

Local DB: MariaDB. If it isn't running: `mkdir -p /run/mysqld && chown mysql:mysql /run/mysqld && service mariadb start`.
Tests use `DB_NAME_TEST` (dropped and re-migrated on every run). Quote `.env` values containing `#`.

## Code conventions

- Node ≥ 20, **ES modules**, Express 5, plain JavaScript with JSDoc types. Zod 4 for every request
  body/query/params. In zod 4, `.default()` takes the **output** value (e.g. `bool.default(true)`).
- Module layout: `src/modules/<m>/{routes,controller,service,repository,schemas,jobs}.js` + tests.
  Modules call each other's **services** only; side effects go through `src/lib/events.js`.
- Tenant data is accessed **only** through the tenant-scoped repo helper (`scoped(db, workspaceId)`).
  Workspace ID comes from `req.ctx`, never from the request body.
- Every external provider goes through `src/adapters/<kind>/` with a Mock driver (Demo Mode).
- Errors: throw `AppError(code, message, status, {details, cta})`; the middleware renders
  `{error:{code,message,details,cta}}`.
- Money: BIGINT minor units + currency. Time: UTC `DATETIME(3)`. Public IDs: ULID `public_id`.
- Secrets: AES-256-GCM via `src/lib/crypto.js`; never log them (pino redaction list in `src/lib/logger.js`).
- Server-side HTTP to user-supplied URLs **must** use `safeFetch()` (SSRF protection).
- The brand name is never hardcoded in code or templates; read it from platform settings.
- Built frontends (`public/app`, `public/widget.js`) are committed (D-006).

## Where things live (Phase 1)

- Auth/session: `src/modules/auth/*`, `src/middleware/{session,sessionStore,auth,csrf}.js`
- Tenancy: `src/middleware/tenant.js` (`/api/w/:ws/*`), `src/lib/tenantRepo.js`; every tenant route is
  listed in `TENANT_ROUTES` and covered by `tests/tenant-isolation/`. New tenant routes go on `tenantRouter`.
- Change sign-in email (D-188): `requestEmailChange` / `confirmEmailChange` / `pendingEmailChange` in `auth/service.js`,
  table `email_changes`, routes `POST|DELETE /api/auth/email`, `POST /api/auth/email/confirm`, SPA `/app/confirm-email`
  (`ConfirmEmailChange` in `pages/auth/Recovery.jsx`), `ChangeEmailDialog` in `settings/Profile.jsx`.
- Settings/branding: `src/modules/platform/settings.service.js` (`getSetting`, `setSecret`, `brandName`)
- Jobs: `enqueue()` from `src/jobs/queue.js`; register handlers with `registerJob()` and import the module
  in `src/jobs/handlers.js`. Recurring tasks: `TASKS` in `src/jobs/scheduler.js` (enqueue-only).
- Email: `sendTemplate(key, to, vars)` from `src/modules/mail/mailer.js`
- Realtime: `emitToUser` / `emitToWorkspace` from `src/realtime/io.js`
- SPA: `client/src` (`@/` alias). Server state via TanStack Query + `api()`; forms via `useForm`;
  UI primitives in `components/ui`. Sidebar items in `lib/nav.js`.
- Marketing: `src/modules/marketing/` + `src/views/` (EJS, nonce CSP; no inline scripts without `cspNonce`)

## Where things live (Phase 2)

- AI providers: `src/adapters/ai/{openai,anthropic,voyage,mock}.js`; build one with `buildDriver()` in
  `src/modules/ai/drivers.js`. Tests swap the network with `setProviderFetch()` (`src/adapters/http.js`).
- Which key answers: `resolveChat()` / `resolveEmbedding()` in `src/modules/ai/resolve.js` (own → platform →
  demo). Quotas, caps and metering: `src/modules/ai/metering.js` (`recordUsage`, `globalKeyStatus`).
- Every channel gets AI replies from `respond()` in `src/modules/ai/chat.service.js` (retrieval, prompt,
  guardrails, failover, unanswered logging, metering). Don't call providers directly from features.
- Knowledge base: `src/modules/kb/` (`extract`, `crawler` with injectable `setFetcher`, `chunk`, `vectors`,
  `retrieval`, `pipeline` jobs `kb.ingest`/`kb.embed`/`kb.resync`, `faq`).
- Bots API: `src/modules/bots/routes.js` registers on the tenant router (`registerBotRoutes`). New tenant
  routes must be registered the same way so the isolation manifest sees them; add a FILLERS entry for new
  path params in `tests/tenant-isolation/isolation.test.js`.

## Where things live (Phase 3)

- Widget source: `widget/src/*.ts` (vanilla TS, Shadow DOM) → `npm run build:widget` → `public/widget.js`
  (committed; build fails over 35 KB gzipped). Type-check with `npm run typecheck:widget`.
- Public widget API: `src/modules/widget/routes.js` mounted at `/api/widget/:key` (outside session/CSRF; token
  auth via `token.js`, CORS + domain allow-list). Conversation logic in `widget/service.js` (`visitorMessage()`
  wraps `respond()`, handoffs, transcripts). Config shape/defaults/validation: `widget/config.js`.
- Dashboard widget/channels API: `widget/admin.routes.js` (`registerWidgetRoutes`); install helpers in
  `widget/install.js` (snippet, check-my-site, WordPress zip).
- Onboarding wizard API: `src/modules/onboarding/routes.js` (state in `workspaces.onboarding`); site profile +
  suggestions in `onboarding/learn.js`; homepage trials in `onboarding/trial.js` (hidden system workspace).
- Public pages: `src/modules/marketing/widget-pages.js` (`/c/:slug`, `/c/:slug/qr.svg|png`, `/demo-site`, `/try`).
  `/demo-site?preview=1` may be framed by our own origin (dashboard live preview over postMessage).
- SPA: `pages/app/channels/*` (Channels, WidgetEditor, install guides), `pages/app/onboarding/Onboarding.jsx`.

## Where things live (Phase 4)

- Inbox: `src/modules/inbox/` (`service.js` lists/detail/`agentMessage`/`updateConversation`/typing,
  `assign.js` routing rules + round robin, `copilot.js`, `jobs.js` wake/auto-close, `routes.js` incl. saved
  replies). Outbound delivery per channel goes through `queueOutbound()` (`src/modules/messaging/outbound.js`).
- CRM: `src/modules/crm/` (`contacts.js` filters/dedupe/merge/consent/GDPR, `activity.js` timeline listeners,
  `scoring.js`, `pipeline.js`, `tasks.js` reminders, `csv.js`, `routes.js`). Contact filters (`applyFilters`)
  are shared by lists, segments and exports (and campaigns later).
- Integrations: `src/modules/integrations/` (`webhooks.js` event catalogue + signed delivery job, `sheets.js`),
  adapters `src/adapters/sheets`, `src/adapters/push`. New domain events that should be webhook triggers are
  added to `WEBHOOK_EVENTS`.
- Notifications: `notify()` in `src/modules/notifications/service.js` routes by prefs (`EVENTS` catalogue) to
  in-app, email (`notify.email`) and push (`notify.push`). PWA: `client/public/sw.js`, `/app/manifest.webmanifest`
  (in `src/app.js`), icons from `node scripts/icons.js`.
- SPA: `pages/app/inbox/*` (full-width layout: AppShell `wide` routes), `pages/app/crm/*`,
  `pages/app/integrations/Integrations.jsx`, settings `InboxSettings`, `CrmSettings`, `NotificationSettings`.
- Tests can swap transports: `setWebhookFetcher`, `setPushSender`, `setProviderFetch` (Sheets uses providerFetch).

## Where things live (Phase 5)

- Channel adapters: `src/adapters/channels/{meta,dialog360,twilio,sms-africa,telegram,mock}.js`, built by
  `channelDriver(channel)` in `index.js` (tests swap with `setChannelDriverFactory`; HTTP via `setProviderFetch`).
  Each exports a webhook parser that returns normalised events (see the header of `meta.js`).
- Inbound: `src/modules/messaging/webhooks.js` (mounted at `/webhooks`, raw bodies, signature checks) →
  `recordInbound()` (idempotent `inbound_events`) → job `messaging.inbound` (`inbound.js`: contact,
  conversation, window, media, STOP/START/HELP, then `visitorMessage({ channel, inbound })` for the AI reply).
- Outbound: `addMessage()` queues every customer-facing message on non-web channels (`queueOutbound`, job
  `messaging.send`). Check `assertCanSend(conv, { template })` before agent sends. Statuses: `updateStatus()`.
- Channel API: `messaging/routes.js` (`registerMessagingRoutes`), `channels.service.js` (connect, Embedded
  Signup, test, disconnect, simulator, click-to-chat, fees), `templates.js`, `sms-registration.js`.
- Settings group `messaging` (providers, Meta, gateways, fee rates, keywords); secrets `messaging.*`.
  Admin page `pages/admin/Messaging.jsx` (+ `GET /api/admin/messaging/checklist`).
- SPA: `pages/app/channels/{ConnectDialog,ChannelDetail,Templates,SmsRegistration,providers}.jsx`; inbox
  `TemplatePicker.jsx`; ticks/window/opt-out banners in `Thread.jsx`.
- Demo channels: provider `demo`. The simulator posts a real inbound event; receipts come from
  `messaging.simulate`, template reviews from `messaging.template.review`.

## Where things live (Phase 6)

- Commerce: `src/modules/commerce/` (`catalog.js` products/variants/stock/search + KB text, `import.js` CSV and
  website import, `cart.js` totals/coupons/zones, `orders.js` place/status/receipt PDF, `customers.js`
  `resolveCustomer`/`messageCustomer`, `chat.js` deterministic chat actions + product cards, `jobs.js`
  follow-ups/restock/KB sync, `settings.js` commerce + booking settings in `workspaces.settings`,
  `public.js` hosted pages, `routes.js`).
- Payments: adapters `src/adapters/payments/{paystack,flutterwave,stripe,paypal,mock}.js` (PayPal D-177: Orders v2,
  capture on verify, webhook created on connect + checked via `verify-webhook-signature`, no NGN →
  `chargingAccount(ws, currency)` skips it) (`paymentDriver(account)`,
  tests swap with `setPaymentDriverFactory` or `setProviderFetch`); `src/modules/payments/service.js`
  (`connectAccount`, `startPayment`, `settlePayment`, `registerPaymentHandler(purpose, fn)`), webhooks at
  `/webhooks/payments/:provider/:account`.
- Bookings: `src/modules/bookings/` (`time.js` tz helpers, `availability.js` slot engine, `service.js`
  create/cancel/reschedule/reminders/holds/calendar sync, `ics.js`, `routes.js` + `/oauth/google/calendar`).
  Calendar adapters in `src/adapters/calendar/` (`setCalendarDriverFactory`).
- Drafted services + hours (D-190): `bookings/suggest.js` (`businessKnowledge` from KB/profile, `suggestSetup` AI JSON or
  industry template + `parseHours`, `applySuggestion`), routes `POST /services/suggest(/apply)`, SPA `SuggestServicesDialog.jsx`. Team: `suggestTeam`/`applyTeam`
  (hours `null` = business hours), routes `POST /staff/suggest(/apply)`, SPA `SuggestTeamDialog.jsx`.
- Public pages (EJS + `public/js/*.js`, no inline styles or scripts): `/s/:slug`, `/s/:slug/checkout/:token`,
  `/o/:token`, `/pay/demo/:ref`, `/book/:slug`, `/b/:token` (`.ics`).
- SPA: `pages/app/commerce/*`, `pages/app/bookings/*`, `pages/app/settings/PaymentSettings.jsx`,
  `components/SectionTabs.jsx`. Widget renders `buttons` / `cards` / `link` from message payloads.

## Where things live (Phase 7)

- Receptionist: `src/modules/receptionist/` (`settings.js` receptionist + compliance settings and `isOpen`,
  `numbers.js` search/buy/release + forwarding guides, `calls.js` call records, finish, text-back,
  `analyzeCall`, owner alerts, jobs `calls.*`, `ivr.js` speech-turn engine, `tools.js` shared booking/
  transfer/message/lead tools, `realtime.js` gateway session config + tool calls, `gateway.js` stream
  tokens, `twiml.js`, `compliance.js` `canContact()` (DNC, STOP, consent, quiet hours), `leads.js`
  sources/intake/`processLead`, `form.public.js` hosted form `/f/:token`, `routes.js` + `leads.routes.js`).
- Public voice webhooks: `voice.routes.js` mounted at `/voice` (Twilio-signed; `/voice/session/:call` uses the
  HMAC stream token). Lead webhooks: `/webhooks/leads/:token`, `/webhooks/google-leads/:token`, FB `leadgen`
  inside `/webhooks/meta`.
- Voice adapters: `src/adapters/voice/{index,telnyx,signals}.js`. `voiceDriver(provider)` for an existing number,
  `voiceDriver(null, { country })` for new ones (admin default + country rules, D-067); demo driver in Demo Mode.
  Tests swap with `setVoiceDriverFactory`. Markup per provider via `markup(dialect)` in `receptionist/twiml.js`
  (twiml/texml/oneml). One-click lines: `connectLine()` in `numbers.js`; Signals routing retries in job `voice.route`.
- Gateway: `services/voice-gateway/bridge.js` (`attachVoiceGateway`; embedded from `server.js` when
  `VOICE_GATEWAY_MODE=embedded`, standalone `server.js`). Tests use fake WS servers (`tests/api/voice-gateway.test.js`).
- Every automatic text/call to a customer must go through `canContact()` first.
- SPA: `pages/app/receptionist/*`, admin `pages/admin/Voice.jsx`. Settings group `voice`, secrets `voice.{twilio.authToken,telnyx.apiKey,signals.apiKey,signals.authToken}`.

## Where things live (Phase 8)

- Campaigns: `src/modules/campaigns/` (`personalize.js` variables/links/SMS segments, `deliver.js` one message
  per channel, `service.js` audience/preview/cost/launch/stats/attribution, `jobs.js` `campaigns.batch`
  (consent + quiet hours checked per person at send time), drips `drips.tick` + triggers, `public.js`
  `/r/:token/:n` clicks and `/u/:token` unsubscribe, `routes.js`). Settings group `campaigns` (rates, throttle).
- Reviews: `src/modules/reviews/` (`service.js` settings/requests/`draftReply`, job `reviews.send`; ask-now
  `POST /review-requests { contactIds, people }` saves typed-in people as contacts first, D-193;
  `public.js` `/review/:token`: same public links for everyone, D-069).
- Content Studio: `src/modules/content/` (`images.js` driver choice/credits/`compose()` overlay with sharp,
  `safety.js` `checkPrompt()` before every generation, `brandkit.js`, `copy.js` 7 languages + demo banks,
  `calendar.js` month generator + CSV/ICS, `bio.js` + `public.js` `/l/:slug` and QR). Image adapters in
  `src/adapters/images/` (`setImageDriverFactory`). Fonts in `assets/fonts/`. Settings group `content`.
- Image quality + references + sharing (D-120): `buildPrompt` (art direction per preset, `QUALITY`, quoted text),
  `enhancePrompt` (chat model writes the brief; setting `content.enhancePrompts`), `uploadReference` +
  `loadReferences` (refs go to the driver's `edit({ images })`, OpenAI `image[]`), share links
  `content_items.share_token` → public `/i/:token` (+ `/image.png`) in `content/public.js`.
- Typeset flyers (D-121): `PRESETS[*].designed` (flyer/ad/status) → the model sets the type from `copy`
  (art director `BRIEF:`/`TEXT:` via `parseBrief`, `defaultCopy` fallback), `logoPalette()` + `designPalette()`
  (logo colours), `looksLikeLogo()` on reference upload, `businessFacts()`/`contactLine()` (brand kit
  `phone`/`location`). Settings `content.designedText`, `designQuality`, `imageUsdHigh`.
- Designed presets are fitted with `extendToRatio()` (`compose({ keepAll })`), never cropped; photos are cropped (D-166).
- Background generations (D-122): `content/generations.js` (`startGeneration`, job `content.images.generate`,
  `getGeneration`, `runGeneration`, `variationArgs`), table `content_generations`; routes take `?background=1`;
  SPA `runImageJob()` polls. Anything slow that the dashboard waits on should follow this pattern.
- SPA: `pages/app/campaigns/*` (wizard, report, drips), `pages/app/reviews/*`, `pages/app/content/*`.
- Seeds: `src/db/seeds/growth.js`.

## Where things live (Phase 9)

- Website Toolkit: `src/modules/toolkit/`:
  - `sites.js`: add, verify, schedules.
  - `seo.js`: robots, crawl, `analyzePage`, `buildIssues`, `scoreIssues`, `runAudit`.
  - `fixes.js`: AI/demo fixes.
  - `security.js`: passive checks, `headerFixes`, `scoreFindings`, `runScan`.
  - `monitors.js`: `checkOnce`, `runCheck`, retries, incidents, alerts, escalation, rollups, `uptimeStats`.
  - `service.js`: start audits/scans, jobs `toolkit.*`, serializers.
  - `routes.js` (`registerToolkitRoutes`) and `public.js` (`/status/:slug`).
  - `ai.js`: `aiText`, metered; returns null in demo.
- Network: every website/Google call goes through `webDriver()` in `src/adapters/web/index.js`:
  - tests swap it with `setWebDriver`;
  - simulated demo sites run inside `withSiteDriver(site, fn)` against `simulated.js` (D-091);
  - wrap any new code that touches a customer site the same way.
- Settings group `toolkit`; secrets `toolkit.psi.apiKey` and `toolkit.safeBrowsing.apiKey`.
- Monitors count against `assertWithinLimit('monitors')`, except widget monitors.
- SPA: `pages/app/toolkit/*`; admin tab in `pages/admin/Settings.jsx`. Seeds: `src/db/seeds/toolkit.js`.

## Where things live (Phase 9B)

- Business email: `src/modules/email/`:
  - `domains.js`: wizard steps (`startDomain`, `chooseOption`, `rebuildRecords`, `checkDomain`, Cloudflare,
    Domain Connect), `serializeDomain`.
  - `dns.js`: desired records, SPF merge + lookup count, `runDnsCheck` (ok/propagating/wrong/missing).
  - `addresses.js`, `threads.js` (`visibleThreads`, `mirrorToInbox`, `touchThread`), `receive.js`
    (`receiveEmail`: routing, spam, threading, inbox mirror, auto-reply, AI), `send.js` (compose, drafts,
    schedule, approve, `deliverInboxReply`), `deliverability.js` (caps, warm-up, suppression, auto-pause),
    `sanitize.js`, `ai.js` (job `email.ai_reply`), `jobs.js` (`email.dns_check`, `email.health`).
  - `routes.js` (`registerEmailRoutes`), `admin.routes.js` (`/api/admin/email`), `webhooks.js` (`/webhooks/email`).
- Adapters: `src/adapters/mail/` (providers + inbound parsers; `mailDriver`, `setMailDriverFactory`),
  `src/adapters/dns/` (`dnsLookup`, `setDnsLookup`, `withDomainDns`, Cloudflare, Domain Connect),
  `src/adapters/mailbox/` (reseller scaffolds).
- Demo domains are `simulated` with DNS from `email_domains.sim_dns` (`_partial` keys = propagating).
- DNS help (D-101): `dnshost.js` (`detectDnsHost` from nameservers → `REGISTRAR_GUIDES` key), `checkRecord` hints
  (proxied CNAME, doubled host), `DNS_TIPS`, and the read-only "web person" page `share.public.js` (`/dns/:token`).
- Personal-address threads are private to their owner: always go through `visibleThreads` / `threadFor`.
- Settings group `businessEmail`; secrets `businessEmail.*`. Permission `email.manage`.
- Connected mailboxes (D-104): `connected.js` (`connectMailbox`, `pollConnection`, job `email.mailboxes.poll`,
  `connectionForSender`), adapter `src/adapters/mail/connected.js` (SMTP/IMAP; tests swap with `setMailboxConnector`).
- Any-host mailboxes (D-149): providers with `keepDns` (`namecheap`, `cpanel`, `other`; `keepsDns(d)` in
  `mailboxes.js`) need no DNS records; a successful connect makes the domain active. `serversFor`, `detectMailbox`
  (MX → provider; route `/email/domains/:domainId/mailbox-detect`) in `connected.js`; `cert` errors in `explain()`.
  Check one mailbox now: `POST /email/addresses/:addressId/mailbox/check` (D-150).
  Network blips are retried quietly; only failures lasting `MAILBOX_GRACE_MS` alert (`failing_since`, D-153).
- SPA: `pages/app/email/*` (webmail `Email.jsx`, wizard `Setup.jsx`, `Settings.jsx`, sandboxed
  `MessageBody.jsx`), admin `pages/admin/BusinessEmail.jsx`. Seeds: `src/db/seeds/email.js`.

## Where things live (Phase 10)

- Limits: `effectiveLimits()` / `usage()` in `src/modules/billing/limits.js` (plan + add-ons + month credits);
  `assertWithinLimit()` / `limitError()` in `src/lib/planLimits.js`. 402 `PLAN_LIMIT` opens the SPA's
  `UpgradeDialog` (event `plan:limit` from `api()`).
- Billing: `src/modules/billing/service.js` (`subscriptionFor`, `quote`, `changePlan`, `createInvoice`,
  `startCheckout`, `chargeSaved`, `confirmPayment`, `markInvoicePaid` + `registerInvoiceEffect`,
  `runRenewals` (job `billing.renewals`, hourly), `cancel`/`resume`, `buyAddon`, `registerRenewalLines`).
  Gateways: `src/adapters/billing/index.js` (`billingDriver`, `setBillingDriverFactory`; secrets
  `billing.*`). Public: `billing/public.js` (`/billing/return|invoice|demo-pay`, `/webhooks/billing/:gateway`).
  PDF: `billing/pdf.js`. Admin: `billing/admin.routes.js`. Settings group `billing`.
- Agency: `src/modules/agency/` (`agencyFor`, clients, `cloneSetup`, domain + `setDnsResolver`, SMTP,
  `whiteLabelFor` used by the mailer, widget config and `/api/public/bootstrap`).
- Referrals: `src/modules/referrals/` (`captureReferral` on marketing pages, `recordSignup` at register,
  commission listener on `billing.invoice_paid`, `/api/referrals`).
- SPA: `pages/app/billing/{Billing,Plans,Referrals,Agency}.jsx`, `pages/admin/Billing.jsx`, plan editor in
  `pages/admin/Misc.jsx`. Seeds: `src/db/seeds/billing.js`.

## Where things live (Phase 11)

- Analytics: `src/modules/analytics/` (`service.js` `overview` revenue-first KPIs, `questions` + keyword
  `topics`, `dailyRows`/`toCsv`, digest settings in `workspaces.settings.analytics`; `pdf.js`; `jobs.js`
  job `analytics.digest` (scheduler, Monday ≥ 07:00 workspace tz); `routes.js` `registerAnalyticsRoutes`
  also hosts developer keys, help articles/tickets and waitlists).
- Public API: `src/modules/developer/` (`keys.js` scoped `sk_live_` keys, SHA-256 stored; `openapi.js`;
  `api.routes.js` mounted at `/api/v1` before `/api`). Docs page `/developers`.
- Help centre: `src/modules/help/` (`articles.js` single source for SPA Help, `/guide` pages and
  `docs/GETTING_STARTED.md` via `npm run docs:guide`; `service.js` tickets + `feature_waitlist`;
  `public.js` `/guide`, `/guide/:slug`, `/developers`). Admin `/api/admin/support/*`, `/admin/help/articles`.
- Domains: `src/adapters/domains/` (`domainDriver`, mock + Namecheap, `setDomainDriverFactory`); settings
  group `domains`, secret `domains.namecheap.apiKey`; admin `POST /api/admin/domains/test`.
- Spoken homepage intro (D-113): `marketing/voice-intro.js` (`voiceIntroFor`), pill in `partials/footer.ejs`,
  `public/js/voice-intro.js`; settings `marketing.voiceIntro`.
- VTpass prefill (D-111): `commerce/utility-catalog.js`, SPA `commerce/UtilityImportDialog.jsx`.
- SPA: `pages/app/analytics/Analytics.jsx`, `pages/app/help/Help.jsx` (+ `TicketDetail`),
  `pages/app/domains/Domains.jsx`, `integrations/DeveloperApiCard.jsx`, `components/HelpTip.jsx`,
  page tours (see D-115), admin `pages/admin/Support.jsx`.

## Where things live (Phase 12)

- Deployment: `DEPLOY.md` (hPanel steps, cron, webhook URLs, updates, key rotation, restore). Guides:
  `docs/USER_GUIDE.md`, `docs/ADMIN_GUIDE.md`. Security checklist: `docs/SECURITY.md`.
- Key rotation: `src/lib/keyRotation.js` (`ENCRYPTED_COLUMNS`, add new `*_enc` columns there) + `npm run keys:rotate`.
- Retention and export: `src/modules/privacy/{retention,export}.js` (`/api/w/:ws/privacy`, `/api/w/:ws/export`).
- Backups: `src/modules/system/backup.js` (job `system.backup` daily, `npm run backup`, admin
  `/api/admin/system/backups`).
- Log PII masking: `maskPii()` in `src/lib/logger.js` (`LOG_MASK_PII`).

## Where things live (renewal reminders + unpaid pause, D-209)

- `reminderDays`/`remindIn` (7/3/1 days), `renewalStatus`, `renewNow`, `continueOnFree` in `billing/service.js`; pause in
  `effectiveLimits` (`paused`, Free limits while `past_due`, setting `billing.pauseUnpaid`). Routes `/billing/status`,
  `/billing/renew-now`, `/billing/continue-free`. SPA `components/layout/RenewalPrompt.jsx` (in AppShell). Tests
  `tests/api/renewal-reminders.test.js`.

## Where things live (inactive accounts + delete completely, D-224)

- `src/modules/auth/inactive.js` (`isSetUp`, `inactiveSettings` = `security.inactive`, `deletionNotice` → `mePayload.deletion`,
  `runInactive` job `auth.inactive.tick`, email `setup_reminder`, `erasePreview`/`eraseUser` hard delete). Columns
  `users.setup_reminder_step|setup_reminded_at`. Admin `GET /api/admin/users/:id/erase`, `DELETE /api/admin/users/:id`.
  SPA `SetupDeadlineBanner` in `layout/Banners.jsx`, "Delete completely" in `pages/admin/Users.jsx`, settings in `SecurityTab`.
  Tests `tests/api/inactive-accounts.test.js`.

## Where things live (platform email inbox check, D-210)

- `checkSenderDomain()` + `PROVIDER_HINTS` in `src/modules/mail/deliverability.js` (SPF/DKIM/DMARC/MX of the From
  domain), route `GET /api/admin/settings/email/deliverability`, card `InboxCheck` in `pages/admin/Settings.jsx`.
  Tests `tests/api/mail-deliverability.test.js`.

## Where things live (Funding Finder for NGOs, D-211)

- `src/modules/growth/funding.js` (`fundingAllowed` = industry `ngo`, `fundingProfile`/`saveProfile`, `judgeCall`,
  `deadlineIn`, `amountIn`, `fundingQueries`, `runFundingSearch` job `growth.funding.find`, `startFundingSearch`,
  `listFunding`, `updateFunding`, `addFunding`, `draftFor`, `remindDeadlines` job `growth.funding.remind`; tests swap
  search with `setFundingSearch`), `growth/funders.js` (`CAUSES`, `causesIn`, `FUNDERS`, `fundsIn`). Table
  `funding_opportunities`. Routes `/growth/funding*` in `growth/routes.js`; overview flag `ngo`. SPA `growth/Funding.jsx`
  (tab `?tab=funding`). Tests `tests/api/funding-finder.test.js`.
- Funding outreach (D-212): `growth/funding-outreach.js` (`outreachSettings`/`saveOutreach` in `settings.funding.outreach`,
  `bestFunderEmail` + job `growth.funding.contact`, `writeLetter`, `outreachAction` start|stop|approve|skip, `runOutreach`
  job `growth.funding.outreach`; tests `setContactFinder`), routes `/growth/funding/outreach` + `/growth/funding/:id/outreach`,
  SPA `growth/FundingOutreach.jsx`. Tests `tests/api/funding-outreach.test.js`.

## Where things live (marketers, D-213)

- `src/modules/marketers/service.js` (`becomeMarketer`, `findByCode`/`cleanCode`, `recordSignup` called by register,
  `billing.invoice_paid` listener → flat `amountFor(plan)` once per workspace, `dashboard`, `requestPayout`,
  admin `adminList`/`adminDetail`/`adminPayouts`/`setPayoutStatus`/`setMarketerStatus`), `routes.js` (`/api/marketer`,
  `registerAdminMarketerRoutes` → `/api/admin/marketers*`). Tables `marketers`, `marketer_referrals`, `marketer_payouts`
  (bank details in `details_enc`). Settings group `marketers` (`perPlan`, `defaultAmount`, `minWithdrawal`, minor units).
- Register: `asMarketer` (no workspace) and `marketerId`; `mePayload.marketer`. SPA `pages/app/Marketer.jsx` (`/app/marketer`,
  outside AppShell), `pages/admin/Marketers.jsx`, `?as=marketer` / `?m=ID` in `Register.jsx`. Tests `tests/api/marketers.test.js`.
- Separate from the percentage referral programme (D-074, `src/modules/referrals/`).

## Where things live (SMS sending agent, D-214)

- `src/modules/messaging/sms-agent.js` (`allowance` limit `sms_blast_numbers` yearly Growth/Pro, `parseNumbers`/`addNumbers`
  chunked lists, `addContacts`, `textFor`, `improveMessage`/`plainText`/`messageWarnings`, `preflight`, `testSend`,
  `startBlast`, `blastAction`, `paceFor`/`estimateFinish`/`minutesBetween`, jobs `sms.blasts.tick` (scheduler, every minute)
  and `sms.blast.batch` (`runBatch`, `adapt`, milestones, `finish`), `recordReceipt` called from `inbound.js` status
  events). Tables `sms_blasts`, `sms_blast_recipients`. Settings group `smsBlasts`. Routes `/sms/blasts*` in
  `messaging/routes.js`. `countSmsPages` in `platform-sms.js`; Bulk SMS pasted numbers go through job `messaging.bulk.launch`.
- SPA `campaigns/SmsAgent.jsx` (`campaigns/sms-agent(/:blastId)`), page counting `client/src/lib/sms.js`. Tests `tests/api/sms-agent.test.js`.

## Where things live (email campaigns, D-215)

- `src/modules/campaigns/email.js`:
  - `ownSendingDomain` / `campaignSender` (own warmed-up domain, else the platform address);
  - `emailAllowance` / `takeEmail` / `returnEmail` (limit `campaign_emails`);
  - `pauseCampaign` (`campaigns.pause_reason`), `checkHealth` (settings `campaigns.email`);
  - `recordCampaignEvent` (bounce → suppress, complaint → suppress + revoke), `markOpened`, `isSuppressed`;
  - `parsePlatformEvents`.
- Delivery events: platform events webhook `/webhooks/email/events/platform/:token` (`platformEventsToken` in
  `email/webhooks.js`); `recordDeliveryEvent` falls back to campaigns. Open pixel `/r/:token/o.gif` in `campaigns/public.js`.
- Bulk email: `campaigns/bulk-email.js` (`bulkEmail`, job `campaigns.bulkEmail.launch`), routes `/email/bulk(/info)`;
  SPA `campaigns/BulkEmail.jsx`.
- Import consent: `runImport(..., { consent })` in `crm/csv.js`.
- Admin card `BounceEvents` in `pages/admin/Settings.jsx` (`GET /api/admin/settings/email/events-url`).
- Tests `tests/api/bulk-email.test.js`.

## Where things live (WhatsApp ads, D-216)

- Adapter `src/adapters/ads/index.js` (`adsDriver({ demo, currency })`, `metaAdsDriver`, `demoAdsDriver` (ids carry their
  creation time: review + results need no state), `setAdsDriverFactory`, `ADS_SCOPES`, `explainAdsError`, `metaOffset`).
- `src/modules/ads/service.js`: `adsStatus`, `connectAds` (picks the ad account + Page), `chooseAds`, `oneClick` → job
  `ads.setup` (`runSetup`: `pickPromotion`, `writeAds`, `adPicture`, `chooseAudience`, launch), job `ads.sync`
  (`syncCampaign`, `optimise`, notifications), `recordAdChat`/`adNote` (called from `messaging/inbound.js` when an event
  has `referral`), `campaignResults`, `campaignAction`. Routes `/ads*` in `ads/routes.js` (`registerAdsRoutes`).
- Tables `ad_campaigns`, `ad_creatives`, `ad_leads`; limit `ad_campaigns`; settings group `ads`, `messaging.meta.adsConfigId`.
- SPA `campaigns/WhatsappAds.jsx` (`campaigns/whatsapp-ads`; `LockedCard` when the plan limit is 0: Growth and up only, D-225).
  Tests `tests/api/whatsapp-ads.test.js`.

## Where things live (widget voice notes, D-218)

- Widget: `voice()`, `recBar()`, `drawWave()`, `pauseVoice()`, `stopVoice(send)`, `recorded()`, player `voiceNote()`/`play()`/
  `showPlay()` in `widget/src/index.ts`. Server: `POST /api/widget/:key/voice-note` + `transcribeVoice()` in
  `widget/routes.js`; `/messages` takes `voiceSeconds` → `visitorMessage({ voice })` saves type `audio`. Tests in
  `tests/api/widget.test.js`; screenshots `docs/screenshots/voice-notes/`.
- Voice replies (D-219): widget setting `voiceReplies` (off | voice | always), `speakReply`/`speakableText` in
  `widget/service.js`, driver `speak()` (openai, mock WAV), `resolveSpeech()` in `ai/resolve.js`, settings
  `ai.providers.openai.speechModel|speechVoice`, `ai.ttsUsdPerMinute`.
- WhatsApp voice replies (D-220): same setting; `speakReply(..., 'whatsapp')` makes Ogg Opus (`speak({ format })`),
  payload `voiceReply` → `messaging.send` sends the audio first, then the words. Demo simulator `{ voice: true }`
  (mock `fetchMedia('demo:voice')`). Test in `tests/api/messaging.test.js`.

## Where things live (AI phone calling, D-217)

- Adapters: `src/adapters/voice/elevenlabs.js` (`elevenLabsClient`, `elevenLabsFor`, demo client `demoElevenLabs()` +
  `addDemoConversation`, `verifyElevenLabsSignature`/`signElevenLabs`, `normaliseConversation`; tests
  `setElevenLabsFactory`) and `sip-providers.js` (`SIP_PROVIDERS` facts, `checkSipHost`; tests `setSipChecker`).
- `src/modules/receptionist/ai-phone.js`: `phoneStatus`, `planActivation` → `approveActivation` → job `voice.activate`
  (`runActivation`, `STEPS`), `syncAgent`/`queueAgentSync` (job `voice.el.agent`), `handleTool`, `postCallEvent`,
  `syncConversations` (job `voice.el.sync`), `aiCall`, `pauseLines`/`resumeLines`, `monthlyFees`
  (job `voice.lines.monthly`), `releaseAiLine`, `checkProviders` (job `voice.providers.check`).
- Wallet: `receptionist/voice-wallet.js` (`priceOf`, `moveWallet`, `topUp`, invoice effect `voice_wallet`).
- Routes: `ai-phone.routes.js` (`/receptionist/ai-phone*`, `/receptionist/wallet*`), `ai-phone.admin.js`
  (`/api/admin/voice/ai-phone*`), public `elevenlabs.routes.js` at `/voice/el` (tools + post-call webhook).
- Tables `voice_providers`, `voice_pool_numbers`, `voice_agents`, `voice_activations`, `voice_wallet_ledger`,
  `voice_provider_logs`; `phone_numbers.ai_engine = 'elevenlabs'` lines. Settings `voice.elevenlabs`, `voice.aiPhone`.
- SPA `receptionist/AiPhone.jsx` (card + dialog on Numbers), admin `pages/admin/AiPhoneAdmin.jsx` (on Voice).
  Tests `tests/api/ai-phone.test.js`.

## Where things live (billing alerts, D-079)

- `src/modules/billing/outreach.js`: `billingAlert(ws, reason, vars, { issueKey, invoiceId })` (message, plus
  a call for `CALL_REASONS`), `sendAlert`, `placeCall`, `quietUntil`, the call script (`opening`, `callTurn`,
  `finishOutreachCall`), phone verification. Triggers live in `billing/service.js` (`failed`, `runRenewals`,
  `downgradeToFree`).
- Platform senders: `platformChannelDriver(type, provider, creds)` in `src/adapters/channels/index.js`.
  Settings group `billingOutreach`, secrets `billingOutreach.{sms.apiKey,whatsapp.accessToken}`.
- Call webhooks: `billing/outreach.voice.js` at `/voice/billing/:id` (mounted before `/voice`).
- API: `/api/w/:ws/billing/alerts*` (owner's phone + switches), admin `/api/admin/billing/outreach(/test)`.
  SPA: `settings/BillingAlertsCard.jsx`, `pages/admin/BillingOutreach.jsx`.

## Where things live (Gupshup partner, D-085)

- Adapter `src/adapters/channels/gupshup-partner.js` (`gupshupPartner(cfg, secrets)` client: tokens, create
  app, signup link, details, callbacks; `gupshupPartnerDriver`). Provider key `gupshup_partner`.
- Service `src/modules/messaging/gupshup-partner.js` (`partnerOption`, `startPartnerSignup`,
  `checkPartnerSignup`, `finishTestSignup`, caps `assertPartnerQuota`/`countPartnerSend`, job
  `messaging.partner.sync`). Routes `/channels/whatsapp/partner/start`, `/channels/:id/partner/{link,check,test-finish}`.
- Settings `messaging.gupshupPartner`, secrets `messaging.gupshupPartner.*`; admin tab in `pages/admin/Messaging.jsx`.
  SPA `pages/app/channels/{PartnerConnect,TestSignup}.jsx`. Tests: `tests/api/gupshup-partner.test.js`,
  `e2e/gupshup-partner.spec.js`.

## Where things live (owner alerts, D-131)

- `src/modules/billing/owner-alerts.js`: `checkUsage`/`noteUsage` (job `owner.alerts.usage`),
  `connectionBroken` + `aiKeyRejected`/`aiKeyOutOfCredit`/`channelBroken`/`checkVoicebipAccounts` (job
  `owner.alerts.voicebip`), handoff listener → job `owner.alerts.waiting`, `placeOwnerCall`, `stillBroken`
  (re-check before every call, job `owner.alerts.call`). Wording, call script (`ownerCallTurn`) and the
  owner's switches (`OWNER_CALL_PREF`) live in `billing/outreach.js`. Settings `billingOutreach.ownerAlerts`.
- New problems worth a call: add a reason (migration for the `billing_outreach.reason` enum), `TEXT`,
  `TEMPLATE_PARAMS`, `ownerNews`, a `stillBroken` check. Tests `tests/api/owner-alerts.test.js`.

## Where things live (payment alerts, D-087)

- `src/modules/payments/alerts.js`: settings (`workspaces.settings.paymentAlerts`), `paymentAlert(payment,
kind)` (email `payment_alert`, Socket.IO `payment.alert`, job `payments.alert.call`), `testPaymentAlert`,
  listeners on `payment.started|succeeded|failed` (emitted in `payments/service.js`). Tests swap the
  realtime emit with `setAlertEmitter`.
- Calls (D-088): `callChain`, `startPaymentCalls`, `paymentCallStep`, `onPaymentCallEnded`, `markAttending`
  in `payments/alerts.js` (jobs `payments.alert.call`, `.call.next`, `.call.watchdog`); per-call dialing and
  the press-1 script are `placePaymentCall()` + `paymentCallTurn` in `billing/outreach.js` (reason
  `payment_received`). Who wants calls: `workspace_members.payment_calls`. Attend: `POST /payments/:id/attend`.
- Pop-up (D-175): setting `popup`, `missedPayments` (48 h, unattended, not dismissed by this person) via
  `GET /payments/missed`, `dismissPayment` (`POST /payments/:id/dismiss`); `PaymentAlarm` loads them on start.
- API `/api/w/:ws/payments/alerts` (+ `/test`) in `commerce/routes.js`. SPA: `settings/PaymentAlertsCard.jsx`,
  `components/layout/PaymentAlarm.jsx`, sounds in `lib/alarm.js`.

## Where things live (utility products, D-110)

- `src/modules/commerce/utility.js` (SERVICES, `utilitySchema`, `utilityOf`, `validateInputs`, `lineName`,
  `deliveryText`), `utility-chat.js` (`utilityChat`, called first in `chatAction`; buttons `shop:util|uacct|umeter|
uamt|upay|ucancel`), `utility-fulfil.js` (VTpass account on `integrations`, `fulfilOrder`, `deliverItem`,
  `retryItem`, jobs `commerce.utility.fulfil|requery`, listener `order.paid`), `utility-receipt.js` (JPEG
  receipt attached to the delivery message: `receiptImage`, `receiptFileFor`, D-148).
- Adapter `src/adapters/utilities/{index,vtpass,mock}.js` (`utilityDriver`, `setUtilityDriverFactory`,
  `newRequestId`). Settings group `utilities`.
- API: `/commerce/utility` (+ `/provider`, `/plans`), `/orders/:orderId/lines/:lineId/{deliver,retry}`.
- VTpass auth (D-138): API keys only; calls go out over IPv4 only (`ipv4: true`, D-147) (`isAuthError`, `vtpassError`, `FAILED_CODES` in `vtpass.js`), connect
  hints in `connectHelp()` (utility-fulfil.js). Unknown response codes are pending, never failed.
- WhatsApp taps and typed buys (D-168): `messaging/taps.js` `resolveTap` (title + `contextId` when a provider loses
  our button id), `utilityStarters` (`shop:usvc:<service>`, first-reply buttons), `utilitySalesContext` (AI rule),
  soft CANCEL/END/QUIT don't opt out while a step is open (`stepOpen` in `inbound.js`).
- Paid lines the team must send go through `waitForTeam()` (reason in `delivery.waiting`, customer told); airtime
  service IDs from the network name via `serviceIdFor` (D-169).
- VTpass account refusals (`accountProblem`) retry by themselves via job `commerce.utility.autoretry`; the customer
  is messaged once per line (`delivery.told`, `tellCustomerOnce`) (D-170).
- SPA: `commerce/UtilitySettings.jsx` (editor card + presets), `UtilityProviderCard.jsx`, `UtilityLine` in
  `OrderDetail.jsx`. Shop form in `shop.ejs` + `public/js/shop.js`. Tests: `tests/api/utility-products.test.js`.

## Where things live (Growth Agent, D-100)

- `src/modules/growth/`: `catalog.js` categories + OSM tags, `enrich.js` (`enrichSite`, `readPage`),
  `compose.js` (`writeEmail` AI/template, `render` footer + tracked links), `service.js` (agent settings,
  `discover`, `qualify`, `runAgent`/`tick`, `sendMessage` via Business Email, approvals, `markResponded`,
  stats; jobs `growth.tick|discover|qualify`), `routes.js` (`/api/w/:ws/growth*`), `public.js`
  (`/g/:token/:step`, `/g/:token/unsubscribe`), `admin.routes.js` (`/api/admin/growth`).
- Discovery: `src/adapters/prospects/index.js` (`findBusinesses`, OSM Nominatim + Overpass, Brave, demo;
  tests swap with `setProspectSource`). Settings group `growth`, secret `growth.brave.apiKey`.
- Follow-ups after interest (D-108): `advanceNurture`/`afterFollowUp`/`startNurture` in `service.js`
  (`nurture_step`, `nurture_next_at`; messages `kind` outreach|nurture|reply, links `/g/:token/n<k>` and `/r`),
  themes + `writeNurtureEmail`/`writeReply` in `compose.js`, job `growth.reply`. Purchases: `markConverted`
  (listeners `order.paid`, `billing.invoice_paid`), `recordGrowthSignup` (house workspace, `gref` cookie, called
  at register). The mailbox FAQ bot skips prospect threads the agent answers.
- Plan limits (D-123): `growth_prospects` / `growth_daily_emails` (+ `_yearly` variants folded in by
  `limitsForInterval` in `billing/limits.js` for yearly subscribers); `planAllowance`, `dailyCapFor` in
  `service.js`. Admin edits them in the plan editor (`pages/admin/Misc.jsx`).
- Bounces/auto-replies (D-132): `classifyInbound()` in `src/modules/email/classify.js` (used by `receiveEmail`;
  machines skip inbox/contacts/AI, bounces suppress + emit `email.bounced`); `tryAlternate()` /
  `prospectBounced()` in `growth/service.js` (`signals.emails`, `triedEmails`, `redirect`).
- Phones + Contacts (D-151): `pickPhones()` in `enrich.js` (tel:, wa.me, visible text), `upsertGrowthContact` /
  `saveProspectContact` (`PROSPECT_TAG`, setting `addToContacts`) in `service.js`; `parseContacts` reads
  header-row CSV/TSV and phone-only lines (saved to Contacts, never cold-texted), `MAX_ADD` per request.
- What the emails pitch (D-152): `growth/business.js` (`pitchOf` engagement|offer, `isHouse`, `businessContext`:
  products, services, knowledge-base passages). Only `engagement` agents talk about chat/enquiries.
- Email body: `render()` (plain text) + `renderHtml()` (tracked link as a button, `buttonLabel()`, setting
  `buttonText`), both sent by `sendMessage` (D-167).
- Growth intelligence (D-165): `icp.js` (`buildIcp`, `icpOf`, `THEMES`), `plan.js` (`planSearch` for
  `POST /growth/plan`), `signals.js` (`detectSignals`, `evidenceLevel`, `intentFromResult`), `people.js`
  (`peopleOnPage`, `bestContact`: published names/emails only), `verify.js` (`checkEmail`, `checkPhone`, tests
  `setMxLookup`), `scoring.js` (`leadScore` → score/temperature/breakdown); intent search `searchIntent` /
  `setIntentSource` in `adapters/prospects`. Columns `temperature`, `evidence`, `contact_*`, `email_status`,
  `deal_stage` on `growth_prospects`; `POST /growth/icp` rebuilds the ICP. Tests `tests/api/growth-intelligence.test.js`.
- Individuals vs businesses (D-176): `party.js` (`partyOf`, `looksLikePerson`, `SOLO_CATEGORIES`, `wanted`),
  column `growth_prospects.party`, agent setting `audience`, prospects `?party=` + `parties` counts.
  D-191: `soloName` (solo-trade trading names are people), people-only agents fall back to every solo kind,
  `termForms` in `posts.js`, prospects `postsWaiting` + `searchReady`, posts with a phone → Contacts (`onPhone`),
  Google key falls back to `integrations.googlePlaces.apiKey`.
  D-196: `places.js` (`suggestPlaces`, `checkPlaces`, `builtinPlaces`), route `POST /growth/places/suggest`.
  D-194: `consentProblem()` (setting `publishedCountries`: CA/AU/NZ published address, GB companies only) replaces
  the blanket `blockedCountries` check; `placesKeyRefused` alerts staff.
  D-220: Overpass busy (every mirror, defaults always appended) → Nominatim `<kind> in <place>` search
  (`nominatimKind`, `osmWords`, setting `osm.nominatimFallback`); `geocode` flags `broad` areas; `nearbyPlaces()` in
  `places.js` + agent setting `autoPlaces` (`autoAdded`, cap `growth.maxAutoPlaces`) add the nearest towns when a run
  finds nothing new; `problemText()` groups failures by reason.
  D-192: posts/intent run even when the map fails (`askPlaces` falls back to `s.places`) or no prospects can be
  added (`postsOnly`, `searchBuyerPosts`); `postOffset` is saved at the end of `discover`.
- Buyer posts (D-171): `posts.js` (`postQueries` site-first order `SEARCH_ORDER`, run stats `settings.postStats`, `ruleCheck`, `checkPosts`, `discoverPosts` called from `discover`,
  `listPosts`, `draftReply`), `searchPosts` / `setPostSource` / `searchReady` in `adapters/prospects`, table `growth_posts`.
  Offer emails must pass `groundedIn()` (compose.js). SPA `growth/BuyerPosts.jsx` (tab `?tab=posts`).
- Artist promos (D-172): `music.js` (`isArtist`, tracks CRUD + `uploadTrackFile`, `featuredTrackUrl` used by
  `recordClick`), public `/m/:token` (+ `/audio`, `/cover`, `/download`, `/play`) in `growth/public.js`, view
  `pages/music.ejs`. SPA `growth/Music.jsx` (preview picked + MP3-encoded in the browser, shown only when
  `overview.artist`). Tests `tests/api/growth-posts-music.test.js`.
  Business type `music_artist` always counts as an artist. Walkthrough captures: `e2e/phases/phaseWalkthrough.js`.
- Hardening (D-183): `findBusinesses({ exclude, rotate })` + `knownListing`/`fairMerge` (adapters), `knownSet`,
  `settings.exhausted`/`searchNotice`, `claim()` lease before writing, `unsent()` retries of refused emails,
  `usableAddress`, `sweepUnchecked`, `scannerClick`, `aiEmailProblem` (compose.js), reply meaning in
  `growth/replies.js` (`theirWords`, `classifyReply`; `addReferral` in service), `email_messages.list_unsubscribe`.
  Tests `tests/api/growth-rigor.test.js` (clicks in tests must be > 30 s after `sent_at`).
- Review leads (D-187): `growth/review-leads.js` (`searchLeads` via Places `listings()`, `findEmail` job
  `growth.review_leads.email`, `draftEmail`, `emailLead` → house agent prospect + `sendMessage`), table `review_leads`,
  admin routes `/api/admin/growth/review-leads*`, SPA `pages/admin/ReviewLeads.jsx`. Tests `tests/api/review-leads.test.js`.
- SPA: `pages/app/growth/Growth.jsx`, `pages/admin/Growth.jsx`. Tests: `tests/api/growth.test.js`.

## Where things live (bank transfers, D-114)

- `src/modules/payments/transfer.js`: settings (`workspaces.settings.bankTransfer`, `transferAvailable`),
  `startTransfer` (automatic via `driver.transferAccount`, else manual accounts), `startInvoiceTransfer`,
  `claimTransfer` (private receipt, hash), `checkReceipt` (job `payments.transfer.check`; `setReceiptReader`
  in tests), `confirmTransfer` / `rejectTransfer`, `expireTransfers` (job `payments.transfers.expire`), views.
  Table `bank_transfers` (kind payment|invoice); payments rows use `method = 'transfer'`.
- `startPayment` routes to transfers when `method === 'transfer'`. Public page `/t/:token` (`payments/public.js`,
  `transfer.ejs`, `public/js/transfer.js`); checkout `payWith`, `/o/:token/pay?method=transfer`.
- Platform invoices: settings `billing.bankTransfer`, `recordManualPayment` + `MANUAL_METHODS` in
  `billing/service.js`, admin `/api/admin/billing/transfers*` and `/billing/invoices/:id/record-payment`.
- SPA: `commerce/Transfers.jsx`, `components/TransferReview.jsx`, `settings/BankTransferCard.jsx`,
  `admin/BillingTransfers.jsx`. Tests: `tests/api/bank-transfers.test.js`.

## Where things live (page tours, D-115)

- Tour texts per route pattern in `client/src/lib/tours.js` (`TOURS`, `tourKeyFor`; add one for every new page),
  card + spotlight + header `TourButton` in `components/layout/PageTour.jsx`, voice in `lib/speech.js`.
  Targets: `data-tour="title|actions|tabs"` (set by `PageHeader` and `SectionTabs`), `nav:<path>`, `{ text }`.
- Tours don't auto-open under `navigator.webdriver`; `e2e/phases/phaseTours.js` shows how to present as a visitor.

## Where things live (domains & hosting, D-116)

- `src/modules/domains/service.js`: settings/`setupStatus`/`offer`, `search`, `saveContact`, `checkout` (invoice kind
  `domain`, effects `domain` + `domain_renew`), `provision`/`renew` (jobs `domains.provision|renew`), `failed()`
  (`waiting_funds` on low balance), `tick` (job `domains.tick` every 15 min: retries, renewal invoices, expiry),
  DNS (`addRecord`, `setNameservers`, `connectEmail`), admin `adminList`/`adminRetry`/`retryWaiting`.
- Routes `domains/routes.js` (`registerDomainRoutes`, `registerAdminDomainRoutes`). Table `domain_services`.
- Adapters `src/adapters/domains/{index,resellerclub,namecheap}.js` (`domainDriver`, demo driver with
  `setDemoRegistrarFunds`, `setDomainDriverFactory`; HTTP via `setProviderFetch`). Settings group `domains`,
  secret `domains.resellerclub.apiKey`.
- SPA `pages/app/domains/Domains.jsx`, admin `pages/admin/Domains.jsx` (setup guide, prices, orders, waitlist).
  Marketing feature `domains-hosting` only shows while `domains.selling`. Tests: `tests/api/domains.test.js`.

## Where things live (Facebook & Instagram, D-124)

- Adapter `src/adapters/social/index.js` (`socialDriver({ demo })`, `metaSocialDriver`, `demoSocialDriver`,
  `setSocialDriverFactory`, `META_SCOPES`, `PAGE_FIELDS`; HTTP via `setProviderFetch`). Settings
  `messaging.meta` (+ `pagesConfigId`), secret `messaging.meta.appSecret`.
- `src/modules/social/service.js`: connect (`startConnect` → pending login in `integrations` `meta_pages`,
  `connectPage` → `social_accounts` + Messenger/Instagram channels via `connectChannel`), posts
  (`createPost`, job `social.publish`, scheduler `social.tick`, `postImage` for `/sm/:token.jpg` in
  `public.js`), comments (`parseCommentWebhook` + `recordComments` called from `/webhooks/meta`, job
  `social.comment` → `answerComment` with `respond()`). Routes `routes.js` (`registerSocialRoutes`).
- SPA: `pages/app/content/Social.jsx` (`content/social`), `pages/app/channels/SocialConnectDialog.jsx`,
  "Post" on `ImageCard`. Tests `tests/api/social.test.js`; screenshots `e2e/phases/phaseSocial.js`.

## Where things live (HubSpot, D-125)

- Adapter `src/adapters/crm/hubspot.js` (`hubspotDriver({ demo })`, `hubspotClient`, `demoHubspotDriver`,
  `setCrmDriverFactory`; HTTP via `setProviderFetch`). Settings `integrations.hubspot`, secret
  `integrations.hubspot.clientSecret` (admin Settings → Integrations).
- `src/modules/integrations/hubspot.js`: OAuth (`connectUrl`, `signState`/`readState`, `finishConnect`;
  callback `/oauth/hubspot` in `bookings/routes.js` `calendarOAuthRouter`), `syncIntegration` (pull/push),
  jobs `integrations.hubspot.sync|tick`. Routes `/integrations/hubspot*` in `integrations/routes.js`.
- SPA `pages/app/integrations/HubspotCard.jsx`. Tests `tests/api/hubspot.test.js`.

## Where things live (platform SMS, D-127)

- `src/modules/messaging/platform-sms.js` (`platformSmsOption`, `connectPlatformSms`, `requestSender`,
  `platformSmsDriver`, `assertSmsQuota`/`countSmsSend`, `smsUsage`, `syncSenders` job
  `messaging.platformSms.senders`, `testPlatformSms`); Termii sender IDs via `termiiSenders` in
  `src/adapters/channels/sms-africa.js`. Provider key `platform_sms`; plan limit `sms_messages`.
- Routes `/channels/sms/platform`, `/channels/:id/sender`; admin `/api/admin/messaging/platform-sms/test`.
  Settings `messaging.platformSms`, secret `messaging.platformSms.apiKey`.
- SPA `channels/PlatformSmsConnect.jsx`, `SenderCard` in `ChannelDetail.jsx`, admin tab in
  `pages/admin/Messaging.jsx`. Tests `tests/api/platform-sms.test.js`.

## Where things live (Voicebip, D-128)

- Adapter `src/adapters/voice/voicebip.js` (`voicebipVoiceDriver`, dialect `byom`; `verifyVoicebipSignature`,
  `signVoicebip`; HTTP via `setProviderFetch`). Settings `voice.voicebip`, secrets
  `voice.voicebip.{apiKey,signingSecret}` (admin Test creates the secret).
- Webhook `/voice/byom/:number` in `receptionist/voice.routes.js` (JSON: `call.screening`, turns → `ivrTurn`,
  `event_type` lifecycle events). Outbound calls add `?call=<public_id>`.
- Business's own account: `src/modules/receptionist/voicebip.js` (`ownDriver`, `numberDriver`, `ownStatus`,
  `connectOwn`, `disconnectOwn`; tests `setOwnVoicebipFactory`), `numbers.connectOwnLine`, routes
  `/receptionist/voicebip` + `/receptionist/numbers/connect-own`. `phone_numbers.own_account` lines skip the
  line limit and are excluded from `voiceMinutesUsed`. Always get an existing number's driver with `numberDriver()`.
- SPA `OwnVoicebip` in `pages/app/receptionist/Numbers.jsx`; admin card in `pages/admin/Voice.jsx`.
  Tests `tests/api/voicebip.test.js`.
- Cost guards (D-129): `receptionist/guards.js` (`screenCaller` blocked/flood before answering,
  `callTimeUp` used by `ivrTurn`), settings `voice.costGuards`, `receptionist.blockedNumbers`; phone replies
  are short via `buildSystemPrompt({ channel: 'voice' })` + `replyMaxTokens` in `respond()`.
- Phone voice + turn budget (D-154): `receptionist/phone-voices.js` (`phoneVoices`, `applyPhoneVoice`, setting
  `phoneVoice` → agent `tts_voice`), driver `listVoices`/`setVoice`; `timedTurn` in `voice.routes.js` keeps BYOM
  replies under Voicebip's 5 s limit (`setTurnBudget` in tests).
- Understanding callers (D-164): `receptionist/understanding.js` (`looksIncomplete`, `isFiller`, `isGoodbye`, `nameFrom`,
  `wantsBooking`, `searchTextFor`, `REASK`) used by `ivrTurn`; held answers + new questions in `timedTurn`; Nigerian/Pidgin
  phone rules in `buildSystemPrompt({ channel: 'voice' })`. Transcript writes are queued per call (`appendTranscript`).
- Own Twilio lines (D-195): `receptionist/own-twilio.js` (`twilioStatus`, `connectTwilio`, `listTwilioNumbers`,
  `connectTwilioLine` existing `sid` or new; tests `setOwnTwilioFactory`), `lineOptions()` in `numbers.js` (route
  `/receptionist/numbers/options`), routes `/receptionist/twilio*`, `/receptionist/numbers/connect-twilio`; SPA `OwnTwilio`
  in `Numbers.jsx`. Existing numbers always via `numberDriver()` (own accounts sign webhooks with their own token).
- Call-backs (D-155): `receptionist/callback.js` (`callBack`, `callbackOpening`), route
  `POST /receptionist/calls/:callId/call-back` (`connect` | `ai`), card in `CallDetail.jsx`.

## Where things live (SMS credits + Bulk SMS, D-156)

- `src/modules/messaging/sms-credits.js` (`creditSettings`, `creditPacks`, `addCredits`, `useCredits`,
  `buyCredits` → invoice effect `sms_credits`), balance `workspaces.sms_credits`, ledger `sms_credit_ledger`.
  Used by `assertSmsQuota`/`countSmsSend` in `platform-sms.js` after the monthly allowance.
- `src/modules/messaging/bulk-sms.js` (`bulkSms`: numbers/tag/all → SMS campaign; `dryRun` estimate). Routes
  `/sms-credits`, `/sms-credits/buy`, `/sms/bulk`, `/sms/bulk/growth-numbers` (`growthNumbers`, D-157) in
  `messaging/routes.js`. SPA `campaigns/BulkSms.jsx`, admin
  `SmsCreditPacks` in `pages/admin/Messaging.jsx`. Tests `tests/api/sms-credits.test.js`. Live test:
  `/voice/byom-check`, admin `POST /api/admin/voice/voicebip/check`, `recentWebhooks()`.

## Where things live (AI-first tickets, D-117)

- `src/modules/help/ai.js`: `supportBot`, `aiFirst`, `answerTicket` (job `help.ai_reply`), `escalate` (assigns
  least-busy staff, `alertTeam`), `ESCALATION_REASONS`, `assistantStatus`; tests swap with `setTicketResponder`.
- `help/service.js` routes new tickets/replies through it; customer `escalateByCustomer` / `solveByCustomer`
  (`POST /help/tickets/:id/escalate|solve`). Settings `help.aiFirst`, `help.aiMaxReplies`.
  Columns `support_tickets.{handler,ai_pending,ai_replies,escalated_at,escalation_reason,assigned_to}`.
- Which bot answers: `supportBot()` = Site chat bot, else the built-in one from `help/assistant.js`
  (`builtinAssistant`: hidden workspace `system-help-centre`, one text source per guide, re-trained on change;
  `guidesReady`), D-118.
- SPA: `TicketDetail` in `pages/app/help/Help.jsx`; admin `pages/admin/Support.jsx`. Tests `tests/api/ticket-ai.test.js`.

## Where things live (restaurants, D-221)

- `src/modules/commerce/kitchen.js` (`kitchenOf`, `kitchenStatus`, `closedText`, `assertKitchenOpen` in `placeOrder`,
  `readyText` in `CUSTOMER_TEXT`, `cleanTable`, `tableLinks`, `kitchenOrders`, context provider `kitchenContext`); settings
  `commerce.kitchen` (`DEFAULT_KITCHEN` in `settings.js`). Routes `GET /commerce/kitchen(/orders)` in `commerce/routes.js`.
- Dine-in: `orders.fulfilment = 'table'` + `orders.table_label`; `/s/:slug?table=N` → `public/js/shop.js` → checkout `?table=`.
- AI: `INDUSTRY_RULES.restaurant|bakery` in `ai/guardrails.js`; reservation template in `bookings/suggest.js`.
- SPA `commerce/Kitchen.jsx` (`orders/kitchen`, tab for `isFoodBusiness`), `commerce/KitchenCard.jsx` (+ `TableCodes`).
  Tests `tests/api/restaurant.test.js`.
- Kitchen printers (D-222): `commerce/printers.js` (`ticketText`, `ascii`, `addPrinter`/`updatePrinter`/`removePrinter`,
  `testPrint`, `printOrder` + listeners on `order.created|paid`, `nextJob`/`markSent`/`markDone`, `epsonDocument`,
  `parseEpsonResponse`), public `print.routes.js` at `/print/star|epson/:token`, tables `kitchen_printers`, `print_jobs`.
  Routes `/commerce/printers*`, `POST /orders/:orderId/print`. SPA `commerce/PrintersCard.jsx`, `lib/printTicket.js`
  (browser printing, Kitchen screen switch). Tests `tests/api/kitchen-printers.test.js`.
- Menu photo import (D-223): `commerce/menu-photo.js` (`startMenuRead`, job `commerce.menu.read` → `runMenuRead`, vision reader
  swapped in tests with `setMenuReader`, `normaliseMenu`, `productInput` sizes → variants, `getMenuRead`), table `menu_reads`,
  routes `/products/import/menu-photo(/:readId)` + `/products/import/menu`. SPA `commerce/MenuPhotoImport.jsx` (tab in
  `ImportProductsDialog`). Tests `tests/api/menu-photo.test.js`.

## Gotchas learned the hard way

- Prettier reformats files: scripted edits must assert the old text exists, or they can silently no-op.
- Never return a value from a `useEffect` arrow (`useEffect(() => { … })`): Chromium's
  `scrollIntoView()` returns a Promise, which React then calls as a cleanup and crashes.
- Grid/flex children holding long text need `min-w-0` (and `minmax(0,1fr)` columns) or phones scroll sideways.
- The widget re-renders its panel on state changes: keep typed text in `draft` and restore focus/caret.
- Our marketing CSP is nonce-based: the widget copies its script tag's `nonce` onto the `<style>` it injects,
  and never uses inline `style=""` attributes (CSSOM `style.setProperty` is fine).
- Pages that render the widget in preview mode auto-open it: wait for the dialog, not the "Open chat" button.
- Sign-up lands on `/app/w/:id/onboarding` (set via `setAfterAuth()` before the session is cached, because
  the guest-only guard redirects immediately).
- zod 4 `z.record(z.enum([...]), …)` is exhaustive (every key required): use `z.partialRecord` for optional keys.
- `initials()`/string helpers must accept null: contacts can have only a phone number.
- Job retries reset to status `pending` with a future `run_at`; tests that need retries now must move `run_at`.
- In Playwright, prefer `getByRole(..., { exact: true })` or anchored regexes; dialogs have accessible names too.
- `scoped(db, ws).table()` doesn't support aliases (`'messages as m'` builds broken SQL). Use full table names.
- In zod 4 an object `.default({})` skips the inner defaults: use `.prefault({})` when nested fields have defaults.
- `<fieldset>` has `min-width: min-content`: give grid fieldsets `min-w-0` or phones scroll sideways.
- Flex rows with `truncate` text need `min-w-0` on the text and `shrink-0` on the trailing controls.
- Scripts that seed or E2E-mutate data before screenshots leave traces: `seed:fresh` before the final capture.
- Customer-facing EJS pages run under the nonce CSP: no `style=""` attributes (also not in HTML built by
  page scripts); use classes in `partials/store-head.ejs`.
- Booking tests pick slots a few days out: cancellation windows (12–24 h) hide the Cancel button for
  tomorrow's slots.
- Tests share one DB and run files in order: reset platform secrets/settings you change (e.g. an OpenAI key)
  in `afterAll`, or later files leave Demo Mode.
- Simulator ("Test call") calls have `engine = 'simulator'`: they're excluded from the call log and analytics.
- Campaign recipients are queued first and checked for consent when the batch sends: "queued" is not
  "eligible". Tests that run at night (Lagos time) must turn quiet hours off or messages are deferred.
- Every new limit check goes through `assertWithinLimit()` (effective limits), never `plans.limits` directly.
- Subscriptions are created lazily (`subscriptionFor`): call `GET /billing` in tests before updating the row.
- Billing tests: the demo gateway's card ending 0002 pays today but declines renewals (dunning tests).
- No top-level `await` anywhere under `server.js` (hPanel `require()`s `server.cjs`, D-080). Put boot work in
  `start()` / `prepareDatabase()`.
- Tests that need "N days out" should skip days some staff don't work (e.g. Sundays).
- The hosting proxy cuts requests that run longer than about a minute and answers with HTML: run slow
  provider work (image generation, long AI calls) as a job and poll (D-122).
- Private file links are `/files/s/<e>-<sig>/<key>` (D-119): never put signatures in query strings on image
  URLs (CDNs drop them). Build links with `signedUrl()` only.

## Where things live (photos in the chat, D-141)

- `storeAvatar()` + `rawPhoto` in `src/lib/avatar.js` for every profile/assistant photo. Routes: `/api/auth/avatar`,
  `/api/w/:ws/members/:userId/avatar`, `/api/w/:ws/bots/:botId/widget/avatar`. Widget messages carry
  `agentAvatar` (`listMessages`); SPA `AssistantPhoto` in `WidgetEditor.jsx`, `MemberPhoto` in `settings/Team.jsx`.

## Where things live (chat ratings + popups, D-140)

- Ratings: `src/modules/widget/csat.js` (`rate`, `askRating` for the widget, `parseRating`, `ratingReply` called
  by `messaging/inbound.js`, `askOnChannel` job `csat.ask` after `conversation.closed`, low-rating notifications
  `low_rating`). Inbox rules `csatChannels` / `csatSms`. Score: `csat()` in `analytics/service.js` →
  `overview.satisfaction`, SPA `analytics/SatisfactionCard.jsx`.
- Popups: widget config `popups` (`popupSchema` in `widget/config.js`), `widget/popups.js` (`publicPopups`,
  `countPopup`, `popupStats`), public `POST /api/widget/:key/popup`, session `popup` param. Widget: `armPopups`,
  `showPopup`, `rateCard` in `widget/src/index.ts`; preview posts `widget:popup`. SPA `Popups` tab in
  `channels/WidgetEditor.jsx`. Tests `tests/api/csat-popups.test.js`.

## Where things live (product cards, Google Business, visibility, earnings: D-133..D-136)

- Product cards: `productCardsFor`, `cardMessage`, `liveProductContext` in `commerce/chat.js`,
  `catalog.productsNamedIn`; delivery `cardCapable`/`sendCards` in `messaging/outbound.js`; WhatsApp image
  header in `meta.js` `waPayload`, `messengerCard`. Live prompt facts: `registerContextProvider()` in
  `ai/chat.service.js`.
- Google Business Profile: adapter `src/adapters/gbp/` (`gbpDriver`, `setGbpDriverFactory`, demo driver),
  `src/modules/reviews/google.js` (connect, `syncGoogle`, `replyOnGoogle`, `postToGoogle`, `setGoogleHours`,
  jobs `reviews.google.*`), routes `/reviews/google*` in `reviews/routes.js`, callback `/oauth/google/business`.
  Settings `integrations.googleBusiness`, secret `integrations.google.clientSecret`. SPA
  `reviews/GoogleBusinessCard.jsx`. Tests `tests/api/google-business.test.js`.
- Google buttons before verification (D-184): `googleOpenTo('calendar'|'business', user)` in `src/lib/googleAccess.js`
  (settings `integrations.google.calendarEnabled`, `googleBusiness.enabled`, `google.testers`).
- Google review replies allowance (D-185): plan limit `google_review_replies` (monthly counter, Free 2, no key =
  unlimited), `replyAllowance(ws)` in `reviews/google.js`; auto replies past it stay drafted; editing a posted reply is free.
- Older unanswered Google reviews (D-186): `unanswered(ws)` in the overview, `answerExisting` → job `reviews.google.answer`
  (`runAnswerExisting`), route `POST /reviews/google/answer-existing { minRating }`, SPA `AnswerOlder` in `GoogleBusinessCard.jsx`.
- AI visibility: `src/modules/toolkit/visibility.js` (`startCheck`, job `toolkit.visibility.check`,
  `lightCheck` for the Growth Agent, `fixesFor`), routes `/toolkit/visibility*`, settings
  `toolkit.visibility`, `growth.visibilityBait`. SPA `toolkit/Visibility.jsx`. Tests `tests/api/visibility.test.js`.
- Card delivery (D-137): photos via `/pc/…jpg` (`commerce/card-image.js`, `cardImagePath`, pre-rendered
  by `warmCardImages` / job `commerce.card_image`), fallbacks
  `cardAttempts` + stored card rows + job `messaging.card.retry` in `messaging/outbound.js`, general
  questions `RE.browse` + `catalog.topProducts` + catalogue overview in `commerce/chat.js`.
- Earnings report: `src/modules/analytics/earnings.js` (`computeEarnings`, `runMonthly` job
  `analytics.earnings`, `earningsOverview`), email `monthly_earnings`, outreach reason `monthly_report`,
  settings `analytics.earnings`. SPA `analytics/EarningsCard.jsx`. Tests `tests/api/earnings-report.test.js`.

## Where things live (comment to DM, forms, catalogue, AI actions, Places: D-142..D-145)

- Comment to DM: `src/modules/social/triggers.js` (rules, `findTrigger`, `runTrigger`), routes
  `/social/triggers*`, SPA `content/CommentTriggers.jsx`. Tests `tests/api/comment-triggers.test.js`.
- Chat forms: `src/modules/forms/{service,routes,public}.js` (Flow JSON + `ensureFlow`, `sendForm`, `offerForm`
  called from `visitorMessage`, `submitForm`, `handleFlowReply` from `messaging/inbound.js`), hosted `/wf/:token`
  (`views/pages/chat-form.ejs`). SPA `channels/Forms.jsx`, inbox `FormPicker.jsx`. Driver `createFlow` (meta, mock).
- WhatsApp catalogue: `src/modules/commerce/wa-catalog.js` (feed `/s/:slug/catalog.csv`, `catalogOf`,
  `orderFromWhatsApp`), `sendCatalog` in `messaging/outbound.js`, routes `/channels/:id/catalog`, SPA
  `channels/CatalogCard.jsx`. `waPayload` handles `flow` and `products`. Tests `tests/api/chat-forms.test.js`.
- AI actions: `src/modules/ai/actions.js` + `actions.routes.js` (`sent()` helper for PATCH: zod `.partial()`
  still applies defaults), tool loop in `respond()`, driver `tools`/`toolCalls`/`toolFollowUp`. Tests swap HTTP
  with `setActionFetcher`. SPA `bots/Actions.jsx`. Tests `tests/api/ai-actions.test.js`.
- Places reviews: `src/adapters/places/` (`setPlacesDriverFactory`), `src/modules/reviews/places.js`, routes
  `/reviews/places*`, SPA `reviews/GooglePlacesCard.jsx`. Tests `tests/api/google-places.test.js`.

## Where things live (WooCommerce sync, D-163)

- Adapter `src/adapters/stores/woocommerce.js` (`wooClient`, `resolveStore`, `authorizeUrl`, `demoStore`;
  tests swap HTTP with `setStoreFetch`). Service `src/modules/commerce/store-sync.js` (`connectKeys`,
  `connectLink`, `finishCallback`, `syncNow`, `runSync` job `commerce.store.sync`, `tickStores` job
  `commerce.stores.tick`, `productInput`, `upsertProduct`/`upsertOrder`/`upsertStoreContact`: no events).
  Callback `/webhooks/woocommerce/callback` (`store.webhooks.js`). Routes `/commerce/store*` in
  `commerce/routes.js`. Columns `external_source`/`external_id` on products, variants, orders (+ `external_ref`).
- SPA `commerce/StoreSyncCard.jsx` (Import dialog tab + compact card on Products). Tests `tests/api/woocommerce.test.js`.

## Where things live (WhatsApp calls, quotes/invoices, site builder, LINE/Viber: D-178..D-181)

- WhatsApp calls: `src/modules/receptionist/whatsapp-calls.js` (`whatsappCallStatus`, `startWhatsappCalls`,
  `stopWhatsappCalls`, job `voice.whatsapp.resume`), Telnyx `driver.whatsapp.*` in `adapters/voice/telnyx.js`
  (demo in `voice/index.js`). `phone_numbers.line_kind` (`phone` | `whatsapp`): count phone lines with
  `line_kind: 'phone'`. Routes `/channels/:channelId/whatsapp-calls`; SPA `channels/WhatsappCallsCard.jsx`.
  Settings `voice.whatsappCalling`. Tests `tests/api/whatsapp-calls.test.js`.
- Quotes & invoices: `src/modules/invoicing/` (`service.js` totals/create/send/sign/accept/convert/pay/PDF/
  `tick` job `invoicing.tick`, `routes.js` `/documents*` + `/invoicing/settings`, `public.js` `/d/:token`).
  Table `sales_documents`; payments purpose `document` (`payments.document_id`). View `pages/document.ejs` +
  `public/js/document.js` (signature pad). SPA `commerce/Documents.jsx`, `DocumentDetail.jsx`
  (`orders/documents*`). Tests `tests/api/invoicing.test.js`.
- Website builder: `src/modules/sites/` (`service.js` `pageSchema` sections, `draftPage`/`parseDraft`/
  `templateSections`, `renderModel`, `pageLead` via a hidden lead source, `previewToken`; `routes.js`
  `/sites/pages*`, `/sites/draft`, `/sites/images`; `public.js` `/p/:slug` + `/p/:slug/lead`). Views
  `pages/site-page.ejs` + `partials/site-page-css.ejs`. SPA `pages/app/sites/{Sites,SiteEditor}.jsx`.
  Flag `sites`, limit `site_pages`. Tests `tests/api/site-pages.test.js`.
- LINE / Viber: adapters `src/adapters/channels/{line,viber}.js` (parse + verify + driver), webhooks
  `/webhooks/line/:channel` and `/webhooks/viber/:channel` (raw body, signed), channel types `line`/`viber`
  (migration 20270428000004), settings `messaging.line|viber`. Tests `tests/api/line-viber.test.js`.

## Where things live (automations, D-182)

- `src/modules/automations/`: `recipes.js` (`RECIPES`, `RECIPE_KEYS`, `settingsFor`), `service.js` (`listAutomations`,
  `saveAutomation`, `listRuns`, listeners that `queueRun`, scans `scanWinBack`/`scanQuotes`, `contextFor` re-checks,
  `sendToCustomer` channel choice + `canContact`, `runInternal` for tags/tasks, job `automations.tick`), `routes.js`
  (`/automations`, `/automations/:recipe`, `/automations/:recipe/runs`). Tables `automations`, `automation_runs`.
- New recipe: add it to `RECIPES` (fields + schema), queue it from an event or scan, handle it in `contextFor`.
- SPA `pages/app/automations/Automations.jsx`. Tests `tests/api/automations.test.js`.

## Where things live (books + AI store, D-197/D-198)

- Book formats: `FORMATS`, `DIGITAL_FORMATS`, `lineKind` in `commerce/catalog.js` (variant `format`, `file_id`);
  downloads in `commerce/downloads.js` (`uploadDownload`, `orderDownloads`, `sendDownload`), routes
  `POST /products/:productId/download`, `POST /orders/:orderId/downloads/reset`, public `/o/:token/download/:itemId`.
- Industries: `INDUSTRIES` + `INDUSTRY_LABELS` in `src/config/countries.js` (`/api/workspaces/meta` returns
  `industryLabels`); per-industry AI rules `INDUSTRY_RULES` in `ai/guardrails.js`.
- Store: `commerce/storefront.js` (`storeStatus`, `setupStore`, `syncStore`, `uploadStoreLogo`, `storeBot`,
  `updateStore`, `deleteStore`), settings `commerce.store` (incl. `botId`, `offline`), routes
  `/commerce/storefront(/setup|/sync|/logo)` + `DELETE /commerce/storefront`; product page `/s/:slug/p/:productId`
  (`pages/product.ejs`). Buttons per product: `buyAction()` + `products.buy_mode` (D-199), partial `partials/buy-row.ejs`,
  `storeLinks()` in `commerce/public.js` (WhatsApp number, booking page); store search `?q=`; `relatedProducts()`. SPA `commerce/StorefrontCard.jsx`.
  Tests `tests/api/books-store.test.js`.
- Product reviews (D-200): `commerce/reviews.js` (`submitReview`, `reviewableItems`, `productReviews`, `ratingsFor`,
  `listReviews`, `updateReview`), table `product_reviews`, form on `/o/:token` (`POST /o/:token/review`), section on the
  product page (`partials/stars.ejs`), routes `/product-reviews(/:productReviewId)`, setting `commerce.productReviews`,
  SPA `reviews/ProductReviews.jsx` (`reviews/products`).
- Sample products (D-201): `commerce/samples.js` (`CATALOGUES`, `catalogueFor`, `addSamples`, `removeSamples`; products with
  `external_source = 'sample'`, cleared on edit), routes `/commerce/samples`, pictures `public/img/samples` from
  `npm run samples:images`, SPA `commerce/SampleProducts.jsx`. Tests `tests/api/sample-products.test.js`.
- AI crawlers + anti-cloning (D-203): `robotsTxt()` + `/llms.txt`/`/ai.txt` in `marketing/routes.js`, texts in
  `db/seeds/legal-ai.js` (page `/legal/ai-use`, Terms section 11). Suspension messages: `src/lib/suspension.js`
  (`accountBlocked`, `workspaceBlocked`), columns `suspension_reason`, SPA `SuspendedBanner` in `layout/Banners.jsx`.
  Tests `tests/api/ai-policy-suspension.test.js`.
- Sign-up protection (D-204): `auth/signup-guard.js` (`checkSignup` in `POST /api/auth/register`, `emailKeys` families,
  `parseBlocklist`/`blockedBy`, `assertVerified` in `middleware/tenant.js` for non-GET, `riskOf`, `blockUser` →
  `POST /api/admin/users/:id/block`, job `auth.signup.cleanup`), settings `security.signup`, hidden `website2` on
  `Register.jsx`, admin `SecurityTab` + `Users.jsx`. Tests `tests/api/signup-guard.test.js`.
- Payment safety (D-205): `demoMoneyAllowed()` in `src/lib/demoMoney.js` (never in production; used by
  `demoPaymentsAllowed` and the demo billing driver), `paymentProblem()` + single-transition `settlePayment` +
  `suspiciousPayment` in `payments/service.js`, columns `payments.test_mode|failure_reason`, verify returns
  `reference`/`test`, order handler requires `amount ≥ order.total`, utility `test_payment` wait. Tests
  `tests/api/payment-safety.test.js`.
- Own Growth emails (D-206): `growth/templates.js` (`templatesAllowed` via limit `email_templates`, `stateOf`,
  `agentTemplates` hold/use, `saveTemplates`, `previewTemplates`, `approveTemplates`), `fillTemplate`/`TEMPLATE_VARS`
  - `settings.ownTemplates` in `compose.js` `writeEmail`, routes `/growth/templates(/preview|/approve)`, SPA
    `growth/EmailTemplates.jsx` (tab "Your emails"). Tests `tests/api/growth-templates.test.js`.
- Care settings kinds (D-207): `hospital`, `care_home`, `group_home`, `rehab`, `day_program` in `growth/catalog.js`; optional
  `queries` per kind → `searchWords()` in `adapters/prospects` (one Google/Brave search per word). Tests `tests/unit/care-categories.test.js`.
- Orders box (D-208): `commerce/orders-box.js` (`boxStatus`, `saveBox`, `resetBox`, `loadBox`, `unlock`, viewer token
  `signViewer`/`viewerOk`, `boxOrders`/`boxCustomers`/`boxSummary`/`boxOrdersCsv`), table `orders_boxes`, limit `orders_box`;
  public API `orders-box.public.js` at `/api/orders-box/:key/*` (mounted before `/api`) + page `/ob/:key`; script
  `public/orders-box.js` (no build step); dashboard `integrations/OrdersBoxCard.jsx`, routes `/integrations/orders-box(/reset)`.
  Tests `tests/api/orders-box.test.js`. WordPress plugin is on hold in `docs/ROADMAP-IDEAS.md`.
- Store layout (D-202): partials `store-header.ejs`, `prod-card.ejs`, `store-foot.ejs`; `cardView()` (`p.view`) in
  `commerce/public.js`; CSS `mk-*` in `store-head.ejs`; sort/category/thumbnail logic in `public/js/shop.js`.
