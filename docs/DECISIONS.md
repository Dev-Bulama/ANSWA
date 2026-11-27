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
