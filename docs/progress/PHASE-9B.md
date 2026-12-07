# Phase 9B: Professional Business Email

**Status:** complete, awaiting approval.

## What was built

**Setup wizard** (`src/modules/email/domains.js`, `pages/app/email/Setup.jsx`)

1. **Domain.** Ownership reuses the Website Toolkit verification (D-089). A domain can be connected
   to only one business.
2. **Option.**
   - **A. Business Inbox**: a team inbox in the dashboard.
   - **B. Forward to my inbox**: built-in forwarding, or Cloudflare Email Routing.
   - **C. Full mailbox provider**: Zoho, Google Workspace, Microsoft 365, Titan or Hostinger. We
     generate their records from the codes the customer pastes.
   - Buying mailboxes through us is "Coming soon" with a waitlist (D-095).
   - A clear note explains that the Business Inbox has no IMAP.
3. **DNS.**
   - Records come from the platform's providers, with SPF merged into any existing record and a
     warning past 10 lookups.
   - MX overwrite guard: an explicit confirmation if mail already goes elsewhere.
   - DMARC starts at `p=none`.
   - One-click Cloudflare with an encrypted API token. Domain Connect is scaffolded behind a flag
     (D-094).
   - Manual table with copy buttons and registrar guides; it becomes cards on phones.
   - Live checker across three resolvers: ok / propagating / wrong / missing (D-093). It re-checks
     every few minutes (job `email.dns_check`) and every 20 s while the page is open, and notifies
     the owner when everything passes or when a record later breaks.
4. **Addresses.** Shared, personal (private to one person) and aliases, plus a catch-all.
5. **Test.** Send a test and receive the reply, with SPF / DKIM / DMARC / MX checks. Demo Mode can
   deliver a pretend email.

**Providers** (`src/adapters/mail/`, D-093)

- Sending: Resend, Amazon SES, Brevo, Mailgun, Postmark. Receiving: Resend, Mailgun, Postmark, and
  Cloudflare Email Routing (per domain, through a small Email Worker).
