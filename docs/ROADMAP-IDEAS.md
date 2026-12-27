# Feature ideas that sell (Africa, US, UK, Canada)

Ranked by how directly they make or save money for a small business, and how well they fit what the
platform already has. Each one reuses existing modules, so none is a rewrite.

## On hold (approved, build when the trigger is met)

- **WordPress plugin for the orders box (D-208).** The orders box already works on WordPress through the
  script line (WPCode or any header/footer plugin). A plugin would add a real "Orders" menu in the WordPress
  admin sidebar (no access code needed, it uses the WordPress login), a Customers page beside WordPress
  Users, and optionally copy buyers into WordPress Users / WooCommerce customers. Build it when **any** of
  these happens: about 10 businesses use the orders box on WordPress sites (`orders_boxes` rows whose
  `last_opened_at` is recent and whose website list or referrer is WordPress), businesses ask to see chat
  buyers inside their WordPress or WooCommerce customer list, or we submit to the WordPress plugin directory
  for marketing. Reuses `/api/orders-box/:key/*` with a server-side key instead of the access code.

## Highest impact (build next)

1. **Pay-by-transfer confirmation (Nigeria, Ghana, Kenya).** Most customers pay by bank transfer, then
   send a screenshot and the owner checks the bank app. Give every order a dedicated virtual account
   (Paystack Dedicated NUBAN / Flutterwave virtual accounts / M-Pesa paybill) so payments confirm
   themselves, and read uploaded receipts with AI to flag fakes. Fits: payments adapters, payment alerts.
2. **Missed-call and voicemail to WhatsApp (all markets).** Every missed call gets an instant WhatsApp or
   SMS ("Sorry we missed you, how can we help?") and the AI carries on the conversation. US/UK/CA home
   services and clinics lose most leads this way. Fits: receptionist text-back, inbox.
3. **Instalment and layaway payments ("pay small small").** Split a product or service into weekly
   payments with automatic reminders and receipts. Big in Nigeria and Kenya; in the US/UK it competes
   with Klarna for small merchants. Fits: billing renewals, campaigns, orders.
4. **AI phone ordering for restaurants and pharmacies.** The receptionist takes the order, checks the
   menu or stock, and sends a payment link by SMS/WhatsApp. Fits: receptionist tools, commerce.
5. **Debt and invoice collection assistant.** Upload who owes what; the AI sends polite reminders on
   WhatsApp/SMS/email, takes part-payments and promises-to-pay, and calls on day X. Strong for schools,
   landlords, wholesalers and agencies everywhere. Fits: billing outreach calls, payments, campaigns.

## Strong sellers

6. **School fees and parent communication.** Fee reminders, payment links, results and announcements
   over WhatsApp, with a parent chatbot for "when does term resume?". Large market across Africa.
7. **Clinic and pharmacy pack.** Appointment reminders, prescription refill reminders, lab results ready
   messages, and HIPAA/GDPR-aware settings for US/UK/CA (no medical advice from AI, audit log export).
8. **Google Business Profile manager.** Post updates and offers, answer Q&A and reply to reviews from the
   dashboard, plus "missing hours/photos" fixes. Every local business in the US/UK/CA needs it. Fits:
   reviews, content studio, website toolkit.
9. **Quote and estimate builder for trades.** Customer sends photos on WhatsApp; AI drafts an estimate;
   owner approves; customer accepts and pays a deposit online. Plumbers, electricians, builders,
   cleaners, auto repair. Fits: bookings deposits, commerce.
10. **Loyalty and referral stamps over WhatsApp.** "Buy 5, get 1 free", birthday offers and refer-a-friend
    codes without an app. Fits: CRM, campaigns, coupons.
11. **Delivery dispatch for small sellers.** Book a rider (Gokada, Kwik, Glovo, Uber Direct, DoorDash
    Drive) from the order page, share tracking in chat. Fits: orders, adapters pattern.
12. **Multi-language voice and chat in local languages.** Yoruba, Hausa, Igbo, Swahili, Twi, Zulu, French
    and Spanish (US) and French (Canada) for both chat and phone. A real differentiator against US tools.

## Platform growth

13. **Reseller programme for agencies and telecom shops.** Already have white-label; add a "start an
    agency in 10 minutes" kit with sales scripts, price calculator and client onboarding links.
14. **Marketplace of ready-made assistants** per industry (restaurant, salon, real estate, school) that a
    business installs with one click and adjusts.
15. **Offline-friendly mobile app (PWA+) with USSD fallback** for owners on weak networks: inbox, orders
    and payment alerts that work on 2G and sync later.
16. **Compliance packs:** NDPR/Kenya DPA/POPIA consent texts, US TCPA/10DLC wizard (exists), UK/EU GDPR
    and CASL (Canada) presets that set quiet hours, consent wording and retention in one click.
17. **Domains & Hosting (already waitlisted):** sell `.ng`/`.com.ng`/`.co.uk`/`.ca` domains with the
    website, chat widget and business email set up automatically.
