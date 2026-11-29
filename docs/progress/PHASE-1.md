# Phase 1: Foundation

**Status:** complete, awaiting approval.

## What was built

**Backend (Express 5, ES modules, Knex + MariaDB/MySQL)**

- **Database:** 4 migrations / 31 tables (identity, tenancy, platform, jobs and logs), utf8mb4, BIGINT ids +
  ULID `public_id`, created/updated timestamps, soft deletes on users and workspaces. Capability probe at
  boot (engine, version, SKIP LOCKED). `npm run migrate | seed | seed:fresh | migrate:rollback`.
- **Auth:**
  - register (creates the workspace with country defaults: NG → NGN / Africa/Lagos / WhatsApp-first;
    US → USD / New York / voice-first);
  - email verification, login, logout, forgot/reset password (signs out all devices);
  - TOTP 2FA with QR code, 10 one-time recovery codes and replay protection;
  - session/device list with revoke, change password, profile, account deletion;
  - argon2id hashing; no account enumeration; persistent rate limits; login history.
- **Workspaces & team:**
  - create, update, soft-delete;
  - members with roles owner/admin/agent/viewer and role-change rules (only owners touch owners/admins;
    the last owner is protected);
  - email invitations with accept/register-with-invite flows;
  - plan seat limit enforced at the point of need (402 + "upgrade" CTA).
- **Tenancy & RBAC:**
  - `/api/w/:ws/*` resolves the workspace only for members, so other tenants get 404;
  - `scoped()` repo helper forces `workspace_id` on reads and writes;
  - permission maps for workspace and platform roles; 2FA required for staff;
  - impersonation (audit-logged; blocks admin and destructive actions while active).
- **Platform settings & branding:**
  - typed defaults + DB values, cached; secrets AES-256-GCM encrypted (with key rotation) and only ever
    returned masked;
  - brand name, colours and logos read at runtime everywhere (no hardcoded brand);
  - feature flags with "Coming Soon"; maintenance mode; Demo Mode status.
- **Job system:**
  - MySQL `jobs` table, SKIP LOCKED claim with an optimistic fallback, exponential backoff + jitter,
    dead-letter, stale-lock reaper and unique keys;
  - in-process worker; node-cron scheduler that only enqueues (time-bucket keys);
  - `POST /internal/cron/tick?token=` backup for hPanel; hourly prune + heartbeat jobs.
- **Email system:**
  - `EmailSender` adapter with SMTP (Nodemailer), Resend, Brevo, Amazon SES v2, Mailgun, Postmark and Mock;
  - provider base URLs configurable; Test Connection;
  - 6 admin-editable templates in a responsive branded layout; Demo Mode outbox with previews in Admin → Logs.
- **Storage:** local disk and S3/R2 (`aws4fetch`) drivers, HMAC-signed expiring URLs, magic-byte upload
  checks (SVGs screened for scripts), Test Connection.
- **Security:**
  - Helmet CSP: nonce-based on the marketing site, no inline scripts in the SPA;
  - signed double-submit CSRF; zod validation on every input;
  - `safeFetch()` SSRF guard (DNS-pinned, private ranges incl. IPv6-mapped/NAT64/6to4, re-validated
    redirects, size/time caps), ready for Phase 2's crawler;
  - pino logging with secret redaction, errors persisted to `error_logs`, audit log of sensitive actions.
- **Real-time:** Socket.IO (polling → WebSocket upgrade) authenticated by session, user and workspace rooms,
  live notifications; transport stats prove whether WebSockets work on the host (Admin → System).

**Dashboard SPA (React 18, Vite, Tailwind 4, TanStack Query, React Router)**

- Auth pages: sign in, 2FA step / recovery code, create account (with invite), forgot/reset password,
  email confirmation, accept invitation.
- App shell: full sidebar from the brief (unbuilt modules show an honest "on the way" page, D-021),
  workspace switcher, notifications bell (live), user menu, light/dark mode, Demo Mode badge, unverified
  email and impersonation banners, mobile drawer navigation (works at 390px).
- Home: revenue-first card, metrics, setup checklist with progress, plan and team cards.
- Settings: business profile, team (members, roles, invitations), my profile + appearance, security
  (2FA setup with QR + recovery codes, password, signed-in devices, delete account).
- **Admin panel** (lazy-loaded, staff + 2FA only):
  - dashboard (sign-ups chart, plan distribution, health counters);
  - users (search/filter/detail/suspend/impersonate) and workspaces (detail, plan change, trial, suspend);
  - plans; settings (branding with logo upload + live preview, email providers with secrets + test,
    storage + test, security, maintenance & marketing copy);
  - feature flags; email template editor with live preview; job queue (retry/delete dead jobs);
  - logs (audit, errors, emails with preview, sign-ins); contact messages; system health.

