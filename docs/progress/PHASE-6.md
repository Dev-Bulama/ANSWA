# Phase 6: Commerce + Bookings + Payments

**Status:** complete, awaiting approval.

## What was built

**Catalogue** (`src/modules/commerce/catalog.js`, `import.js`)

- Products: options with variants (own price, stock and SKU), photos, categories, compare-at price, details
  ("Bedrooms: 3"), draft/active/archived.
- Kinds: physical, digital, service, or listing (for property).
- Stock tracking is optional per product. Sold-out items offer "Notify me".
- **Import:**
  - CSV with column auto-mapping and a preview;
  - **from a website**: Shopify's public `/products.json`, WooCommerce's Store API, or schema.org Product
    JSON-LD on the page and linked product pages. Fetching is SSRF-safe.
- **The assistant's "Products & prices" knowledge source is kept in sync with the catalogue** (D-061), so
  chat answers quote today's prices.

**Selling** (`cart.js`, `orders.js`, `jobs.js`, `chat.js`)

- **In-chat cart and checkout on every channel** (D-060):
  - shopping questions get an AI answer plus product cards (widget) or a numbered list with buttons
    (WhatsApp/Telegram, or "Reply 1…" on SMS);
  - Add to cart, choose an option, view cart, checkout;
  - checkout sends a secure link to choose delivery or pickup and pay.
- **Hosted shop** `/s/:slug`, **checkout** `/s/:slug/checkout/:cart`, **order status page** `/o/:token`
  with a PDF receipt or invoice.
- **Discount codes** (percentage, amount off, free delivery; minimum order, use limits, expiry).
- **Delivery areas** with fees, "free over" thresholds and delivery times. Pickup with address and note.
  Optional pay on delivery. Minimum order.
- **Orders:**
  - stock is reserved at checkout and put back on cancel;
  - per-workspace numbers (#1001…);
  - status flow with validated transitions;
  - each step messages the customer in their chat (and by email) and is logged on a timeline;
  - phone/walk-in orders from the dashboard, optionally sending a payment link into the conversation;
  - the team is notified (new order, paid).
- **"Where is my order?"** answers from the customer's real orders, with a tracking link.
- **Abandoned-inquiry follow-ups:** one polite message N hours after someone asks about a product or fills
  a cart and goes quiet, within channel rules.
- **Restock alerts:** customers who tapped "Notify me" are messaged when stock returns.

**Payments** (`src/adapters/payments/*`, `src/modules/payments/*`; D-059)

- The business connects **its own** Paystack, Flutterwave or Stripe secret key in Settings → Payments.
  The key is checked live, then encrypted. Test or live mode is detected.
- **Stripe's webhook is created automatically**. Paystack and Flutterwave show the exact URL (and the
  Flutterwave secret hash) to paste.
- Webhooks are verified (Paystack HMAC-SHA512; Flutterwave `verif-hash`, or an HMAC in
  `flutterwave-signature`; Stripe `t`/`v1` with a 5-minute tolerance) and stored once.
- **Every success is re-verified with the provider's API**, and the amount and currency must match before
  money is trusted.
- **Demo gateway** (`/pay/demo/:ref`) until a business connects a provider.

**Bookings** (`src/modules/bookings/*`)

