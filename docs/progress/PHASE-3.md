# Phase 3: Widget, one-click install and onboarding

**Status:** complete, awaiting approval.

## What was built

**Conversations** (migration `20261201000001_conversations.js`)

- New tables: `channels`, `contacts`, `contact_channels`, `conversations`, `messages`,
  `message_attachments`, `handoffs`, `widget_installs` and `trial_sessions`. Website chats are stored from
  day one; the Phase 4 inbox will answer them (D-038).

**Embeddable widget** (`widget/src/*.ts` → `public/widget.js`, 11.7 KB gzipped against a 35 KB budget
enforced at build)

- Vanilla TypeScript in a **Shadow DOM**, so it can't break the host site and the host site can't break it.
  Install is one tag: `<script src=…/widget.js data-bot=KEY async>`.
- **Streaming answers** over `fetch` + SSE (no Socket.IO, D-034).
  - A safe markdown subset: escaped HTML, bold, italic, code, links, lists. Citation markers are stripped
    and cited pages are shown as link chips.
- Quick replies, a **pre-chat form** (name / email / phone, optional or required), and photo/PDF upload
  (private files tied to the conversation).
- **Talk to a person:** the bot pauses and the team is notified.
- Continue on WhatsApp, click-to-call, email transcript and a 1–5 star rating with comment.
- **Business hours** with an away message, evaluated in the business's timezone.
- **Voice notes:** on-device speech recognition, with server transcription as the fallback (D-036).
- Plus:
  - notification sound and an unread badge;
  - full screen on phones;
  - i18n (English, French, Pidgin, Yoruba, Hausa, Igbo, Spanish);
  - light / dark / auto themes;
  - the conversation and open state persist across page loads (localStorage);
  - reduced-motion support and keyboard and screen-reader labels.
- Modes:
  - `widget` (default);
  - `fullpage` (hosted chat page);
  - `preview` (dashboard live preview over postMessage);
  - `demo` and `trial` (marketing site).
- Public API `/api/widget/:key/*`:
  - endpoints: config (doubles as the install ping), session, messages (SSE), poll, upload, stt, handoff,
    profile, rating, transcript;
  - security: signed visitor tokens instead of cookies; CORS only for allowed domains; per-IP rate
    limits (D-033).
- When the AI can't answer (quota, spend cap, outage), the visitor is told a person will reply and the
  conversation is handed off. Nothing is lost.

**Install & channels** (`src/modules/widget/admin.routes.js`, `install.js`)

- **Channels page:** website chat per assistant with install status ("Live on 2 sites · last seen …"), the
  hosted chat link and conversations in the last 30 days. WhatsApp, SMS, phone, Telegram, Messenger,
  Instagram and email are shown as coming soon.
