# Answa — Build Plan

Each phase ends with: fresh migrate + seed → tests green → Playwright screenshots reviewed and fixed →
`docs/progress/PHASE-<n>.md` → **stop for approval**.

Legend: `[x]` done · `[ ]` to do · _(CS)_ ships as "Coming Soon" behind a feature flag.

## Phase 0: Architecture & plan

- [x] `docs/ARCHITECTURE.md` (layout, ERDs, module boundaries, jobs, realtime, adapters, security)
- [x] `docs/PLAN.md`, `docs/DECISIONS.md`, `CLAUDE.md`
- [x] Repo scaffold (folders per ARCHITECTURE §2), `.env.example` documenting every variable
- [x] ESLint (flat config) + Prettier + Vitest + Supertest tooling
- [x] `server.js` boots an Express app with Helmet, request IDs, pino, health endpoint, graceful shutdown
- [x] `npm run ci` script
- [x] `docs/progress/PHASE-0.md`

## Phase 1: Foundation

- [x] Knex config (MySQL/MariaDB, utf8mb4), migrations for identity/tenancy/platform/jobs/logs/notifications
- [x] Capability probe (SKIP LOCKED, JSON type, FULLTEXT) stored at boot
- [x] Crypto lib (AES-256-GCM + rotation), `safeFetch` (SSRF), errors, zod `validate`, rate limiter (MySQL)
- [x] Auth: register, email verify, login, logout, forgot/reset, TOTP 2FA + recovery codes, sessions/devices, account deletion
- [x] Workspaces, members, invitations, roles → RBAC middleware, tenant-scoped repo helper
- [x] Tenant isolation test harness + route manifest meta-test
- [x] Platform settings + branding (cached), feature flags, Demo Mode detection + badge
- [x] Job queue + worker + scheduler + `/internal/cron/tick` + stale-lock reaper + dead-letter
- [x] EmailSender adapter (SMTP, Resend, Brevo, SES, Mailgun, Postmark, Mock) + MJML templates (admin-editable)
- [x] Storage adapter (local + S3/R2) with signed URLs
- [x] Logging: pino file + `error_logs` table
- [x] Socket.IO bootstrap + realtime health
- [x] Client SPA shell: auth pages, dashboard layout + full sidebar nav (modules not yet built show an empty "planned" state), theme/dark mode, Demo badge
- [x] Admin shell: dashboard skeleton, users/workspaces list, platform settings/branding, jobs monitor, logs
- [x] Marketing skeleton (EJS): home, features, pricing (NGN/USD), legal, contact, sitemap/robots
- [x] Seeds: super admin, 5 plans, 6 demo workspaces + members + agency, `docs/DEMO_ACCOUNTS.md`
- [x] Playwright screenshot harness + gallery generator

## Phase 2: AI core + Knowledge base + Playground

- [x] AIProvider adapters: OpenAI, Anthropic, Voyage (embed), Mock (realistic canned + KB-grounded answers)
- [x] BYOK keys (encrypted, masked, validated on save); global keys in admin
- [x] Global-key toggle: global / per-plan / per-workspace override; quotas; spend caps; daily cap cut-off + alert
- [x] Usage metering + charts (workspace + admin); failover provider
- [x] KB sources: URL, sitemap, crawl (robots.txt, plan page limit), files (PDF/DOCX/TXT/MD/CSV/XLSX/PPTX), Q&A, text, catalogue, YouTube transcript; Drive/Notion _(CS)_
- [x] Pipeline jobs: extract → clean → chunk → embed → index; statuses; resync schedule
- [x] Hybrid retrieval (FULLTEXT + cosine + RRF) with citations; embedding mode indicator
- [x] Bot builder (persona, guardrails, model choice), playground with citations, 👍/👎, "correct this answer"
- [x] AI FAQ suggestions; Unanswered Questions → add to KB
- [x] Guardrails: stay on topic, injection defences, abuse filter, PII redaction, low-confidence handoff
- [x] Seed KB content for the 6 demo businesses

## Phase 3: Widget + install + onboarding