- **Setup:**
  - services with duration, buffer, price and deposit;
  - staff with their own weekly hours (or the business's), colours, and the services they do;
  - holidays and days off;
  - rules: slot step, minimum notice, how far ahead, the cancel/move window, reminders.
- **Availability engine:** timezone-correct, including DST. It subtracts holidays, time off, bookings plus
  buffers, unpaid holds and busy calendar time. "Anyone" assigns the least-busy free person.
- **Booking:**
  - in chat: services → next 3 free times as buttons → booked (or a deposit link);
  - on the **hosted booking page** `/book/:slug`;
  - by the team from the dashboard.
- **Deposits:** the slot is held while the deposit is paid. Unpaid holds are released automatically.
- **Confirmations, reminders and links:**
  - a confirmation goes out in chat and by email;
  - **reminders 24 h and 2 h before**, each sent once;
  - the customer's **manage link** `/b/:token` offers an ICS invite, rescheduling and cancelling within
    the allowed window;
  - "cancel my appointment" in chat asks for confirmation first.
- **Outcomes and waitlist:** no-show and completed outcomes. The **waitlist** is notified when a slot frees
  up on their day.
- **Google Calendar two-way sync:**
  - OAuth per staff member;
  - busy time blocks slots;
  - bookings become events;
  - events moved or deleted in Google move or cancel the booking (every 15 minutes).
  - A demo calendar is available in Demo Mode.

**Dashboard:**

- Orders & Products: orders list and detail, products and editor, import, discounts, delivery & shop.
- Settings → Payments.
- Bookings: week calendar, booking detail with actions, services, team & hours with days off and calendar
  connections, settings with business hours.

**Earlier addendum (approved together):** WhatsApp without waiting for Meta.

- Gupshup provider and 360dialog one-click onboarding.
- An admin-chosen recommended provider.
- `docs/guides/WHATSAPP_PROVIDERS.md`.

## Data model (`20261207000001_commerce_bookings.js`, rolls back cleanly)

- Catalogue: product_categories, products (FULLTEXT), product_variants.
- Selling: coupons, delivery_zones, carts, orders, order_items, order_events, restock_requests,
  product_inquiries.
- Payments: payment_accounts, payments, payment_events.
- Bookings: staff, services, service_staff, time_off, bookings, waitlist, calendar_connections,
  calendar_busy.
- Money is BIGINT minor units plus currency throughout.

## Seeds

- **Six businesses** with realistic catalogues:
  - Iya Bisi's menu with a party-size option and a sold-out soup;
  - GreenBasket groceries with stock and a ripe/unripe option;
  - Adaeze's dresses in sizes and colours;
  - Prime Realty's listings with bedrooms and title;
  - Summit's filters and memberships;
  - Harbor's whitening kit.
- **89 orders** over 3 weeks, in every state, with payments and timelines.
- Delivery areas and discount codes.
- **111 bookings:** past (completed, no-show, cancelled), upcoming, and awaiting deposit.
- Staff with colours (the hygienist works part-time), services with deposits, a holiday, a day off, a
  waitlist entry, and customers waiting for restocks.

## Tested

- `npm run ci` passes:
  - lint and format;
  - **456 Vitest tests** (381 before);
  - build (widget 12.4 KB gzipped);
  - `npm audit`: 0 vulnerabilities.
- `tests/unit/commerce.test.js` (8):
  - Paystack, Flutterwave and Stripe signatures (including replay, rotated secrets and both Flutterwave
    headers) and event parsing;
  - CSV mapping and row errors;
  - JSON-LD with @graph, ItemList and AggregateOffer;
  - DST-safe time conversion;
  - an escaped, folded ICS file;
  - money parsing.
- `tests/api/commerce.test.js` (7):
  - products with variants and permissions;
  - CSV and Shopify import with duplicate skipping;
  - shop checkout (zone required, coupon, stock reserved and enforced, demo payment, receipt email,
    notifications, contact becomes a customer, PDF);
  - order status flow with customer messages and a stock refund on cancel;
  - **Paystack** (bad signature 401, API re-verification, duplicate events ignored, mismatched amount
    refused);
  - **Stripe** (automatic webhook, signed event, cleanup on disconnect);
  - **chat selling** (cards, cart, checkout link, restock alert job, "where is my order", follow-up only
    once).
- `tests/api/bookings.test.js` (5):
  - availability (hours, buffers, bookings, time off, busy calendar, staff restrictions, holidays);
  - page booking with confirmation, a taken slot, ICS, reschedule and cancel;
  - deposit hold → paid → confirmed, and expired hold → released;
  - **chat booking** with buttons, confirm-then-cancel, waitlist notice, reminders sent once, no-show;
  - **Google Calendar** OAuth (state tampering refused, refresh token encrypted), busy time blocks slots,
    booking → event.
- **Tenant isolation:** **190+ tenant routes** (50 new) are probed against B's real
  product/order/coupon/zone/service/staff/booking, with 12 more tables in the snapshot.
  - Cross-references are also checked:
    - B's product in A's order;
    - B's staff on A's service;
    - B's service in A's booking;
    - B's product in A's public shop cart.
- **Playwright E2E: 21 flows pass** (4 new):
  - shop → checkout → pay → the owner starts preparing the order;
  - booking page → confirm → cancel by link;
  - widget product cards → add to cart → checkout link;
  - add a product and a service in the dashboard.
- Fresh `seed:fresh`, then the server: **45 Phase 6 captures with 0 browser console errors**.

## Screenshots

45 captures in `docs/screenshots/phase-6/` (gallery `index.html`): desktop 1440×900, mobile 390×844,
and dark mode for orders, products and the bookings calendar. All mobile captures are 390 px wide.

Reviewing them and the test runs found and fixed these:

- **Inline `style=""` on the customer pages was blocked** by the nonce CSP. The rules moved into the
  stylesheet.
- **Buffers were applied twice** in the slot engine, hiding valid times after a booking.
- **Product validation errors returned 500** instead of 422 with field messages.
- **`parseMoney('abc')` returned 0**, so a CSV row with a bad price would have imported at ₦0.
- **The assistant quoted an old menu price** (the seeded knowledge base disagreed with the catalogue). The
  catalogue now feeds the knowledge base (D-061).
- The seeded order timelines showed raw minor units; the average order showed kobo.

## Not verified against live providers

Provider documentation and APIs can't be reached from the build environment. Paystack, Flutterwave,
Stripe and Google Calendar calls follow their public documentation (as recalled and cross-checked by web
search) and are pinned by tests. Base URLs are platform settings. **Before production:**

- Run one live test payment per gateway.
- Confirm which Flutterwave webhook header your account sends.
- Connect one Google Calendar with a real OAuth client.

## Known limitations

- **Refunds** are recorded in the dashboard but issued in the provider's dashboard (no refund API calls
  yet). Deposit refunds likewise.
- **Platform payouts** (Paystack subaccounts, Stripe Connect) are not built; each business uses its own
  account, as the brief specifies for v1.
- **WhatsApp Catalog messages** (Meta commerce catalog) aren't used. Chat uses our product cards, lists,
  buttons and a checkout link, which work on every provider.
- **Calendar sync** polls every 15 minutes (no Google push channels). Outlook is later.
- **Voice booking** arrives with the AI Receptionist in Phase 7.
- **Receipts** show amounts with the currency code (e.g. "NGN 2,500.00"): the built-in PDF fonts have no
  ₦ glyph.
- Seeded products have no photos; the shop shows the product's initial instead.

## Next steps (Phase 7: AI Receptionist + lead capture)

Phone numbers (search/buy, forwarding), the realtime voice gateway with IVR fallback, voice tools (FAQ,
availability, booking, transfer, voicemail), and call logs with recordings and transcripts.