- **Widget customiser** with a **live preview** of the real assistant on a mock of the business's site
  (desktop/phone toggle). Unsaved edits update the preview instantly.
  - **Appearance:** colour, position, theme, title, subtitle, launcher icon and label, avatar,
    roundness, "Powered by" removal (paid plans) and custom CSS (Pro), D-037.
  - **Behaviour:** quick replies, auto-open with delay, pre-chat form, uploads, voice, person / transcript
    / rating / sound toggles, WhatsApp and phone numbers, widget language, business hours and away message.
  - **Install:** copyable snippet and step-by-step guides for HTML, WordPress, Shopify, Wix, Squarespace,
    Webflow, Google Tag Manager, Blogger and React/Next.js.
    - A one-click **WordPress plugin zip** with the key built in.
    - **"Check my site"** (SSRF-safe fetch looking for the snippet, plus the widget's own install pings).
    - **Email instructions to your developer.**
    - Hosted chat page link with a **QR code** (SVG on screen, 1024px PNG download).
    - The domain allow-list.
- **Hosted chat page** `/c/:slug` for businesses without a website. **`/demo-site`** renders a mock
  business site with the widget for previews.

**Onboarding wizard** (`src/modules/onboarding`, `pages/app/onboarding`)

- Sign-up lands in a 5-step wizard:
  1. **Business:** name, type, description, phone.
  2. **Website:** reads the homepage now and crawls up to 20 pages in the background into the
     assistant's knowledge.
     - Pulls the name, summary, theme colour, logo, phone, email and WhatsApp.
     - Suggests a greeting and quick replies, by AI when a real key is available, otherwise a heuristic.
     - "I don't have a website" skips this step.
  3. **Look & greeting:** colour (the site's own colour offered first), greeting, quick replies, WhatsApp
     and phone.
  4. **Preview:** the real assistant on a mock of the business's site.
  5. **Go live:** snippet, platform guides, chat page, with WhatsApp and the phone line next.
- Home shows a **"Finish setting up"** banner until the wizard is done.
- The checklist ticks **"Put the chat widget on your website"** automatically once the widget loads on a
  real site. Conversations and leads counts are now live.

**Marketing**

- A homepage section "See it work in 30 seconds":
  - **Chat with a live demo:** Iya Bisi's real assistant, set by `marketing.demoBotId` in Admin;
  - **Try it on your website:** paste a URL; a temporary assistant is built from that site and shown on
    a mock of it at `/try/:id`.
  - Trial limits: 3 per IP per day, 20 messages each, 24 h expiry, hourly cleanup, and an admin switch
    (D-035). "Keep this assistant" signs up with the website pre-filled.

**Other changes**

- The crawler's User-Agent no longer contains a brand name.
- Upload storage keys are sanitised.
- PDF uploads get a `.pdf` extension.
- New email templates: `chat_transcript`, `widget_install`.
- New Admin AI settings: `transcribeModel` and `sttUsdPerMinute`.
- I checked the OpenAI speech-to-text docs before integrating. `whisper-1` and `gpt-4o-*-transcribe`
  shut down on 2027-02-26, so the default is `gpt-transcribe`, editable in Admin.

**Seeds** (`src/db/seeds/widget.js`)

- Every demo business has its own widget setup: brand colours, quick replies, WhatsApp and phone numbers,
  pre-chat forms (GreenBasket, Prime Realty), business hours (GreenBasket, Harbor Dental) and branding
  removed (GreenBasket).
- Install pings for 4 businesses' sites.
- 9 website conversations with leads, handoffs (asked / high value) and ratings.
- Wizard states: Adaeze is mid-setup at step 3 and Harbor Dental at step 5.
- Iya Bisi's assistant is the homepage demo.

## Tested

- **237 Vitest tests** pass (198 before), plus lint, format, build and audit (see `npm run ci`).
  - API `tests/api/widget.test.js` (21 tests):
    - config + CORS + install pings (previews excluded); the domain allow-list, including preflight;
    - streamed replies stored and resumed; bad, foreign and tampered tokens;
    - pre-chat leads; manual and in-chat handoff (bot paused, team notified, later messages queued);
    - uploads, including a foreign-file attach and a non-image refused;
    - voice transcription (Demo Mode) metered; rating; transcript email (visitor text escaped); paused bots;
    - settings validation; plan gates; custom CSS sanitising; "check my site" (found / missing /
      installed / SSRF refused); developer email; WordPress zip contents; channel list; viewer
      permissions;
    - the full onboarding flow against a fake website;
    - hosted page, QR codes and preview framing;
    - trials end to end: build, chat, hidden system workspace, message cap, failure, expiry cleanup.
  - Unit `tests/unit/widget.test.js`: config merge and validation, allow-list matching, business hours
    across timezones, token tamper and expiry, website profile extraction and suggestions, widget
    markdown escaping and citation stripping.
  - **Tenant isolation** covers all **48 tenant routes** (9 new), with bodies that would change B's widget,
    onboarding or channels. The snapshot now includes widget, onboarding, channels and queued jobs.
- **Playwright E2E: 10 flows pass.**
  - New:
    - sign-up → 5-step wizard → finish → Channels;
    - a visitor chats on a site (quick reply, typed question with ₦ answer, no citation markers),
      reloads (the conversation is kept), then asks for a person;
    - the owner edits the widget with the live preview and saves (the public config reflects it);
    - the homepage demo chat and the hosted chat page.
  - Updated: the Phase 1 and 2 flows now skip the wizard after sign-up.
- Fresh `npm run seed:fresh`, then the server: 0 browser console errors across all Phase 3 captures. The
  Phase 1 (102) and Phase 2 capture scripts still run cleanly.

## Screenshots

45 captures in `docs/screenshots/phase-3/` (gallery: `index.html`): desktop 1440×900, mobile 390×844, dark
mode for the dashboard pages.

Reviewing them and the E2E runs found and fixed these:

- **The widget lost the visitor's typing** when a reply finished (the panel re-render cleared the
  textarea). Pressing Enter while a reply was streaming also silently dropped the message. Drafts, focus and
  caret now survive re-renders, and a message sent mid-reply goes out as soon as the reply ends.
- **Sign-up skipped the wizard:** the guest-only route guard redirected before the new navigation ran.
- **Quick replies stayed visible** after resuming a conversation on page reload.
- **Channels overflowed sideways on phones** (a long chat link inside a grid item).
- **Chat uploads failed with a 500** (the `chat:<id>` purpose produced an invalid storage key).
- Smaller fixes:
  - the widget's injected styles were blocked by our nonce CSP on the hosted page (the nonce is now
    copied);
  - `ftp://` was accepted as a site address;
  - back-to-back citation markers were left in text;
  - the truncated "Look & greeting" step label.