**Marketing site (EJS, server-rendered)**

- Home, Features (+13 feature pages), Solutions (+10 industry pages), Pricing (NGN/USD auto-detected,
  manual switch remembered, monthly/yearly), Integrations, Contact (validated, honeypot, rate-limited),
  6 legal pages (Terms, Privacy, Acceptable Use, DPA, Cookies, NDPR/GDPR) and a branded 404.
- SEO: meta, canonical, OpenGraph/Twitter, JSON-LD (Organization + SoftwareApplication), `sitemap.xml`,
  `robots.txt`; 28 KB CSS, no client framework; cookie notice.

**Seeds:** super admin + support staff (2FA on), 5 plans in NGN and USD, the 6 demo businesses from the
brief with their teams (18 users), the Skyline Digital Agency owning Adaeze Couture and Prime Realty NG,
28 smaller organic sign-ups over 60 days, plus notifications, invitations, audit trail, sign-in history,
email outbox, job history (including a dead job) and contact messages. Accounts: `docs/DEMO_ACCOUNTS.md`.
(Business data such as menus, products, conversations and calls is seeded in the phases that build
those modules.)

## Tested

- `npm run ci` passes: ESLint (server + React hooks rules), Prettier, **122 Vitest tests**, build, and
  `npm audit` with 0 vulnerabilities.
  - Unit: AES-GCM + rotation + tamper detection, TOTP against RFC 4226/6238 vectors, argon2/bcrypt,
    SSRF (18 blocked address forms, DNS-rebinding, mixed answers), job queue (concurrent claims never
    overlap under SKIP LOCKED **and** fallback, backoff, dead-letter, reaper, scheduler dedupe), email
    rendering + request shapes for 4 providers, storage keys/signing.
  - API: auth end to end (registration, verification, CSRF, rate limit, reset, 2FA + replay + recovery
    codes, devices, deletion), workspaces/RBAC/invitations/seat limits, admin (2FA gate, roles, encrypted
    secrets never echoed, uploads, impersonation audit, suspension), marketing pages/currency/sitemap/contact,
    health, cron token, signed files.
  - **Tenant isolation:** every tenant route (from the generated manifest) is refused for another
    workspace's member with 404 and the target's data snapshot unchanged; cross-ids via one's own workspace
    URL; smuggled `workspace_id` ignored; `scoped()` enforcement. A meta-test fails if a new route can't be covered.
- **Playwright E2E (4 flows, all passing):** marketing → sign-up → dashboard → sign out → sign in;
  protected-route redirect; staff 2FA login into admin (incl. wrong code); owner invites, viewer can't manage.
- `npm run seed:fresh` from an empty database, then the server ran with zero server errors and zero browser
  console errors across all captured pages. Real WebSockets were confirmed working on this host.
- CI workflow runs the suite on Node 20 and 22 against both MariaDB 10.11 and MySQL 8.0, then E2E.

## Screenshots

102 captures in `docs/screenshots/phase-1/` (gallery: `index.html`): desktop 1440×900, mobile 390×844, dark
mode for the main dashboard and admin pages. I reviewed them and fixed what I found before the final
capture:

- the notifications dropdown overflowed the left edge on phones;
- the Invite button had no accessible name on mobile;
- impersonation left stale admin queries running (403s);
- the hero badge overlapped a chat bubble;
- the sign-up chart looked artificial;
- a duplicated password hint; an oversized "Forgot password?" link; a repeated footer tagline;
- one capture was taken while the page was scrolled.

### Marketing (25)