- [x] Vanilla TS widget (<35 KB gz, Shadow DOM, streaming, markdown, quick replies, pre-chat form, file upload, handoff, WhatsApp continue, transcript email, rating, voice note STT)
- [x] Widget customiser with live preview; domain allow-list
- [x] Install guides (HTML, WP, Shopify, Wix, Squarespace, Webflow, GTM, Blogger, React/Next), "email to developer"
- [x] WordPress plugin zip generator
- [x] Install verification (ping home + "Check my site")
- [x] Hosted chat page `/c/:slug` + QR code
- [x] 5-minute onboarding wizard (crawl + AI extraction + brand colours + preview + install cards) + checklist widget
- [x] Marketing homepage live demo bot + "Try it on your website"; `/demo-site`

## Phase 4: Unified inbox + CRM

- [x] Real-time inbox (filters, cross-channel history, side panel, assign/transfer, snooze, close/reopen, typing, read receipts, shortcuts)
- [x] Auto-handoff rules; bot pause/resume; AI copilot (suggest, summarise, translate, tone)
- [x] Canned responses, internal notes with @mentions
- [x] Contacts (dedupe), custom fields, tags, segments, consents, lead scoring, import/export CSV
- [x] Pipeline kanban, deals, tasks/reminders, activity timeline
- [x] Outgoing webhook triggers (new lead, conversation closed…), Google Sheets sync adapter
- [x] Notification centre + prefs + browser push; PWA (manifest, SW, installable)

## Phase 5: WhatsApp + SMS + Telegram

- [x] Meta Cloud API adapter + Embedded Signup (+ Coexistence toggle) + admin Meta setup checklist _(history sync: later)_
- [x] 360dialog (API key; partner-hub callback later), Twilio WhatsApp, manual mode
- [x] Webhook signature verification + idempotent processing for all channels
- [x] Template manager (create, submit, status, variable preview); 24h window logic in inbox
- [x] Media in/out (voice notes transcribed), interactive buttons _(lists + catalogue messages → Phase 6)_
- [x] Click-to-WhatsApp link + QR; opt-in/out; Meta fee estimator (admin-editable rates)
- [x] SMS: Twilio, Termii, Africa's Talking; STOP/HELP; 10DLC wizard; toll-free verification
- [x] Telegram bot; Messenger/Instagram adapters _(CS, off by default)_

## Phase 6: Commerce + Bookings + Payments

