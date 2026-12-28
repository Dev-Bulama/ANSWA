# Admin guide

For the platform owner and staff. Admin lives at `https://<your app address>/app/admin`. Staff accounts
need two-factor authentication. Deployment and server tasks are in `DEPLOY.md`.

## Staff roles

| Role    | Can                                                                          |
| ------- | ---------------------------------------------------------------------------- |
| Owner   | Everything, including secrets (API keys), staff, backups and system settings |
| Admin   | Users, workspaces, plans, settings, flags, jobs, content, billing            |
| Finance | Read users and workspaces; billing (invoices, coupons, payouts, credits)     |
| Support | Read users and workspaces, impersonate (logged, with a banner), logs, jobs   |

Every sensitive action (logins, plan changes, impersonation, secrets, billing, exports, backups) is in
**Logs → Audit log**.

## Daily: Dashboard and Billing

- **Dashboard:** users, active workspaces, sign-ups, MRR, emails, errors, dead jobs, AI spend.
- **Billing → Overview:** MRR/ARR per currency, paying workspaces, trials, payment problems, churn,
  revenue by month and gateway, AI cost.
- **Billing → Invoices:** filter open ones; failing invoices show the gateway's reason. Customers are
  retried automatically (1, 3 and 5 days) and moved to Free after the grace period.

## System email reaching the inbox

If people say confirmation or password emails don't arrive or land in spam: **Settings → Email → Inbox check**.
It checks the From address's domain for SPF, DKIM and DMARC and says which record to copy from your email
provider. Fix every red line, wait up to an hour, check again. **Logs → Emails** shows whether a message was
sent or failed. While someone waits, **Users → open them → Mark email confirmed** unblocks them.

## Bank transfers and manual payments

- **Billing → Bank transfers → Your bank accounts:** turn on transfers for platform invoices, add the
  accounts (per currency) and instructions, and how many days a pending claim holds off the downgrade.
  Workspaces then see **Pay by transfer** on their invoices and the invoice page.
- When a workspace says it has paid you're notified. Check your bank statement, then **Confirm** (the
  invoice is paid and the plan applied) or **Not received** with a reason (the owner is told).
- **Billing → Invoices → Record payment:** for money received any other way (transfer, cash, cheque, POS,
  mobile money, other). Enter the method, date and a reference; it's marked paid and logged in the audit log.

## Users and workspaces