- `marketing-home-desktop.png`: Marketing home page (desktop)
- `marketing-features-desktop.png`: Features index (desktop)
- `marketing-feature-whatsapp-desktop.png`: Feature page: WhatsApp (desktop)
- `marketing-solutions-desktop.png`: Solutions by industry (desktop)
- `marketing-solution-restaurants-desktop.png`: Industry page: Restaurants (desktop)
- `marketing-pricing-ngn-desktop.png`: Pricing in Naira (auto-detected for Nigeria) (desktop)
- `marketing-pricing-usd-yearly-desktop.png`: Pricing in USD, yearly (desktop)
- `marketing-integrations-desktop.png`: Integrations (desktop)
- `marketing-contact-desktop.png`: Contact form (desktop)
- `marketing-legal-privacy-desktop.png`: Legal: Privacy Policy (desktop)
- `marketing-404-desktop.png`: Branded 404 page (desktop)
- `marketing-contact-errors-desktop.png`: Contact form validation errors (desktop)
- `marketing-home-mobile.png`: Marketing home page (mobile)
- `marketing-features-mobile.png`: Features index (mobile)
- `marketing-feature-whatsapp-mobile.png`: Feature page: WhatsApp (mobile)
- `marketing-solutions-mobile.png`: Solutions by industry (mobile)
- `marketing-solution-restaurants-mobile.png`: Industry page: Restaurants (mobile)
- `marketing-pricing-ngn-mobile.png`: Pricing in Naira (auto-detected for Nigeria) (mobile)
- `marketing-pricing-usd-yearly-mobile.png`: Pricing in USD, yearly (mobile)
- `marketing-integrations-mobile.png`: Integrations (mobile)
- `marketing-contact-mobile.png`: Contact form (mobile)
- `marketing-legal-privacy-mobile.png`: Legal: Privacy Policy (mobile)
- `marketing-404-mobile.png`: Branded 404 page (mobile)
- `marketing-menu-open-mobile.png`: Mobile navigation menu (mobile)
- `marketing-contact-errors-mobile.png`: Contact form validation errors (mobile)

### Auth (18)

- `auth-login-desktop.png`: Sign in (desktop)
- `auth-login-error-desktop.png`: Sign in with a wrong password (desktop)
- `auth-register-desktop.png`: Create account (desktop)
- `auth-register-errors-desktop.png`: Create account with field errors (desktop)
- `auth-forgot-password-desktop.png`: Forgot password (desktop)
- `auth-forgot-password-sent-desktop.png`: Forgot password: link sent (desktop)
- `auth-reset-password-expired-desktop.png`: Reset password with an expired link (desktop)
- `auth-verify-email-invalid-desktop.png`: Email confirmation link expired (desktop)
- `auth-login-2fa-desktop.png`: Two-factor code step (desktop)
- `auth-login-mobile.png`: Sign in (mobile)
- `auth-login-error-mobile.png`: Sign in with a wrong password (mobile)
- `auth-register-mobile.png`: Create account (mobile)
- `auth-register-errors-mobile.png`: Create account with field errors (mobile)
- `auth-forgot-password-mobile.png`: Forgot password (mobile)
- `auth-forgot-password-sent-mobile.png`: Forgot password: link sent (mobile)
- `auth-reset-password-expired-mobile.png`: Reset password with an expired link (mobile)
- `auth-verify-email-invalid-mobile.png`: Email confirmation link expired (mobile)
- `auth-login-2fa-mobile.png`: Two-factor code step (mobile)

### Dashboard (29)

- `dashboard-home-desktop.png`: Dashboard home with setup checklist (desktop)
- `dashboard-settings-workspace-desktop.png`: Settings: business profile (desktop)
- `dashboard-settings-team-desktop.png`: Settings: team & invitations (desktop)
- `dashboard-settings-profile-desktop.png`: Settings: my profile & appearance (desktop)
- `dashboard-settings-security-desktop.png`: Settings: security (2FA, password, devices) (desktop)
- `dashboard-module-inbox-planned-desktop.png`: Module not built yet: Inbox (arrives Phase 4) (desktop)
- `dashboard-module-domains-coming-soon-desktop.png`: Domains & Hosting: Coming Soon (desktop)
- `dashboard-notifications-desktop.png`: Notifications dropdown (desktop)
- `dashboard-team-invite-dialog-desktop.png`: Invite a teammate dialog (desktop)
- `dashboard-2fa-setup-dialog-desktop.png`: Two-factor setup with QR code (desktop)
- `dashboard-home-desktop-dark.png`: Dashboard home with setup checklist · dark mode (desktop-dark)
- `dashboard-settings-workspace-desktop-dark.png`: Settings: business profile · dark mode (desktop-dark)
- `dashboard-settings-team-desktop-dark.png`: Settings: team & invitations · dark mode (desktop-dark)
- `dashboard-home-mobile.png`: Dashboard home with setup checklist (mobile)
- `dashboard-settings-workspace-mobile.png`: Settings: business profile (mobile)
- `dashboard-settings-team-mobile.png`: Settings: team & invitations (mobile)
- `dashboard-settings-profile-mobile.png`: Settings: my profile & appearance (mobile)
- `dashboard-settings-security-mobile.png`: Settings: security (2FA, password, devices) (mobile)
- `dashboard-module-inbox-planned-mobile.png`: Module not built yet: Inbox (arrives Phase 4) (mobile)
- `dashboard-module-domains-coming-soon-mobile.png`: Domains & Hosting: Coming Soon (mobile)
- `dashboard-mobile-menu-mobile.png`: Sidebar as a mobile drawer (mobile)
- `dashboard-notifications-mobile.png`: Notifications dropdown (mobile)
- `dashboard-team-invite-dialog-mobile.png`: Invite a teammate dialog (mobile)
- `dashboard-2fa-setup-dialog-mobile.png`: Two-factor setup with QR code (mobile)
- `dashboard-workspace-switcher-desktop.png`: Workspace switcher (agency user, two client workspaces) (desktop)
- `dashboard-home-us-workspace-desktop.png`: US workspace (Dallas HVAC): USD currency and Central time (desktop)
- `dashboard-viewer-readonly-settings-mobile.png`: Viewer role sees settings read-only (mobile)
- `dashboard-new-signup-home-desktop.png`: Fresh sign-up: unverified email banner and empty checklist (desktop)
- `dashboard-new-workspace-desktop.png`: Add another business (desktop)

