# Phase 8: Campaigns + Reviews + Content Studio

**Status:** complete, awaiting approval.

## What was built

**Broadcasts** (`src/modules/campaigns/`; D-068)

- A 4-step wizard:
  1. **Audience:** a segment, or quick filters (stage, last seen, lead score).
  2. **Message:**
     - variables with fallbacks (`{{first_name|there}}`, business, city, phone, email, custom fields);
     - a live preview;
     - an SMS character/segment counter;
     - approved WhatsApp templates with their variables;
     - an email subject;
     - **A/B test** with 2 variants and a 10–90 % split.
  3. **Delivery:** send now or schedule, messages per minute (throttle), quiet hours, attribution window.
  4. **Review & send:** who gets it, who is skipped and why, and the **cost estimate** (SMS segments ×
     country rate, WhatsApp marketing fee, email free).
- **Consent is enforced per person, at send time.** Every message goes through `canContact()` (D-064):
  - opted-in on that channel only;
  - not on the do-not-contact list, and hasn't replied STOP;
  - quiet hours in the recipient's time zone defer the message to the morning.
  - Skipped people are kept with a reason.
- **Opt-out:**
  - SMS gets a STOP line (handled by the Phase 5 keywords, which also stops drips);
  - email gets an unsubscribe link in the footer that opens a one-click page (`/u/:token`).
- **Tracking:**
  - links are rewritten to `/r/:token/:n`, so clicks are per person;
  - delivery and read come from provider receipts (`message.status`);
  - replies come from inbound messages.
- **Revenue attribution:** paid orders and bookings by recipients within N days of their message.
- **Report:** funnel, A/B table, revenue, skipped reasons, and recipients with a status filter. Pause,
  resume, cancel and duplicate.

**Drip sequences**

- Triggers: new contact, new lead, tag added, order paid, appointment completed.
- Steps with delays (minutes, hours, days). They stop when the person replies (optional) or opts out.
- Each step is checked against consent and quiet hours like a broadcast.

**Reviews** (`src/modules/reviews/`; D-069)

- **Automatic requests:**
  - after an order is delivered or an appointment is completed, with a delay;
  - sent on the channel the customer used, or SMS or email;
  - at most one per person every 30 days.
  - "Ask customers now" sends to chosen contacts.
- **Review page `/review/:token`:**
  - the same public links (Google, Facebook, Trustpilot) for everyone;
  - an optional private feedback form that sits **alongside** them;
  - no review gating, whatever the rating.
- **Dashboard:**
  - average rating, distribution, requests sent and click-through;
  - review cards with **AI reply drafts** (copy, mark as replied);
  - private feedback marked as private;
  - add reviews from other sites by hand.

**Content Studio** (`src/modules/content/`, `src/adapters/images/`; D-070)

- **Images:**
  - presets (product shot, social post, flyer, ad…), 8 styles, and 1:1 / 4:5 / 9:16 / 16:9;
  - 1–4 at a time.
  - Provider: OpenAI image API with the business's own key, then the platform key (admin switch), then
    demo artwork. The model and sizes are settings.
- **Text on the image is rendered by us with sharp**, not by the image model:
  - bundled Inter / DejaVu Serif fonts, a readable scrim, a sub-line, and the logo from the brand kit;
  - changing the text is free (it reuses the stored base image);
  - variations, and "edit with a prompt" (OpenAI edits).
- **Brand kit:** logo, up to 5 colours, headline font, tone of voice, tagline. Used in prompts, overlays
  and copy.
- **Copy:** captions, hashtags, ad copy, product descriptions, promo messages, blog drafts in **English,
  Nigerian Pidgin, Yoruba, Hausa, Igbo, French, Spanish**. Uses the workspace's AI model, or template
  copy in Demo Mode.
- **Calendar:**
  - month view (list on phones), posts with platform, time, caption, hashtags, image and status;
  - **"Plan this month"** drafts a post for every chosen weekday;
  - export to CSV or .ics.
  - Direct Facebook/Instagram publishing is marked **coming soon**.
- **Gallery:** download, favourites, add text, variations, delete.
- **Link in bio** `/l/:slug`:
  - automatic buttons (WhatsApp, shop, booking, call, chat assistant) when those are set up, plus custom
    links;
  - colour, button style, dark mode;
  - live preview, views and clicks per button;
  - QR code (SVG/PNG).
