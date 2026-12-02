# Phase 12: Admin completion, hardening, deployment

**Status:** complete, awaiting approval. Built straight after Phase 10 (D-075); Phases 9, 9B and 11
follow later.

## What was built

**Deployment and guides**

- `DEPLOY.md`: Hostinger hPanel from start to finish.
  - Database, Node.js app, `.env` checks, migrate and seed (`--no-demo`), SSL.
  - The one-minute cron backup for the scheduler.
  - First login and the Admin checklist in order.
  - Every webhook URL to paste, and which ones are set automatically.
  - WebSocket and voice gateway options; updating; changing the encryption key; backups and restore;
    agency custom domains; troubleshooting.
- `docs/USER_GUIDE.md` for businesses and `docs/ADMIN_GUIDE.md` for you and your staff.
- `docs/SECURITY.md`: requirements §7 item by item, each with where it's enforced and the test that
  covers it.

**Your data, your rules** (D-076)

- **Data retention** (Settings → Business profile): delete conversations and calls (with attachments,
  transcripts and recordings) after 30 days to 2 years, or keep everything. Contacts, orders, bookings and
  invoices are kept. Runs daily.
- **Download all data:** the whole workspace as one JSON file, streamed, without secrets or encrypted
  values. Owners only, rate-limited and in the audit log.

**Backups** (D-077)

- A full database backup every day, written by the app itself (no `mysqldump` needed on shared hosting),
  gzipped, last 7 kept in `storage/backups`, readable only by the app.
- Admin → System: list, **Back up now**, **Download** (owner only). `npm run backup` from the terminal.
- **Tested by restoring** into an empty database: identical row counts and checksums for every table.

**Hardening**

- `npm run keys:rotate` re-encrypts every stored secret with a new key (old key in
  `APP_ENCRYPTION_KEY_PREVIOUS`). A test fails if anyone adds an encrypted column without listing it.
- Emails and phone numbers are masked in production logs (`LOG_MASK_PII`).
- The chat widget has a per-assistant ceiling (600 messages a minute) on top of per-visitor limits, so a
  flood from many addresses can't drain one business's AI quota.
- `npm audit`: 0 vulnerabilities. Production install (`npm ci --omit=dev`) checked: nothing at runtime
  needs a dev dependency.
- Performance: the inbox, contact and message queries use their indexes (checked with `EXPLAIN`);
  settings are cached; the widget is well under its 35 KB budget.

**Admin**

- Every section for the modules that exist is in Admin. Blog, help articles, support tickets, waitlists
  and abuse reports arrive with Phases 9, 9B and 11 (D-078). The stale "completed in Phase 12" note on
  the Admin settings page is gone.

## Tests

- `tests/api/privacy.test.js`: every encrypted column is listed; key rotation; retention purge and export.
- `tests/unit/logger-mask.test.js`: masking emails and phones without touching dates or IDs.
- `npm run ci`: lint, format, **620 tests in 36 files**, build, `npm audit` (0 vulnerabilities): all pass.
- **35 E2E tests** (phases 1–8 and 10) pass on a fresh seed.
- Every phase's screenshot set was recaptured against this build. The phase 2 script needed one fix: it
  now waits for Phase 10's upgrade dialog.

## Screenshots

`docs/screenshots/phase-12/`: data retention card and Admin → System with backups (desktop, mobile,
dark). Every earlier phase's set was recaptured against this build.

## Decisions

D-076 (retention and export), D-077 (backups, key rotation, per-assistant limit, log masking), D-078
(admin sections arrive with their modules).

## What you need to do

Follow `DEPLOY.md`. The launch checklist from our earlier conversation still applies.