### Admin (30)

- `admin-dashboard-desktop.png`: Admin dashboard (desktop)
- `admin-users-desktop.png`: Users list (desktop)
- `admin-workspaces-desktop.png`: Workspaces list (desktop)
- `admin-plans-desktop.png`: Plans (desktop)
- `admin-settings-branding-desktop.png`: Settings: branding with live preview (desktop)
- `admin-flags-desktop.png`: Feature flags & Coming Soon toggles (desktop)
- `admin-email-templates-desktop.png`: Email templates (desktop)
- `admin-jobs-desktop.png`: Job queue monitor (desktop)
- `admin-logs-audit-desktop.png`: Logs: audit trail (desktop)
- `admin-messages-desktop.png`: Contact messages (desktop)
- `admin-system-desktop.png`: System health (desktop)
- `admin-user-detail-desktop.png`: User detail: workspaces, sign-ins, impersonate/suspend (desktop)
- `admin-workspace-detail-desktop.png`: Workspace detail: plan change, trial, suspend (desktop)
- `admin-settings-email-desktop.png`: Settings: email provider + Test Connection (desktop)
- `admin-settings-storage-desktop.png`: Settings: storage driver (desktop)
- `admin-settings-security-desktop.png`: Settings: security (desktop)
- `admin-settings-site-desktop.png`: Settings: maintenance & marketing (desktop)
- `admin-email-template-editor-desktop.png`: Email template editor with live preview (desktop)
- `admin-jobs-dead-desktop.png`: Dead-letter jobs with Retry (desktop)
- `admin-logs-email-preview-desktop.png`: Demo Mode email outbox preview (desktop)
- `admin-logs-logins-desktop.png`: Logs: sign-in history (desktop)
- `admin-dashboard-desktop-dark.png`: Admin dashboard · dark mode (desktop-dark)
- `admin-users-desktop-dark.png`: Users list · dark mode (desktop-dark)
- `admin-workspaces-desktop-dark.png`: Workspaces list · dark mode (desktop-dark)
- `admin-dashboard-mobile.png`: Admin dashboard (mobile)
- `admin-users-mobile.png`: Users list (mobile)
- `admin-workspaces-mobile.png`: Workspaces list (mobile)
- `admin-plans-mobile.png`: Plans (mobile)
- `admin-settings-branding-mobile.png`: Settings: branding with live preview (mobile)
- `admin-impersonation-banner-desktop.png`: Impersonating a customer (audit-logged, banner shown) (desktop)

## Known limitations

- Billing isn't built yet (Phase 10): plans show prices and limits, but there are no subscriptions, MRR or
  churn. The home revenue card reads ₦0 until commerce/bookings land.
- Notification preferences (email/SMS/push per event) have their table but no UI yet (Phase 4, with push and
  the PWA).
- Google sign-in (optional in the brief) isn't added yet. The adapter slot is ready; I'd add it with the
  Google OAuth config in Phase 6 (Calendar) or earlier on request.
- Admin "backups" and DB-size alerts are Phase 12. The System page shows the current values.
- Email templates are system emails only; the customer-facing Business Email module is Phase 9B.
- The demo staff 2FA secrets are derived from `SEED_ADMIN_PASSWORD` (D-019). Never seed demo data on a
  public deployment.

## Next steps (Phase 2: AI core + knowledge base + playground)

AI provider adapters (OpenAI, Anthropic, Mock), BYOK keys, global key with the admin toggle, per-plan
quotas and spend caps, usage metering, knowledge-base sources (crawl via `safeFetch`, files, Q&A,
catalogue), the extract → chunk → embed pipeline on the job queue, hybrid FULLTEXT + cosine retrieval with
citations, bot builder, test playground and unanswered questions. Full list in `docs/PLAN.md`.
