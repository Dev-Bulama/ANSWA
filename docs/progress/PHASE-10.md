# Phase 10: Billing, agency, referrals

**Status:** complete, awaiting approval. Built before Phase 9 at your request (D-075).

## What was built

**Limits at the point of need** (`src/modules/billing/limits.js`, `src/lib/planLimits.js`; D-072)

- **Effective limits** = the plan's limits, plus recurring add-ons (extra seats and phone lines), plus this
  month's credits (top-ups, admin grants).
- Enforced for:
  - AI assistants, seats (agency staff don't count), messaging channels, knowledge pages and files;
  - phone lines, image credits, client workspaces;
  - AI messages on the platform key;
  - voice minutes: when they run out, the AI hands calls to voicemail unless pay-as-you-go is on.
- Any request that hits a limit opens one **upgrade prompt** wherever it happens, with "Add more" and
  "See plans" (the plans page then highlights plans with more of that thing).

**Subscriptions and payments** (`src/modules/billing/`, `src/adapters/billing/`; D-071)

- **Gateways:** the platform's own Paystack, Flutterwave and Stripe accounts, picked by currency (NGN →
  Paystack, then Flutterwave; USD → Stripe, then Paystack) and editable in Admin → Billing.
- **Checkout:** a hosted payment page that also saves the card.
  - Money moves only after a **server-to-server verify**, whether we heard from a signed webhook (each
    event stored once) or from the customer's return.
  - The demo checkout stands in while no gateway is set up.
- **Trials and plan changes:**
  - Paid plans start with a free trial. Choosing a plan during the trial adds the remaining days to the
    first period.
  - **Upgrades** start now with a **credit for unused time**, rounded to whole naira or dollars.
  - **Downgrades** wait for the end of the paid period, with warnings about what will be paused.
- **Coupons:** percentage or fixed amount, for the first payment, N months or forever. Limited to certain
  plans, a maximum number of uses, an expiry date, and once per workspace.
- **Invoices:** numbered (`INV-2026-00042`), with your company and tax details and the customer's billing
  details, and an optional VAT line. Each has:
  - a **PDF**;
  - a **hosted pay page** (the link in emails).
- **Renewals** charge the saved card automatically:
  - **Paystack:** the saved authorization.
  - **Flutterwave:** the card token. The bank may ask the customer to confirm.
  - **Stripe:** an off-session PaymentIntent.
  - When the bank wants the customer, they get a "confirm your payment" email with a link.
- **Failed renewals (dunning):**
  - retries after 1, 3 and 5 days;
  - "payment failed" emails with a Pay now link;
  - after the 7-day grace period, the workspace moves to Free and its data is kept.
- **Reminders:** renewal and trial-ending reminders 3 days ahead.
- **Cancellation:** asks for a reason and feedback, then offers the **retention discount** (STAY30). Taking
  it keeps the plan; otherwise the plan ends at the end of the period. "Keep my plan" undoes it.
- **Add-ons:** extra seats and lines are monthly and prorated when added. Top-ups (1,000 AI messages, 100
  voice minutes, 50 image credits) add to this month. **Pay-as-you-go voice minutes** are billed on the
  renewal.
- **Billing page:** plan and status banners (trial, past due, ending, scheduled change), usage meters,
  add-ons, saved cards (default, remove), invoices with PDF and Pay, billing details for invoices.

**Agency plan and white-label** (`src/modules/agency/`; D-073)

- **The agency:** an Agency-plan workspace manages client workspaces. The agency's owners and admins
  manage every client.
- **Clients:**
  - each has its own plan;
  - the agency pays a **wholesale** share (60 % of list, admin-set), added to its renewal for each active
    client;
  - the agency records its own client prices and sees its **margin**;
  - suspended clients aren't billed;
  - a client's billing page says it's managed by the agency.
- **Client templates:** copy a client's assistants (persona, guardrails, widget) and Q&A to a new client.
- **Agency analytics:** per-client conversations, sales and AI usage.
- **White-label:**
  - a **custom dashboard domain** (CNAME to us, checked by DNS) shows the agency's name, logo and colour
    on login;
  - client widgets lose the "Powered by" badge;
  - client emails carry the agency's name and can go through the **agency's SMTP**, pinned to a public IP
    so it can't reach internal servers.

**Referrals** (`src/modules/referrals/`; D-074)

- **Links:** every user has a link (`/?ref=CODE`, 30-day cookie). Sign-ups through it are attributed.
  Self-referrals and members of the workspace earn nothing.
- **Commission:** 20 % of each paid invoice (before tax) for the first 12 months, held 30 days, then
  available.
- **Payouts:** requested with bank details (encrypted). Admins approve, mark paid or reject (rejected
  money returns to the balance).

**Admin**