- [x] Catalogue (variants, stock, images, NGN/USD, categories, CSV import, website/Shopify/WooCommerce import)
- [x] In-chat cart + checkout (widget, WhatsApp, SMS, Telegram); coupons; delivery zones/pickup; hosted shop
- [x] Paystack, Flutterwave, Stripe payment links + verified webhooks (business's own keys); demo gateway
- [x] Orders, status automation, "Where is my order?", notifications, receipt/invoice PDF
- [x] Abandoned-inquiry follow-ups; restock alerts
- [x] Services, staff, availability, holidays, booking via chat/channels, hosted booking page
- [x] Google Calendar 2-way sync; reminders 24h/2h; reschedule/cancel via chat or link; deposits; no-shows; waitlist; ICS

## Phase 7: AI Receptionist + lead capture

- [x] Number search/buy (Twilio, admin markup); forwarding guides; port-in _(CS)_
- [x] voice-gateway (realtime) embedded/standalone + IVR fallback; voices, languages, hours modes
- [x] Tools: FAQ, availability, booking, transfer rules, voicemail
- [x] Post-call: recording + disclosure, transcript, summary, sentiment, score, next step, instant owner alert
- [x] Missed-call text-back; speed-to-lead (forms, API, FB Lead Ads, Google Lead Form) within 60s
- [x] Compliance: AI disclosure, consent records, quiet hours, DNC list, STOP; `docs/COMPLIANCE.md`
- [x] Call analytics (heatmap, recovered, revenue saved); 40 seeded calls for Summit Air

## Phase 8: Campaigns + Reviews + Content Studio

- [x] Broadcasts (segments, channels, schedule, variables, A/B, throttle, consent enforcement, opt-out, tracking, cost preview, attribution)
- [x] Drip sequences
- [x] Review requests (same public link for everyone, no gating), reviews dashboard, AI reply drafts
- [x] Image generation (presets, brand kit, server-side text overlay with sharp, variations, edit where supported, gallery)
- [x] Copy generator (7 languages incl. Pidgin, Yoruba, Hausa, Igbo); content calendar + month generator + export; Meta publishing _(CS)_
- [x] Link-in-bio builder + QR; credit usage; content safety

> Order changed after Phase 8 (D-075): Phase 10, then Phase 12, then Phases 9, 9B and 11.

## Phase 9: Website Toolkit

- [x] Domain verification (meta/DNS/file)
- [x] SEO audit (on-page, links, sitemap/robots, JSON-LD, OG, PSI/CWV) + AI fixes + scheduled re-audits + history; rank tracking/GSC _(CS, not built: D-089)_
- [x] Uptime/keyword/SSL/domain (RDAP) monitors, retries, incidents, alerts (email/SMS/WA/webhook), public status pages, widget health
- [x] Passive security: headers (+ per-server fixes), TLS, mixed content, exposed paths (HEAD/status only), CMS fingerprint, Safe Browsing, SPF/DKIM/DMARC, score + AI remediation

## Phase 9B: Professional Business Email

- [x] Setup wizard (domain → option A/B/C → DNS → addresses → test)
- [x] Inbound (Resend, Mailgun, Postmark, Cloudflare Worker) + outbound (Resend, SES, Brevo, Mailgun, Postmark) adapters + Mock
- [x] DNS automation: Cloudflare API, Domain Connect _(flag)_, manual table + registrar guides; live checker; SPF merge + 10-lookup warning; MX overwrite guard
- [x] Business Inbox webmail (threading, aliases, catch-all, shared inboxes, attachments, CC/BCC, drafts, scheduled send, signatures, labels, search, spam, auto-responder, forward copy, AI assistant)
- [x] Forwarding (Cloudflare Email Routing / built-in forward-only); Gmail "Send mail as" guide
- [x] Full-mailbox connect wizards (Zoho, Google Workspace, M365, Titan); reseller adapters _(CS, waitlist)_; IMAP/SMTP connect deferred (schema + flag only, D-095)
- [x] Deliverability: DMARC p=none start, suppression list, limits, warm-up, auto-pause + admin review queue
- [x] Security: signed webhooks, DOMPurify, sandboxed iframe, remote-image blocking, attachment rules, spoofing warnings

## Phase 10: Billing, agency, referrals

- [x] Plans/limits enforcement middleware with upgrade prompts
- [x] Subscriptions via Paystack/Flutterwave/Stripe; trials; coupons; proration; add-ons/top-ups; usage billing
- [x] Invoices/receipts PDF; dunning (retry → grace → downgrade); cancellation flow + retention offer
- [x] Agency: client workspaces, switcher, per-client usage/billing, white-label (CNAME domain, branding, custom SMTP), wholesale pricing, client templates, agency analytics
- [x] Referral programme (links, commission, payouts approval)

## Phase 11: Analytics, Developer API, Domains (CS), Help

- [ ] Analytics dashboards (revenue first), top/unanswered questions, topic clustering, weekly digest, CSV/PDF export
- [ ] Public REST API + scoped API keys + OpenAPI spec + rendered docs; outgoing webhooks with signing/retries/logs; embeddable lead form; Integrations page
- [ ] Domains & Hosting Coming Soon page + waitlist + full admin provider config + test connection
- [ ] Help centre, contextual tooltips, in-app support bot (dogfooding), tickets, product tour, video slots

## Phase 12: Admin completion, hardening, deployment

- [x] All admin sections complete (see requirements §5.23)
- [x] System page (maintenance, cron, WS capability, voice-gateway, DB/storage size, backups via mysqldump, version)
- [x] Security review vs requirements §7; `npm audit` clean; performance pass (indexes, settings cache, widget size)
- [x] Full E2E run + full screenshot set
- [x] `DEPLOY.md` (hPanel), `docs/USER_GUIDE.md`, `docs/ADMIN_GUIDE.md`
