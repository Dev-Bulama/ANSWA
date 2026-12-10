# Phase 11: Analytics, Developer API, Domains (coming soon), Help

**Status:** complete, awaiting approval. Also in this round: VTpass prefill (D-111), spoken homepage intro
(D-113), the non-technical setup guide and marketing updates.

## What was built

**Analytics** (`src/modules/analytics/`, `pages/app/analytics/Analytics.jsx`)

- Revenue first: paid orders plus booking deposits, the share that came through chat, revenue by
  channel, a daily chart and change vs the previous period (7/30/90 days).
- KPIs: conversations, handled fully by AI, new contacts, bookings, calls answered.
- What customers ask about: questions grouped into themes with keyword rules (no AI cost, works in
  Demo Mode). Unanswered questions link to **Add answer** on the bot's Unanswered tab.
- CSV export (formula-injection safe), PDF report, weekly email digest (Monday morning in the
  business's time zone; owners/admins; can be switched off).

**Developer API** (`src/modules/developer/`, `integrations/DeveloperApiCard.jsx`, `/developers`)

- Scoped `sk_live_` keys (shown once, SHA-256 stored, revocable, max 20, 120 requests/min each).
- `/api/v1`: me, contacts (list/get/create with dedupe), conversations + messages, orders, products,
  bookings, analytics summary. OpenAPI 3.1 at `/api/v1/openapi.json`, rendered docs at `/developers`.
- Outgoing signed webhooks, Zapier/Make/Sheets and the embeddable lead form already existed (Phases 4/7)
  and are documented on the same page.

**Domains & Hosting** (`pages/app/domains/Domains.jsx`, `src/adapters/domains/`)

- Coming-soon page with a per-business waitlist. Admin: registrar settings (demo/Namecheap), API key,
  **Test** (balance + availability check), launch message and the waitlist.

**Help centre** (`src/modules/help/`, `pages/app/help/Help.jsx`, `/guide`)

- 22 step-by-step guides for non-technical owners, by topic, with optional admin-attached videos
  (YouTube, Vimeo, MP4). One source for the in-app Help page, public `/guide` pages and
  `docs/GETTING_STARTED.md` (`npm run docs:guide`).
- **Ask a question** finds guides as you type, then offers the platform's own chat assistant
  (dogfooding the site-chat bot) or a person.
- Support tickets with replies by email both ways; admin **Support & help** page.
- Product tour (once for new users, any time from Help), `HelpTip` “?” popovers, help icon in the header.

**VTpass prefill (D-111):** after connecting VTpass (or with sample plans in Demo Mode) a review dialog
lists every electricity company, network airtime/data plans and TV plans with live prices. Owners tick,
edit names/fees/limits/plan prices and click **Add N products**. Already-added products are skipped.

**Spoken homepage intro (D-113):** the visitor's browser reads a one-minute introduction (free Web Speech
API). It starts by itself on the first tap/click (browsers block sound before that), once per visit. A
pill offers Listen/Stop and **Voice off** (remembered per browser). Admin → Settings → Maintenance &
site: on/off, autoplay, text, language, speed, **Preview voice**.

**Marketing:** new feature pages for airtime/data/bills and the Developer API; “Setup guide” in the
header; Setup guide + Developers in the footer.

**Docs:** `docs/GETTING_STARTED.md` (generated), `USER_GUIDE.md` (Analytics, API, Help),
`ADMIN_GUIDE.md` (Support & help, spoken intro), `docs/ROADMAP-IDEAS.md` (feature ideas),
D-111 to D-113.

## Tests

- `tests/api/phase11.test.js` (7): themes, analytics + CSV + PDF, digest timing, API keys + `/api/v1`,
  tickets + emails, waitlist + Namecheap (mocked XML), spoken intro on/off/custom + guide pages.
- `tests/api/utility-products.test.js`: suggestions + import (already-added skipped, failures reported).
- Tenant isolation covers the new routes (tickets, API keys, waitlist).
- Fixed an order-dependent email test (it picked any workspace's sent email).
- Full suite: **854 passed**. Lint and Prettier clean. `npm run build` done.

## Screenshots

`docs/screenshots/phase-11/` (30 captures, desktop + mobile, no console errors): analytics, help (home,
search, article, ticket form, ticket, tour), domains waitlist, developer API, VTpass prefill, public
guide/developers, homepage voice pill, admin tickets/guides/domains/spoken intro.

## Deploying this update

1. Pull, `npm ci --omit=dev`, restart. Migrations run on start (new tables `api_keys`,
   `support_tickets`, `support_ticket_messages`).
2. Optional: Admin → Support & help → Guides & videos (paste video links, set a support email).
3. Optional: Admin → Settings → Maintenance & site → Spoken introduction.
