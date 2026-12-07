# Phase 9: Website Toolkit

**Status:** complete, awaiting approval.

## What was built

**Websites and ownership** (`src/modules/toolkit/sites.js`; D-089)

- Add a website by its address. Private and internal hosts and IP addresses are rejected, and each
  business can add the same domain only once.
- A **basic SEO audit** (homepage only) runs before verification.
- Ownership verification by HTML tag, DNS TXT record, or file at
  `/.well-known/site-verification.txt`. Names and tokens are brand-free, which suits white-label.
- Verification unlocks the full crawl, monitors and security scans. It also auto-creates a **widget
  health monitor** when the chat widget has been seen on that site.

**SEO audit** (`seo.js`, `fixes.js`)

- Respects robots.txt and reads the sitemap.
- Crawls up to N pages (admin setting) with a pause between pages, then checks links (HEAD, with a
  GET fallback) for broken links and redirect chains.
- Checks titles (missing, length, duplicates), meta descriptions, H1s, thin content, image alt text,
  canonical, noindex, viewport, lang, JSON-LD validity, OpenGraph and Twitter cards, and HTTPS.
- **Core Web Vitals** from PageSpeed Insights v5: lab score plus CrUX field data for LCP, INP and CLS
  at the 75th percentile. Demo Mode uses sample data.
- **Score:** 7 category scores and an overall score that's weighted and pulled down by the weakest
  category (D-090), plus score history. Issues come sorted by severity, each with a plain-English
  fix and the affected URLs.
- **AI fixes:** meta description, image alt text, LocalBusiness JSON-LD (from the business profile
  and hours), FAQ JSON-LD (from the assistant's Q&A pairs).
- Weekly or monthly **scheduled re-audits**, with a notification when the score drops.

**Monitors** (`monitors.js`)

- Types: HTTP up/slow, keyword present/absent, SSL expiry, domain expiry (RDAP), widget health.
- Interval floor comes from the plan (`scan_interval_min`); the monitor count is limited through
  `assertWithinLimit` (widget monitors are free).
- **Retries:** re-checks 30 s apart before declaring a monitor down.
- Down → incident → alerts:
  - the team (in-app, email and push, per each person's preferences);
  - extra contacts by email, WhatsApp or SMS (platform senders);
  - webhooks `monitor.down`, `monitor.up` and `monitor.expiring`.
- **Escalation** after N minutes on every channel, and a recovery notice.
- Expiry warnings at 30, 14, 7 and 1 days.
- **Data:** raw checks are kept for 7 days and hourly rollups for 90 days (pruned daily).
- **Uptime stats** for 24 h, 7 d, 30 d and 90 d, a response-time series and daily bars.

**Public status pages** (`public.js`, `/status/:slug`)

- Shows title, message, colour, logo, chosen monitors with live state, 90-day bars and uptime, and
  recent incidents.
- Never shows URLs, errors or response times.

**Passive security scan** (`security.js`)

- **Security headers:** each missing header comes with copy-paste fixes for Hostinger hPanel,
  Apache/.htaccess, Nginx and Cloudflare. Also checks cookie flags and server version disclosure.
- **HTTPS:** http→https redirect, certificate validity and expiry, TLS version, mixed content.
- **Exposed files:** sensitive paths are checked with HEAD only, compared against a soft-404 probe;
  directory listing is also checked.
- **Software:** CMS and version fingerprint, with outdated-WordPress detection against the WordPress
  version API.
- **Blacklists:** Safe Browsing Lookup v4.
- **Email records:** SPF (including the 10-lookup limit), DMARC policy and DKIM on common selectors.
- **Result:** a score with an A–F grade and an AI action plan (numbered fallback in demo).

**Simulated demo sites** (D-091)

- Seeded businesses use domains we don't own, so their sites are flagged `simulated`.
- Every audit, scan, verification and check for them runs against `src/adapters/web/simulated.js`
  through an AsyncLocalStorage-scoped web driver. The real domains are never contacted, even from the
  scheduler or the "Run again" button.
- The seed runs the real crawler and scanner against this fixture.

**Dashboard** (`client/src/pages/app/toolkit/*`)

- Website overview.
- Site page with Overview, SEO, Security and Monitors tabs.
- Monitor list and detail (charts, bars, incidents, checks, pause/resume, check now, edit).
- Add/edit monitor dialog with alert contacts and escalation.
- Incidents page.
- Status page manager.
- Admin → Settings → **Website Toolkit**: crawler limits, rate gaps, PSI and Safe Browsing endpoints
  and encrypted keys, RDAP base.

## Not built (by design)

- **Rank tracking and Google Search Console:** marked "coming soon" in the plan. They need OAuth
  verification and paid SERP data.
- **Custom status-page domains:** pages live at `/status/:slug`, and custom domains come with
  Phase 11's domains work.

## Verification

- `npm run ci`: lint and format clean, **700 tests passing** (44 files), build OK, `npm audit` 0
  vulnerabilities.
- `tests/api/toolkit.test.js` has 14 tests against a fake website. It covers:
  - robots, SPF and DMARC parsing;
  - SSRF rejection;
  - verification by meta tag and by DNS TXT (the file method shares the same code path, but isn't tested);
  - basic vs full audits and the manual-run rate limit;
  - AI fixes;
  - monitors with retries, incidents, alerts and recovery (escalation isn't tested on its own);
  - SSL/domain expiry warnings;
  - plan limits;
  - status page privacy;
  - schedules and pruning;
  - a simulated site that must never reach the real network.
- Tenant isolation: all 22 new routes are in the manifest and isolation tests (334 passing).
- E2E `e2e/phase9.spec.js` (4 flows):
  - SEO audit, a generated fix and server-specific header fixes;
  - monitor history, pause and resume;
  - publish a status page, then open it as a visitor and delete it;
  - add a site, fail verification, then remove it.
- Screenshots: `docs/screenshots/phase-9/`: 38 captures, desktop/mobile/dark, including the public
  status page and the admin tab. They were reviewed, and these fixes came out of the review:
  - equal-width severity badges;
  - charts captured without mid-animation;
  - no squeezed text in the mobile score cards;
  - the full domain shown on phones;
  - the check list capped at 12 rows.