- **Credits and safety:**
  - images use plan credits (Starter 50 / month…), refunded if the provider fails;
  - prompts are checked (built-in rules, the admin's blocked terms, and OpenAI moderation when a key is
    present);
  - refusals are logged in `content_safety_log`.

## Data model (`20261213000001_campaigns_reviews_content.js`, rolls back cleanly)

- Campaigns: campaigns, campaign_variants, campaign_links, campaign_recipients.
- Drips: drip_sequences, drip_steps, drip_enrollments.
- Reviews: review_requests, reviews.
- Content: content_items, content_safety_log, content_posts, bio_pages.

## Seeds (`src/db/seeds/growth.js`)

- **GreenBasket:**
  - three sent broadcasts with funnels and revenue attributed from real seeded orders, including a
    WhatsApp **A/B test**;
  - one scheduled and one draft;
  - in-store SMS opt-ins;
  - a live welcome drip with people at each step, and a paused re-order drip.
- **Summit Air and Harbor Dental:** review settings, requests after completed appointments (opened,
  clicked), 18 public reviews each with some replies, and private feedback.
- **Adaeze Couture:**
  - brand kit, 6 images with headlines in every format;
  - copy in English, Pidgin and Yoruba;
  - a planned month (Instagram + WhatsApp Status);
  - a link-in-bio page with stats.
- **Iya Bisi's Kitchen:** a link-in-bio page.

## Tested

- `npm run ci` passes: lint, format, **576 Vitest tests** (500 before Phase 8), build, `npm audit` 0
  vulnerabilities.
  - sharp was moved to 0.35.6 for libvips/librsvg advisories.
- `tests/api/campaigns.test.js` (8):
  - personalisation, links, segments;
  - preview with consent exclusions and cost;
  - send → receipts → click redirect → reply → revenue attribution → STOP;
  - email unsubscribe;
  - quiet-hours deferral;
  - validation and editing locks;
  - drips stopping on reply.
- `tests/api/reviews.test.js` (4):
  - settings validation;
  - requests after orders and appointments;
  - the review page has the same links for every rating;
  - private feedback;
  - AI drafts.
- `tests/api/content.test.js` (7):
  - images with overlay, formats, credits, refunds;
  - refusals and logging;
  - re-overlay and variations;
  - copy in each language;
  - brand kit and logo;
  - calendar generation and exports;
  - link-in-bio, QR and click counting.
- Tenant isolation: all new routes in the manifest plus cross-tenant ID checks (**272 tests**).
- **E2E: 30/30** (5 new):
  - an SMS broadcast through the wizard, delivered, with the tracked click and consent verified for
    everyone messaged;
  - private feedback with the public link still shown;
  - an AI review reply;
  - a 9:16 image with a headline, plus a refused prompt;
  - publishing a link-in-bio page.
- **Screenshots:** 55 in `docs/screenshots/phase-8/` (desktop, mobile, dark), 0 console errors. Fixed
  during review:
  - WhatsApp campaign with no tracked link;
  - "Delivered 100 %" next to failed messages (failed sends now count as sent);
  - GreenBasket had no SMS opt-ins (the wizard showed 0 eligible);
  - every planned post began the same way;
  - review and gallery cards stretched to their neighbours' height;
  - gallery actions wrapping;
  - small headlines on wide images;
  - the demo-images note not showing.

## Decisions

D-068 campaigns (consent at send time, tracking, attribution), D-069 reviews without gating, D-070 Content
Studio (our own text rendering, credits, safety).

## Not done / needs you

- **Real images** need an OpenAI key (the business's own, or the platform key with "Allow platform key
  for images" on in Admin → Settings → Content). The model (`gpt-image-1`) and sizes are settings:
  confirm them against OpenAI's current docs when going live.
- **Publishing to Facebook/Instagram** is coming soon (needs Meta app review for
  `instagram_content_publish` / `pages_manage_posts`). Until then: copy captions or export.
- Reviews aren't imported from Google automatically (Google Business Profile API access requires
  approval); owners add them by hand or reply on Google with the AI draft.
- SMS/WhatsApp rate cards in Admin → Settings → Campaigns are estimates; check them against your
  providers' current prices.