- **Billing:** MRR/ARR per currency, paying, trial, past due, churn, revenue by month and gateway, AI cost.
  - **Invoices:** with failures.
  - **Coupons:** create, deactivate, mark as the retention offer.
  - **Payouts.**
  - **Gateways:** encrypted keys, webhook URLs, test connection, plus tax, grace, wholesale %, commission
    and retention settings.
- **Plans editor:** NGN/USD prices, all limits, trial days, highlights, public or hidden.
- **Workspaces:** grant credits. Admin plan changes keep the subscription in step.
- **Dashboard:** now shows MRR.

## Data model (`20261216000001_billing_agency_referrals.js`, rolls back cleanly)

- **Billing:** subscriptions, payment_methods, billing_coupons, coupon_redemptions, invoices,
  billing_payments, billing_events.
- **Add-ons and credits:** workspace_addons, credit_grants.
- **Referrals:** referrals, referral_commissions, payouts.
- **Agency columns:** billing workspace, domain status and token, encrypted SMTP, hide-branding.

## Seeds (`src/db/seeds/billing.js`)

- **Paying showcase businesses:**
  - months of paid invoices, saved demo cards;
  - GreenBasket on Pro with 2 extra seats, a top-up and pay-as-you-go;
  - Summit on a yearly plan;
  - Harbor with a retention discount.
- **Skyline Digital Agency:** its own Agency workspace managing Adaeze Couture and Prime Realty, with
  white-label branding and a pending domain.
- **Organic sign-ups:** on Free, on trial, active, past due (declined card, retry scheduled) and canceling.
- **Coupons:** LAUNCH20, STAY30 (retention), NAIJA5K.
- **Referrals:** Bisi referred two businesses; one pays, with commissions and a paid payout.

## Tested

- `npm run ci` passes: lint, format, **613 Vitest tests** (576 before), build, `npm audit` 0
  vulnerabilities. `ws` was updated to 8.23.1 for a new advisory.
- `tests/api/billing.test.js` (10):
  - trials and effective limits, including the channel limit prompt;
  - checkout from a trial with the demo gateway: kept trial days, saved card, receipt, PDF, hosted page;
  - upgrade proration and paying with the saved card;
  - scheduled downgrade, and renewal on the new plan;
  - dunning retries, then grace, then Free;
  - coupons once per workspace, the retention offer, cancel and resume;
  - prorated add-ons, top-ups, and voice overage on renewal;
  - **Paystack:** initialize, forged versus signed webhook, verify, saved authorization, renewal charge,
    duplicate event ignored;
  - **Stripe:** checkout, return verify, off-session `authentication_required` giving past due and an
    email;
  - isolation;
  - admin overview, plan edit, coupons, credits, payouts and permissions.
- `tests/api/agency.test.js` (4):
  - Agency plan only;
  - clients, template copy, wholesale lines on renewal, another agency blocked;
  - verified domain branding, widget badge, email name, private SMTP refused;
  - referral cookie, attribution, commission, hold, payout.
- Tenant isolation: all new routes covered, including invoices, cards and clients (**295 tests**).
- **E2E: 35/35** (5 new):
  - upgrade through checkout;
  - limit prompt to the plans page;
  - retention offer;
  - agency adds a client;
  - admin creates a coupon.
- **Screenshots:** 43 in `docs/screenshots/phase-10/` (desktop, mobile, dark), 0 console errors. Fixed
  during review:
  - credit amounts with kobo;
  - a dialog footer clipping its buttons;
  - plan feature wording ("1 team seats");
  - "Renews on" shown for a past-due plan;
  - the Agency card squeezed on phones;
  - a referral balance showing paid money without a payout.

## Decisions

- D-071: platform billing with saved cards.
- D-072: effective limits and top-ups that last for the month.
- D-073: agency wholesale billing and white-label.
- D-074: referrals.
- D-075: Phases 10 and 12 before 9.

## Not done / needs you

- **Paystack's saved-card renewal call is unverified against Paystack's docs.**
  - Their docs site blocks automated reading, and attaching their public API spec repository was refused
    in this session.
  - The calls follow Paystack's long-standing API: `charge_authorization`, plus `authorization` in
    verify. They are marked in `src/adapters/billing/index.js`.
  - Please let me check them against the live docs (or a test key) before launch.
  - Flutterwave and Stripe were built from their current docs.
- **Real money needs keys:** add the gateways' secret keys and webhook URLs in Admin → Billing →
  Gateways, then run one test-mode payment per gateway.
- **Flutterwave renewals:** they need the customer to confirm by default (3-D Secure). Ask Flutterwave to
  enable "NOAUTH" tokenized charges for fully automatic renewals.
- **Agency custom domains** also need HTTPS on your host for each domain (covered in the deployment guide,
  Phase 12).
- **Payouts are paid by you** (bank transfer). Automatic payouts through Paystack Transfers could come
  later.
