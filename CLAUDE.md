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

| Command                           | What it does                                                     |
| --------------------------------- | ---------------------------------------------------------------- |
| `npm run dev`                     | start with `--watch`                                             |
| `npm start`                       | start (`server.js`, what hPanel runs)                            |
| `npm test`                        | Vitest unit + API tests                                          |
| `npm run lint` / `npm run format` | ESLint / Prettier                                                |
| `npm run ci`                      | lint → format check → tests → audit (more steps added per phase) |

Phase 1 adds: `migrate`, `migrate:rollback`, `seed`, `seed:fresh`, `build`, `screenshots`.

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