### Marketing (7)

- `marketing-home-with-demo-and-try-desktop.png`: Homepage: live demo and “Try it on your website” (desktop)
- `marketing-home-demo-chat-desktop.png`: Homepage live demo: chatting with Iya Bisi’s real assistant (desktop)
- `marketing-home-with-demo-and-try-mobile.png`: Homepage: live demo and “Try it on your website” (mobile)
- `marketing-home-demo-chat-mobile.png`: Homepage live demo: chatting with Iya Bisi’s real assistant (mobile)
- `marketing-try-validation-desktop.png`: “Try it on your website” with a validation message (desktop)
- `marketing-try-ready-desktop.png`: Try it on your website: an assistant built from the visitor’s own site (preview for 24 h) (desktop)
- `marketing-try-ready-mobile.png`: Try it on your website: an assistant built from the visitor’s own site (preview for 24 h) (mobile)

### Widget (15)

- `widget-launcher-desktop.png`: Website with the chat launcher (custom label and colour) (desktop)
- `widget-open-greeting-desktop.png`: Widget open: greeting, quick replies, WhatsApp and call buttons (desktop)
- `widget-conversation-desktop.png`: Streaming answers grounded in the knowledge base (citations stripped) (desktop)
- `widget-menu-desktop.png`: Widget menu: talk to a person, WhatsApp, call, email transcript, rate, sound (desktop)
- `widget-transcript-desktop.png`: Email the transcript to yourself (desktop)
- `widget-rating-desktop.png`: Rate the conversation (desktop)
- `widget-handoff-desktop.png`: “Talk to a person”: the bot pauses and the team is alerted (desktop)
- `widget-launcher-mobile.png`: Website with the chat launcher (custom label and colour) (mobile)
- `widget-open-greeting-mobile.png`: Widget open: greeting, quick replies, WhatsApp and call buttons (mobile)
- `widget-conversation-mobile.png`: Streaming answers grounded in the knowledge base (citations stripped) (mobile)
- `widget-menu-mobile.png`: Widget menu: talk to a person, WhatsApp, call, email transcript, rate, sound (mobile)
- `widget-handoff-mobile.png`: “Talk to a person”: the bot pauses and the team is alerted (mobile)
- `widget-pre-chat-form-desktop.png`: Pre-chat form (GreenBasket asks for name and phone) (desktop)
- `widget-hosted-chat-page-desktop.png`: Hosted chat page /c/:slug for businesses without a website (desktop)
- `widget-hosted-chat-page-mobile.png`: Hosted chat page /c/:slug for businesses without a website (mobile)

