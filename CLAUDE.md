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
| `npm start`                                               | start (`server.js`, what hPanel runs)                                     |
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
- In Playwright, prefer `getByRole(..., { exact: true })` or anchored regexes; dialogs have accessible names too.