- **Users:** search, suspend or ban, impersonate to help someone (they see a banner; it's logged).
  Login history is in **Logs → Logins**.
- **Workspaces:** search; change plan (comps keep the subscription in step), extend a trial, **grant
  credits** (AI messages, voice minutes, image credits for this month), per-workspace feature and AI-key
  overrides, suspend, delete.

## Plans and pricing

**Plans** → Edit: NGN and USD monthly / yearly prices, every limit (empty = unlimited), trial days,
highlights shown on pricing pages, public or hidden. New prices apply to new subscriptions and the next
renewal of existing ones.

**Billing → Coupons:** percentage off, for the first payment, several months or forever. Turn one into
the **retention offer** (Gateways & settings → Retention coupon code) shown when someone cancels.

**Billing → Gateways & settings:**

- Paystack, Flutterwave and Stripe secret keys (encrypted), webhook secrets, **Test connection**, and
  the webhook URL to paste in each gateway.
- Tax name and rate (e.g. VAT 7.5 %) and your tax ID for invoices, invoice prefix, grace period, agency
  wholesale percentage, referral commission.
- Without a gateway, workspaces see a demo checkout (no real money).

## SMS through the platform (D-127)

**Messaging → SMS through us** lets businesses turn on SMS with one click, on your Termii account:

- Create a Termii account for the platform, complete its verification and fund the wallet (every
  business's texts are paid from it).
- Request a sender name in Termii and wait for approval, then save the **API key** and the **platform
  sender name** here and click **Test connection**.
- Choose the route (Generic, or DND to reach Do-Not-Disturb numbers), and whether businesses may request
  their own sender name (we submit it to Termii for them and switch to it once approved; checked every
  30 minutes).
- Set **SMS through us / mo** on each plan (Admin → Plans) and price plans above your Termii cost. Empty
  uses the cap on this page; 0 means not included. Texts stop at the allowance and owners are notified.
- Replies from customers can't reach an alphanumeric sender name: platform SMS is for outbound texts
  (missed-call text-back, reminders, order updates, campaigns). Businesses that need two-way SMS connect
  their own provider.
- **Test mode** (Demo Mode only) simulates Termii so you can try the flow first.
- **SMS credit packs** (D-156): businesses buy prepaid SMS credits when their plan's monthly SMS run out
  (paid like any invoice: card or bank transfer through your billing gateways). 1 credit = one 160-character
  SMS; credits never expire. Set the packs and their ₦/$ prices on this page; give credits to a business in
  **Workspaces → Grant credits → SMS credits**. Keep enough money in the Termii wallet for credits sold.

## Billing reminders and AI calls

**Billing → Reminders & calls:**

- Set up the platform WhatsApp number (Meta phone number ID and access token) and an SMS provider
  (Termii, Africa's Talking or Twilio), then **Test SMS** / **Test WhatsApp**.
- Create the WhatsApp templates listed on the page (Utility category, variables in the order shown).
- AI calls use a platform phone number from your Telnyx, Signals or Twilio account (keys in Admin →
  Voice). Also set the most calls per problem and quiet hours.
- The log shows every message and call, with call summaries and transcripts, call-back requests (follow
  these up) and this month's estimated spend.
- Without senders, Demo Mode simulates everything; with Demo Mode off and nothing set up, owners get
  email and in-app alerts only.
- The same phone line places **payment calls** for businesses that turn them on (Settings → Payments →
  Payment alerts). Switch **Let businesses get a call when a customer pays** off to disable them
  platform-wide. They appear in the log as "Customer payment". Calls go round the business's team
  until someone presses 1; set the pause between rounds and the most calls per payment on the same
  page (each call costs a voice minute). Optional WhatsApp template
  `billing_payment_received` (variables: workspace, customer, amount, what, url); without it the
  details go by SMS.
- **Owner alerts** (same page, D-131): the owner gets a text when a monthly allowance (platform AI
  messages, voice minutes, Nigerian line minutes, platform SMS) reaches **Warn at** (90%) and when it is
  used up; when a connection breaks (their own AI key rejected or out of credit, a WhatsApp/SMS
  connection rejected, their own Voicebip key rejected or balance below **Voicebip low balance**,
  checked every 6 hours). If it's still used up or broken after **Call if still not fixed after**
  (2 h), one short call. A customer who asked for a person and got no reply within **Customer waiting:
  call after** (10 min, inside the assistant's business hours) gets the owner a call that reads the
  question. Never in quiet hours, one call per problem, at most **Most calls a day per business**.
  On the call the owner presses 1 to get the fix link by text. Templates: `owner_usage_warning`,
  `owner_usage_exhausted`, `owner_connection_broken`, `owner_customer_waiting`, `owner_fix_link`.

## Referral payouts

**Billing → Payouts:** partners request payouts once their commissions are past the hold period. Check
the bank details, pay by transfer, then **Mark paid** (or **Reject** to return the money to their
balance).

## AI

**AI:** platform OpenAI / Anthropic / Voyage keys, which plans may use the platform key, monthly message
quotas and spend caps, default models and model names, moderation, usage by workspace. Workspaces on
plans without the platform key bring their own key.

## Platform-key trial

**Settings → Platform keys.** Turn on "Limit the platform keys to a trial" to give businesses that don't pay
for a plan N days (default 7) on your AI keys: AI replies, knowledge base, Content Studio images and AI
calls. Days count from sign-up, or from the moment you turn it on for businesses that already exist.

- Owners and admins are told a few days before the end (default 2) and when it ends: in the app, by email,
  and by WhatsApp/SMS if billing alerts are set up and their phone is verified. The notices point them to
  Settings → AI keys, the plans page, and your support email/WhatsApp from Branding.
- After the trial, businesses use their own key, or a paid plan whose AI plan rules allow the platform key
  (unchanged). Own keys always come first.
- **One business:** Workspaces → open it → Platform-key trial: Add 7 / 30 days, End now, or back to the
  platform default. "Platform key override → Always allow" skips the trial entirely.
- SMS, WhatsApp and phone lines are not part of the trial: businesses connect their own WhatsApp/SMS
  provider, and phone lines are included in the plan.

## Messaging and voice

- **Messaging:** WhatsApp through Meta (Embedded Signup: app ID, secret, system user token,
  configuration ID, verify token) or 360dialog (partner key); SMS providers allowed; fee rates; opt-out
  keywords. The checklist shows what's missing.
- **Gupshup partner (WhatsApp "enter your number"):** Messaging → Gupshup partner. Choose the mode
  (off / platform setup / own keys / both), add the Partner Portal login email and client secret (optional:
  partner ID, Universal Token, legacy Partner App Token), set the monthly messages per business, then
  **Test connection** and Save. Businesses then just type their WhatsApp number and verify it in Gupshup's
  signup window. Messages are billed to your partner wallet: raise or lower one business's limit in
  Workspaces → open it → WhatsApp. **Test mode** (Demo Mode only) simulates Gupshup so you can try it
  before your partner account is approved: turn it off before going live.
- **Facebook & Instagram (Pages):** uses the same Meta app (app ID + app secret). In the app dashboard
  add the Facebook Login (or Facebook Login for Business) product and, under Webhooks, subscribe the
  **Page** object to `messages`, `messaging_postbacks`, `feed` (and `leadgen`), and the **Instagram**
  object to `messages` and `comments`, with the same callback URL (`/webhooks/meta`). Request Advanced
  Access in App Review for `pages_show_list`, `pages_manage_metadata`, `pages_messaging`,
  `pages_read_engagement`, `pages_manage_posts`, `pages_manage_engagement`, `instagram_basic`,
  `instagram_manage_messages`, `instagram_content_publish` and `instagram_manage_comments` (until then
  only people with a role on the app can connect). Optional: a Facebook Login for Business
  configuration with those permissions; paste its ID in **Pages configuration ID**. The checklist on the
  Messaging page repeats these steps.
- **HubSpot (Settings → Integrations):** in a HubSpot developer account create an app that uses OAuth,
  add the redirect URL `<APP_URL>/oauth/hubspot` and the scopes `oauth`, `crm.objects.contacts.read` and
  `crm.objects.contacts.write`, then paste the client ID and client secret. Businesses then connect in
  one click from Integrations. The API version (default `2026-09`) and sync interval (minutes) are on the
  same tab. Until this is set, businesses can only try the demo account (in Demo Mode).
- **Voice:** Telnyx, Signals, Voicebip (and Twilio) keys, the default provider and country rules (e.g. Nigeria →
  Signals or Voicebip), **Test connection**, the realtime voice engine and gateway status.
- **Voicebip:** paste the API key and click **Test connection**: it shows the balance and creates and
  saves the webhook signing secret if the field is empty. Choose geographic or mobile virtual numbers, and
  whether businesses may connect their own Voicebip account (their bill, no plan limits). Platform
  Voicebip lines count against each plan's phone lines and voice minutes. Voicebip has no call recording.
- **Voicebip live test:** after **Test connection**, click **Check webhook** (it must say HTTPS and
  "signed correctly"). Set the Nigeria country rule to Voicebip, get a line for a test business, call it,
  ask a question and ask for a person. Watch **Live test** on the card: replies over 2,000 ms feel like
  silence, so keep the bot on the fast model.
- **Nigerian line minutes (Admin → Plans):** each plan can give Nigerian lines their own monthly
  minutes (defaults 150 / 400 / 1,000 for Growth / Pro / Agency), because those minutes cost more. Empty
  means they share the plan's voice minutes. Pay-as-you-go above it is billed at
  `billing.overage.voiceMinuteNg` (default ₦100/min).
- **Call cost guards (Voice page):** maximum call length, calls per caller per hour (more are dropped
  unanswered), maximum reply length, and an optional cheaper model for phone calls. They apply to every
  provider. Businesses can also block numbers in AI Receptionist → Settings.

## Website Toolkit

**Settings → Website Toolkit:**

- crawler user agent;
- pages per audit and links checked per audit;
- pause between pages;
- minimum gap between manual audits and scans;
- re-check delay before a monitor is marked down;
- RDAP endpoint.

Add Google API keys (Google Cloud Console → enable "PageSpeed Insights API" and "Safe Browsing API" →
Credentials → API key). Keys are stored encrypted. Without keys, Demo Mode shows sample speed data
and a sample blacklist check, and production skips both checks. If Google moves an endpoint, change
it here; no redeploy needed.

Plan limits: `monitors` (widget health monitors don't count) and `scan_interval_min`, the shortest
check interval.

**AI visibility** (D-135): questions per check (each is one short AI answer, metered to the business)
and checks per business every 30 days (0 turns it off).

## Google Business Profile (D-134)

**Settings → Integrations → Google (Calendar and Business Profile):** one Google OAuth client serves both.

1. Google Cloud console → create an OAuth client (Web application). Add both redirect URIs shown on the
   card (`/oauth/google/calendar` and `/oauth/google/business`).
2. Enable "My Business Account Management API", "My Business Business Information API" and
   "Google My Business API" (reviews, replies and posts).
3. Request Business Profile API access with Google's access form (the project starts with zero quota).
4. Paste the client ID and secret, keep **Business Profile** on, and set how often reviews are checked.

Without a client, Demo Mode lets businesses try it with a sample location and reviews.

## Monthly earnings report (D-136)

Sent on the 1st (09:00 business time) by email and a short text to owners with a verified phone. The text
uses the billing reminder senders; for WhatsApp, approve a template `billing_monthly_report` (variables:
workspace, month, summary, url) or map it under Reminders & calls. The platform setting `analytics.earnings` sets the
minutes counted per AI reply and per answered call for "hours saved".

## Business Email

**Admin → Business Email.**

- **Providers.** Pick one sending provider (Resend, Amazon SES, Brevo, Mailgun or Postmark) and one
  receiving provider (Resend, Mailgun or Postmark). "Mock" is Demo Mode. Add each provider's keys
  (stored encrypted) and click **Test connection**.
  - New domains use the current choice; existing domains keep the provider they were set up with.
  - Register the webhook URL shown under each provider in that provider's dashboard
    (also listed in `DEPLOY.md` §10).
  - Set a **DMARC report address** if you want aggregate reports.
- **Deliverability and abuse protection.**
  - Warm-up steps (emails a day for a new domain's first days).
  - The hourly share of the daily limit.
  - Bounce and complaint rates that pause a domain, and the minimum emails before judging.
  - Volume spikes, outgoing and incoming spam scores.
  - Attachment size and the auto-reply interval.
- **Review queue.** Domains paused by abuse protection, with 7-day sent / bounced / spam numbers.
  - **Clear** resumes sending.
  - **Suspend** keeps it stopped.
  - Both notify the business, with your note.
  - Paused domains can still receive mail.
- **Mailbox reseller waitlist.** Businesses that want mailboxes billed through you. Reselling is
  "Coming soon" until partner agreements are in place (D-095).

Plan limits: `email_domains`, `email_addresses`, `emails_per_day`, `email_storage_mb`.

Switched off by default (Settings → Business Email):

- Domain Connect: needs your service template to be approved by each DNS provider.
- IMAP connect.

## Growth Agent

**Admin → Growth Agent** (D-100):

- **Pause all agents** stops every workspace's discovery and sending at once.
- **House workspace**: the workspace that markets this platform. Set up Business Email there (ideally on a
  separate outreach domain), then open its Growth Agent page from the admin card.
- Limits: emails a day per agent, minimum fit score, businesses per search and how often to search.
- **AI opener** (D-135): when on, each qualified prospect costs one short AI question ("best salon in
  Ikeja?"); if they're not named, the first email says so and who is.
  Workspace limits come from the plan: **Admin → Plans → Edit → Growth Agent** sets new prospects a
  month and agent emails a day, with separate numbers for yearly subscribers (empty = same as monthly;
  0 = not included). Every paid plan includes it by default (D-123).
- Sources: add a **Google Places API key** (Google Cloud console → enable "Places API (New)" → Credentials →
  API key, restricted to that API) for the most reliable results; Google bills after its monthly free usage.
  OpenStreetMap is free and needs no key: it tops Google up and is the fallback, but its public servers are
  often busy or limit shared-hosting IPs. A Brave Search API key adds more results.
- Countries we never cold-email: two-letter codes, prefilled with places that require prior consent.
- The agents table shows each workspace's numbers. **Pause** stops one agent until staff lift it.
- Bounce messages and automatic replies are recognised without AI (D-132): they never reach the inbox,
  bounced addresses are suppressed, and the agent retries a same-business address (website or auto-reply).
- In the house workspace the agent sells the platform itself (D-108): with "Plans and prices" left empty it
  quotes your public plans; a prospect who clicks and then signs up (even with another email) shows as
  **Signed up** and gets "go live / choose a plan" follow-ups; their first paid invoice makes them a **Customer**.
  Point the agent's link at `/app/register` (or a landing page that links there).

## Review leads

**Admin → Review leads** (D-187) finds businesses on Google with a low rating so the team can offer help.

1. Type a kind of business and a place (for example "hotels in Abuja"), pick the highest rating to keep
   (3.9★ by default) and the fewest reviews, then click **Search Google**. Each search is one Places request
   and needs the Places key (Admin → Growth Agent); without it you get demo listings.
2. Each business shows its rating, its unhappy reviews, website, phone and the email published on its website
   (found a few seconds after the search; **Look for email again** retries).
3. **Email them** opens a drafted email about their reviews. Edit it, keep `{{link}}` (the tracked link), and
   send. It goes from the house workspace's Growth Agent address, which then follows up and handles replies.
4. **Skip** hides a business; the **Emailed** tab lists who has been contacted.

## Content and communication

- **Email templates:** edit any system email (verification, receipts, billing reminders…).
- **Settings → Marketing:** homepage headline, announcement banner, demo assistant.
- **Settings → Maintenance & site → Site chat:** a chat bubble on your public pages. Pick one of your own
  bots (tip: make a workspace for your company and train a bot on your pricing and FAQs), or paste the
  embed code from a chat provider such as Tawk.to or Crisp. The hosts in the code are allowed
  automatically; if the bubble doesn't appear, open the browser console, and add any blocked host under
  "Extra domains". Shops, checkouts, bookings and other business pages never show it.
- **Settings → Maintenance & site → Spoken introduction:** the homepage reads a short introduction
  aloud with the visitor's own browser voice (free). Switch it off, stop it starting by itself, change
  the words, language or speed, and click **Preview voice**. Browsers only allow sound after the
  visitor's first tap or click, so that is when it starts; visitors can also press **Voice off**.
- **Feature flags:** turn modules on or off, or show them as "Coming soon".
- **Contact messages:** the website contact form.

## Support & help

**Support & help** in the admin menu:

- **AI answers tickets first** (D-117, on by default; Guides & videos tab): the support assistant
  replies to every new ticket. Only tickets it can't solve reach the team:
  it didn't know or wasn't sure, the customer asked for a person or pressed **Talk to a person**, sounded
  upset, the assistant already answered **N** times (setting, default 3), or it's a feature request. Those
  are **assigned** to the least busy support/admin staff member (in-app alert) and emailed to the support
  address, with the reason shown on the ticket. Replying yourself takes a ticket over from the AI. Filter
  **Needs a person** to see your queue, **AI is handling** to watch its answers. The assistant is built in (D-118):
  it trains itself on all the help guides (in a hidden system workspace, using the platform AI key) and
  re-trains when they change, so nothing needs setting up. To use one of your own bots instead, pick it
  under **Settings → Maintenance & site → Site chat**.
- **Tickets:** customers open them from Help in their dashboard. "Needs reply" ones are at the top. Reply
  (the customer gets an email and sees it under Help), reply and mark solved, or reopen. Urgent tickets
  are flagged.
- **Guides & videos:** paste a YouTube, Vimeo or .mp4 link next to any guide to show a video at its top
  (dashboard and the public `/guide` pages). Set the **support email** that receives new tickets (empty:
  every staff member), or turn tickets off.
- **Domains & Hosting** has its own page: see the next section.

Tip: the built-in assistant also answers under **Help → Ask a question**. For more than the guides
(pricing, policies), train a bot on your own product (a workspace for your company) and pick it under
**Settings → Maintenance & site → Site chat**: it then answers both chat and tickets.

## Domains & Hosting (ResellerClub)

Businesses buy domains and hosting from their dashboard and **pay you** (card or bank transfer, as a normal
invoice). The platform then buys the domain from your **prepaid ResellerClub balance** automatically. You
keep the difference between your selling price and ResellerClub's cost. Open **Admin → Domains & Hosting**;
the Setup tab has the same steps with ticks as you complete them.

1. **Create a free reseller account** at resellerclub.com (choose the region closest to your customers).
2. **Top up your balance** (Billing → Add Funds). Purchases are taken from this balance.
3. **Copy your Reseller ID and API key** (Settings → API) into the Setup tab. Choose **ResellerClub**.
4. **Allow this server's IP address** on the same ResellerClub API page (Hostinger: hPanel → your site →
   server IP). Calls from other addresses are refused.
5. **Paste your nameservers** (at least two, e.g. `dns1.xxxx.com`). New domains use them, which lets the
   platform add DNS and email records for customers.
6. **Hosting plan IDs** (only if you sell hosting): Products → Single Domain Linux Hosting in ResellerClub;
   put each plan ID on the **Prices** tab. Switch hosting off if you only sell domains.
7. **Test in sandbox**: keep "Use the test server" on, save, press **Test**: you should see the test balance.
8. **Set prices** per ending (.com, .com.ng …) in Naira and Dollars on the **Prices** tab, above ResellerClub's
   cost.
9. **Go live**: turn off the test server, save, test again, then switch on **Open sales**. Every dashboard's
   Domains & Hosting page changes from the waiting list to search-and-buy, the "Soon" badge disappears and
   `/features/domains-hosting` appears on the website.

**When your balance runs low** a paid order waits ("Waiting for balance"), you get an urgent notification, and
it retries every 15 minutes. After you top up, open the **Orders** tab and press **I've topped up: retry now**.
Orders that fail for another reason (for example the IP not allowed) show the registrar's message and a
**Retry** button. Renewal invoices go out 30 days before expiry (change it on the Setup tab); with a saved
card they are charged automatically.

## System health

**System:**

- version, uptime, memory;
- database and storage size;
- cron tasks and their last run (if these stop, check the cron job in DEPLOY.md §8);
- job queue;
- WebSocket and voice gateway status;
- Demo Mode status;
- **Backups:** the daily backup list, **Back up now**, **Download** (owner only). Keep a copy off the
  server.

**Jobs:** retry or delete failed background jobs. **Logs:** audit, errors, emails, logins.

## Security routines

- Keep `npm audit` clean when updating (`npm run ci` checks it).
- Rotate the encryption key if you suspect it leaked (DEPLOY.md §12).
- Review staff accounts and the audit log monthly.
- Keep `LOG_MASK_PII` on and keep backups somewhere safe: they contain customer data.
