# Addendum: billing reminders by WhatsApp/SMS and AI billing calls

**Status:** complete, awaiting approval (D-079).

## What owners get

- **Settings → Notifications → Billing alerts on your phone** (owners only): verify a mobile number with a
  6-digit code, then switch WhatsApp, SMS and AI calls on or off.
- **Messages** (WhatsApp first, SMS otherwise), once per problem:
  - trial ending soon, and renewal coming up (3 days before);
  - payment failed (first failure), or the bank needs confirmation;
  - the day before the plan moves to Free;
  - the trial's last day;
  - moved to Free.
- **In-app notifications** for trial-ending and renewal reminders, the grace period's last day and the
  trial's last day (in addition to the existing email).
- **AI calls** for urgent moments: the first failed payment, the day before the grace period ends, and
  the trial's last day.
  - The assistant explains the problem and offers to text the pay link (WhatsApp or SMS).
  - It answers simple questions: amount, why it failed, changing card or bank transfer, deadline, what
    happens next, cancelling, who's calling.
  - It notes call-back requests (refunds, "call me later") for your team.
  - "Stop calling" turns calls off for that owner.
  - If nobody answers or it reaches voicemail, a text goes instead.
- **Safeguards:**
  - the owner's verified number only;
  - their own switches;
  - quiet hours in the workspace's time zone (20:00–08:00; alerts wait until morning and are dropped if
    paid meanwhile);
  - at most 2 calls per billing problem;
  - Admin master switches.
  - It never asks for card details.

## What you get (Admin → Billing → Reminders & calls)

- Sender setup:
  - WhatsApp: Meta phone number ID and token;
  - SMS: Termii, Africa's Talking or Twilio;
  - calls: provider, platform number, Telnyx app ID, max calls, quiet hours;
  - cost rates for estimates;
  - test buttons.
- The list of WhatsApp templates to create, with their variables.
- This month's counts and estimated spend per channel, call-backs requested, and a log of every message
  and call with summaries and transcripts.

## Tests

- `tests/api/billing-outreach.test.js`:
  - phone verification;
  - unverified numbers get nothing;
  - WhatsApp template parameters;
  - SMS fallback and once-per-problem;
  - a failed renewal → text + call;
  - the call turn by turn (question, send link, goodbye), cost and summary;
  - the grace-ending second call;
  - no-answer → text;
  - the 2-call cap;
  - "stop calling", opt-out, and quiet-hours times;
  - the admin log and test send.
- `e2e/billing-alerts.spec.js`: the owner verifies a number and turns calls off.
- `npm run ci`: 628 tests pass, 0 vulnerabilities. Full E2E: 36 pass on a fresh seed.

## Screenshots

`docs/screenshots/phase-12b/`: the owner's card (new, code sent, verified, on desktop, mobile and dark)
and the Admin page (desktop with an open transcript, mobile, dark).

## What you need to supply for real messages and calls

1. A **platform WhatsApp number** on Meta's WhatsApp Cloud API, with a system user access token. Create
   the listed templates and wait for approval.
2. An **SMS sender**: a Termii API key with an approved sender ID (or Africa's Talking / Twilio).
3. A **platform phone number** on Telnyx or Signals (keys in Admin → Voice), plus the Telnyx TeXML
   application ID.

Until then, Demo Mode simulates everything, and with Demo Mode off owners get email and in-app alerts.