### Dashboard (16)

- `dashboard-channels-desktop.png`: Channels: website chat install status, hosted link, upcoming channels (desktop)
- `dashboard-widget-appearance-desktop.png`: Widget customiser: appearance with live preview (desktop)
- `dashboard-widget-live-preview-edit-desktop.png`: Unsaved changes (dark theme, new subtitle) update the preview instantly (desktop)
- `dashboard-widget-behaviour-desktop.png`: Behaviour: quick replies, pre-chat form, uploads, voice, handoff, WhatsApp, hours (desktop)
- `dashboard-widget-install-desktop.png`: Install: snippet, platform guides, site check, developer email, chat page + QR, allowed domains (desktop)
- `dashboard-widget-install-wordpress-check-desktop.png`: WordPress plugin download and the “Check my site” result (desktop)
- `dashboard-home-checklist-desktop.png`: Home: “Put the chat widget on your website” is ticked once it loads on a site; conversations and leads counted (desktop)
- `dashboard-channels-desktop-dark.png`: Channels: website chat install status, hosted link, upcoming channels · dark mode (desktop-dark)
- `dashboard-widget-appearance-desktop-dark.png`: Widget customiser: appearance with live preview · dark mode (desktop-dark)
- `dashboard-widget-install-desktop-dark.png`: Install: snippet, platform guides, site check, developer email, chat page + QR, allowed domains · dark mode (desktop-dark)
- `dashboard-channels-mobile.png`: Channels: website chat install status, hosted link, upcoming channels (mobile)
- `dashboard-widget-appearance-mobile.png`: Widget customiser: appearance with live preview (mobile)
- `dashboard-widget-live-preview-edit-mobile.png`: Unsaved changes (dark theme, new subtitle) update the preview instantly (mobile)
- `dashboard-widget-behaviour-mobile.png`: Behaviour: quick replies, pre-chat form, uploads, voice, handoff, WhatsApp, hours (mobile)
- `dashboard-widget-install-mobile.png`: Install: snippet, platform guides, site check, developer email, chat page + QR, allowed domains (mobile)
- `dashboard-widget-business-hours-desktop.png`: Business hours and away message (GreenBasket) (desktop)

### Onboarding (7)

- `onboarding-home-banner-desktop.png`: Home nudges owners who haven’t finished setup (desktop)
- `onboarding-step-business-desktop.png`: Step 1: tell us about your business (desktop)
- `onboarding-step-website-desktop.png`: Step 2: read my website (desktop)
- `onboarding-step-brand-desktop.png`: Step 3: colour, greeting and quick replies (what we learned from the site at the top) (desktop)
- `onboarding-step-preview-desktop.png`: Step 4: preview the assistant on a mock of their site (desktop)
- `onboarding-step-install-desktop.png`: Step 5: put it live, with WhatsApp and phone up next (desktop)
- `onboarding-step-brand-mobile.png`: Setup wizard on a phone (mobile)

## Known limitations

- Agents can't reply from the dashboard yet: handed-off chats wait for the Phase 4 inbox. Visitors see
  "A team member will reply here", and owners get an in-app notification with a link that becomes live in
  Phase 4.
- Server transcription needs an OpenAI key (own or platform). Without one, browsers that lack on-device
  speech recognition (mainly Firefox) show "Voice notes aren't available right now".
- "Check my site" can't see widgets injected later by tag managers. The install ping marks those sites
  installed the first time a visitor loads them.
- The customiser's live preview uses a mock site, not the business's real site, because real sites usually
  forbid being framed.
- Trials use the platform AI key, or Demo Mode when none is configured. Spend is capped by the trial limits
  and the platform daily cap.

## Next steps (Phase 4: unified inbox + CRM)

Real-time inbox over the conversations created here (assign, transfer, snooze, notes, canned replies, AI
copilot), bot pause/resume from the inbox, contacts with dedupe, tags, segments, lead scoring and CSV
import/export.
