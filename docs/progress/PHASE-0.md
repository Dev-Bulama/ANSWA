# Phase 0: Architecture & plan

**Status:** complete, awaiting approval.

## What was built

- `docs/ARCHITECTURE.md`: system diagram, repo layout, module list and boundary rules, domain ERDs
  (Mermaid) covering every table in the requirements, tenancy/RBAC design, adapter catalogue and
  resolution, AI key resolution, quotas, hybrid retrieval and guardrails, MySQL job queue with
  SKIP LOCKED + fallback, scheduler/cron design, real-time, voice gateway, frontend, security model,
  config split, testing strategy, deployment shape.
- `docs/PLAN.md`: checklist for Phases 0–12.
- `docs/DECISIONS.md`: D-001 to D-015.
- `CLAUDE.md`, `README.md`, `.env.example` (every variable documented), `.gitignore`.
- Scaffold: folder structure per ARCHITECTURE §2; `server.js` → `src/app.js` with Helmet (strict CSP),
  request IDs, JSON body limits, standard error shape, `/api/health`, graceful shutdown, unhandled
  rejection logging; zod-validated env with production guards; pino logger with secret redaction.
- Tooling: ESLint 10 flat config, Prettier, Vitest 5 + Supertest, `npm run ci`, GitHub Actions workflow
  (Node 20 and 22).

## Tested

- `npm run ci` passes: lint, format check, 10 tests (health endpoint, headers, request-ID validation,
  404/400 error shapes, env validation and production guards), `npm audit` with 0 vulnerabilities.
- Started `server.js` manually; `/api/health` returned `ok`; SIGTERM shut it down gracefully.

## Screenshots

None this phase: there is no UI yet. The Playwright harness arrives in Phase 1.

## Known limitations

- No database yet. The build container has no MySQL; Phase 1 installs MariaDB locally for dev/tests (D-015).
- Dependencies for later phases (knex, mysql2, socket.io, node-cron, etc.) are not installed yet.

## Next steps (Phase 1: Foundation)

See `docs/PLAN.md` → Phase 1.