- A mock driver for Demo Mode and tests.
- Signed webhooks at `/webhooks/email/*` (D-097). Delivery events are tracked for Resend, Mailgun,
  Postmark and Brevo (Amazon SES events aren't received yet; noted in Admin).

**Receiving** (`receive.js`)

- Routing: aliases, catch-all, and `name+tag@`.
- Built-in forwarding (option B).
- Spam, in this order: block/allow rules, the provider's spam score, our content rules, failed DMARC.
- Spoofing warnings.
- HTML sanitised on the server; remote images off.
- Attachments go to storage within the plan quota, and dangerous types are refused.
- Threading by Message-ID, In-Reply-To and References, then by subject and sender.
- Shared threads become a contact plus a conversation on the "Email" channel in the unified inbox
  (D-092).
- Auto-responder (rate-limited per thread), forward-a-copy, AI reply jobs and notifications.
- Idempotent per Message-ID.

**Webmail** (`pages/app/email/Email.jsx`, `Composer.jsx`, `MessageBody.jsx`)

- Folders: Inbox, Needs approval, Starred, Sent, Drafts, Scheduled, Archive, Spam, Trash. Also
  labels, search (full-text) and an address filter.
- Threads show sender-verification badges, delivery status (delivered / bounced with the reason),
  "Why this is in spam", Summarise, and links to the contact and to the inbox conversation.
- Composer:
  - from address, To / CC / BCC;
  - attachments;
  - signatures;
  - drafts and scheduled send (cancel returns the email to Drafts);
  - AI: suggest, tone, translate.
- **AI per address:** off, draft for approval (approve, edit first or discard), or auto-send.
- Bodies render in a sandboxed, script-less iframe after a second DOMPurify pass, with a "Show
  images" toggle.
- Email replies also work from the unified inbox, and are sent as threaded emails.

**Deliverability** (`deliverability.js`, D-096)

- Per-workspace suppression list.
- Daily cap = the lower of the plan's limit and the warm-up step. Each hour may use a share of it.
- Auto-pause on bounce or complaint rate, volume spikes or spammy content (job `email.health`).
- Admin review queue: clear or suspend, and the business is notified.

**Settings** (`pages/app/email/Settings.jsx`)

- Addresses and their options.
- Sending health (30 days: sent, received, bounce %, spam %, today's cap).
- Gmail/Outlook "Send mail as" guide with domain-restricted SMTP credentials.
- Blocked and trusted senders.
- Suppression list.

**Admin → Business Email** (`pages/admin/BusinessEmail.jsx`, `email/admin.routes.js`)

- Provider choice and encrypted keys, with **Test connection** and webhook URLs (including Brevo's
  tokenised events URL).
- Warm-up and abuse thresholds.
- Domain counts by status.
- Review queue with 7-day stats.
- Reseller waitlist.

**Plans:** `email_domains`, `email_addresses`, `emails_per_day`, `email_storage_mb`, enforced through
`assertWithinLimit`. Free has no business email, and option C still works on plans without
addresses.

**Demo data** (`src/db/seeds/email.js`): every domain is `simulated` (DNS from `sim_dns`, mock
provider) and goes through the real wizard code.

- **iyabisiskitchen.ng:** active, with 5 addresses and 26 threads, including AI drafts awaiting
  approval, spam, a draft, a scheduled email, labels and a personal mailbox.
- **summitairhvac.com:** active, with 4 addresses and 18 threads.
- **primerealty.ng:** paused after complaints, waiting in the admin review queue.
- **harborfamilydental.com:** mid-setup, with SPF and MX found, DKIM propagating and DMARC
  missing.

## Not built (by design)

- **Mailbox reselling** (Google Workspace, Microsoft 365, Zoho, Titan billed through us). This needs
  partner agreements; adapters are scaffolded and the feature shows "Coming soon" with a waitlist
  (D-095).
- **Connecting an existing mailbox over IMAP/SMTP.** Only the table and an off flag exist. A poller
  needs a long-lived worker that shared hosting can't guarantee (D-095).
- **Domain Connect:** scaffolded but off until DNS providers approve our template (D-094).
- **Amazon SES bounce/complaint events:** not received yet (they need an SNS subscription). Other
  providers' events are handled.

## Verification

- `npm run ci`: lint and format clean, **747 tests passing** (45 files), build OK, `npm audit` 0
  vulnerabilities.
- `tests/api/email.test.js` has 12 tests with a fake DNS and a capturing mail driver. They cover:
  - SPF merge and resolver states;
  - sanitising;
  - the full wizard (including that step 2 isn't skipped), SPF/MX conflicts, propagating → ok;
  - addresses;
  - the Cloudflare Worker and Postmark inbound;
  - threading of replies from the webmail and from the inbox;
  - personal-mailbox privacy;
  - spam rules;
  - drafts, schedule, labels and search;
  - AI approval;
  - suppression and the spam auto-pause;
  - plan limits;
  - admin review, the waitlist, provider test, and Brevo's tokenised events URL.
- Tenant isolation: every new email route is in the manifest. Cross-workspace checks cover domains,
  addresses, threads, messages and rules (369 tests passing).
- E2E `e2e/phase9B.spec.js` (4 flows):
  - approve an AI reply;
  - compose and send;
  - deliver a pretend email from the test step and find it in the inbox;
  - an agent can't see a teammate's personal mailbox.
- Screenshots: `docs/screenshots/phase-9B/`, 47 captures (desktop, mobile and dark):
  - every wizard step and each DNS checker state (missing with MX/SPF conflict, propagating, all
    found);
  - the registrar guide;
  - webmail, thread, approval, composer, spam and scheduled;
  - email in the unified inbox;
  - settings, the paused banner and the admin page.

The screenshot review found and fixed these problems:

- New domains skipped the option step, because the `option` column defaults to `inbox`. The API now
  reports `null` until step 2 is saved, and a test covers it.
- The message iframe cut off its last line. Margins are now contained, and the frame re-measures
  with a ResizeObserver.
- The webmail scrolled sideways on phones (no base grid column). The thread toolbar now wraps under
  the title on phones.
- A scheduled email made its thread sort as "just now". Threads now sort by their last real
  message.

Also fixed along the way:

- The new encrypted columns were added to key rotation (`ENCRYPTED_COLUMNS`).
- A flaky widget-token tamper test sometimes "changed" a character to the same value.
