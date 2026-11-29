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
