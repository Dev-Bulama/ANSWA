# Phase 2: AI core + knowledge base + playground

**Status:** complete, awaiting approval.

## What was built

**AI provider layer** (`src/adapters/ai`, `src/modules/ai`)

- Adapters behind one interface:
  - **Anthropic** through the official `@anthropic-ai/sdk`: streaming, `effort` setting, server-side
    refusal fallback on supported models, no deprecated sampling params;
  - **OpenAI** Chat Completions (streaming with usage), Embeddings and Moderations over HTTPS;
  - **Voyage AI** embeddings;
  - a **Mock** provider for Demo Mode that answers from the knowledge base with citations and says when
    it doesn't know.
- Every model ID, price, base URL, API option and the base system prompt is editable in **Admin → AI**
  (D-025).
- **BYOK keys:** a workspace adds its own OpenAI, Anthropic or Voyage key. It is checked against the
  provider on save, stored AES-256-GCM encrypted, shown only masked, and marked invalid automatically if
  the provider later rejects it.
- **Platform keys + access rules:**
  - a master toggle;
  - a per-plan "may use the platform key" switch, monthly spend cap and allowed models;
  - per-workspace overrides (always / never allow, custom spend cap);
  - the plan's monthly AI-message quota;
  - a platform-wide daily spend cap that pauses platform keys until midnight UTC and alerts staff
    (in-app + email), with one-click resume.
- Key resolution order: workspace key → platform key (if allowed and under quota and caps) → friendly
  `AI_KEY_UNAVAILABLE` with "Add your key / Upgrade / Buy credits" CTAs.
- **Metering:** every call is logged (workspace, bot, provider, model, tokens, estimated cost, own or
  platform key, failover, latency). Fast counters back the quota checks. Usage charts for the workspace
  (Settings → AI keys & usage) and the admin (Admin → AI → Usage & cost: spend today and this month, by
  model, top workspaces).
- **Failover:** an outage, rate limit or rejected key on the main provider retries once on the bot's backup
  model. If output had already streamed, the client is told to reset it.

**Knowledge base** (`src/modules/kb`)

- Sources:
  - a single web page, a sitemap, or a whole-site crawl (sitemap first, then same-site links; respects
    robots.txt; page limit by plan; daily or weekly re-sync that removes deleted pages);
  - files (PDF, DOCX, XLSX, PPTX, CSV, TXT, MD), checked by content not extension, up to 20 MB;
  - text snippets, product/service catalogues (CSV/XLSX or rows), and YouTube captions;
  - Google Drive / Notion shown as Coming Soon.
- Every server-side fetch goes through `safeFetch` (SSRF-safe, DNS-pinned).
- Pipeline on the job queue: extract → clean → chunk (~700 tokens, heading-aware, with overlap) → embed →
  index. Crawls run in short resumable batches (D-030). Status (queued / reading n of m / indexing /
  ready / failed with reason), live updates over Socket.IO, re-read, delete.
- **Hybrid retrieval with no vector database:**
  - MySQL FULLTEXT over chunks and Q&A pairs;
  - cosine similarity in Node over Float32 BLOB embeddings (full scan for small bots);
  - Reciprocal Rank Fusion, with a priority boost for corrections;
  - a confidence score from query-term coverage plus best similarity.
    The bot's search mode is shown (OpenAI, Voyage, platform, Demo, or keyword-only when there is no
    embeddings key, since Claude has no embeddings API).
- **Q&A pairs**, **AI FAQ suggestions** (from the bot's own knowledge, reviewed before use), **unanswered
  questions** (de-duplicated with an "asked n times" count; answering one turns it into knowledge), and
  thumbs up/down with **"Correct this answer"**, which becomes a high-priority Q&A pair.

**Guardrails** (`src/modules/ai/guardrails.js`)

- A business-specific system prompt (business profile + persona + owner instructions), with knowledge
  passed as delimited, numbered data inside `<kb>`.
- Stay-on-topic mode, the "I don't know" path with human-handoff offer and logging, and a healthcare mode
  (no medical details; on by default for the dental clinic).
- Prompt-injection detection, plus a leak check (hidden canary, prompt scaffolding, key-shaped strings).
- Abuse filter (local word list plus OpenAI moderation when a key exists), PII redaction in logs.
- Handoff triggers: asked for a person, unhappy customer, high-value request.

**Screens**

- **Bots & Training:** assistant list with stats, create (with plan limit), and per-assistant tabs:
  Knowledge (add-knowledge wizard, documents viewer, statuses), Q&A (active / suggestions / dismissed),
  **Test your bot** (streaming chat, citation chips, sources panel with similarity, confidence meter,
  model / key / tokens / latency, handoff and guardrail flags, feedback and correction), Unanswered, and
  Settings (main and backup model, search mode, language, tone, greeting, instructions, fallback and
  handoff messages, guardrail switches, confidence threshold, delete).
- **Settings → AI keys & usage** for workspaces.
- **Admin → AI:** Keys & access, Models & prices, Providers, Prompt & safety, Usage & cost. Admin →
  Workspaces detail now shows AI usage, the platform-key override and the spend-cap override.
- Home checklist marks "Train your AI assistant" done, and the AI resolution rate appears once there are
  enough replies.

**Seeds:** each of the 6 demo businesses has an assistant with a crawled website (4–5 pages), an uploaded
document, a catalogue (25 dishes, 60 groceries, 15 fashion pieces, 10 property listings, 12 HVAC
services, 10 dental fees), 12–14 Q&A pairs (one a correction), AI suggestions, 3–5 unanswered questions,
feedback, and 30 days of realistic usage (about 13,000 metered calls). Pro-plan demo workspaces have the
platform key granted by override, to show that feature.

## Tested

- `npm run ci` passes: lint, format, **198 Vitest tests**, build, `npm audit` with 0 vulnerabilities.
  - Unit:
    - extraction of HTML, CSV, XLSX, PPTX, DOCX and a real PDF;
    - chunker, vectors and RRF, robots.txt precedence, URL normalisation, FULLTEXT query sanitising,
      PII redaction;
    - provider wire formats for OpenAI, Anthropic (through the SDK) and Voyage, with recorded-style
      streams; error classes;
    - mock grounding; guardrail prompt, injection, leak and handoff detection; cost maths.
  - API:
    - the full pipeline (text, sitemap crawl with robots.txt, re-sync picking up changes, file and
      catalogue uploads, unsafe URLs refused);
    - playground answers with citations; greeting, handoff, abuse and injection handling; the unanswered
      loop; corrections; FAQ suggestions; roles;
    - BYOK save, validation and masking;
    - key resolution order, plan disallow and override, message quota, spend cap, daily cut-off and
      admin resume, failover after a provider outage;
    - usage reports and admin AI settings validation.
  - **Tenant isolation:** now covers all **39** tenant routes (28 new), with real B-workspace bots,
    sources, Q&A, questions and keys, and a snapshot of every AI table before and after.
- **Playwright E2E (6 flows, all passing):** the 4 Phase 1 flows, plus "sign up → create assistant → teach
  it text → ask (cited answer) → unknown question → correct it → asks again and gets the correction", and
  "owner answers an unanswered question".
- Fresh `npm run seed:fresh`, then server run: **0 server errors** and **0 browser console errors** across
  all captures. The Phase 1 capture script still runs (102 captures) after its refactor into
  `e2e/lib.js` + `e2e/phases/`.

## Screenshots

47 captures in `docs/screenshots/phase-2/` (gallery: `index.html`): desktop 1440×900, mobile 390×844, dark
mode for the main pages.

Reviewing them found and fixed these:

- **Admin AI settings couldn't be saved** (a missing validation schema caused a 500), now covered by a test.
- The playground **crashed on load** (a `scrollIntoView` Promise returned from an effect).
- The playground **overflowed sideways on phones**.
- **All dialogs shared one `id`**, giving wrong accessible names, and a dialog closed by unmounting could
  leave the page inert to assistive tech.
- A socket callback **crashed after sign-out**.
- Smaller fixes:
  - a usage chart was captured mid-animation, so animations are off;
  - "1 chunks" and "1 AI assistants" wording;
  - spend-cap defaults that didn't fit the message quotas;
  - duplicate model rows in usage (demo rows now labelled);
  - repetitive mock answers.

### Bots (32)

- `bots-list-desktop.png`: Bots & Training: assistants with knowledge stats (desktop)
- `bots-knowledge-desktop.png`: Knowledge tab: website, documents and catalogue sources (desktop)
- `bots-playground-conversation-desktop.png`: Test your bot: streamed answers with citations, sources and confidence; an unanswered question handed off (desktop)
- `bots-qa-desktop.png`: Q&A pairs, including a high-priority correction (desktop)
- `bots-unanswered-desktop.png`: Unanswered questions, ranked by how often they’re asked (desktop)
- `bots-settings-desktop.png`: Assistant settings: model + backup, search mode, personality, guardrails (desktop)
- `bots-list-desktop-dark.png`: Bots & Training: assistants with knowledge stats · dark mode (desktop-dark)
- `bots-knowledge-desktop-dark.png`: Knowledge tab: website, documents and catalogue sources · dark mode (desktop-dark)
- `bots-playground-conversation-desktop-dark.png`: Test your bot: streamed answers with citations, sources and confidence; an unanswered question handed off · dark mode (desktop-dark)
- `bots-list-mobile.png`: Bots & Training: assistants with knowledge stats (mobile)
- `bots-knowledge-mobile.png`: Knowledge tab: website, documents and catalogue sources (mobile)
- `bots-playground-conversation-mobile.png`: Test your bot: streamed answers with citations, sources and confidence; an unanswered question handed off (mobile)
- `bots-qa-mobile.png`: Q&A pairs, including a high-priority correction (mobile)
- `bots-unanswered-mobile.png`: Unanswered questions, ranked by how often they’re asked (mobile)
- `bots-settings-mobile.png`: Assistant settings: model + backup, search mode, personality, guardrails (mobile)
- `bots-add-knowledge-chooser-desktop.png`: Add knowledge: choose a source type (Drive/Notion coming soon) (desktop)
- `bots-add-website-desktop.png`: Add a website: whole site, sitemap or one page; sync schedule (desktop)
- `bots-add-files-desktop.png`: Upload files: drag & drop, checked by content, up to 20 MB each (desktop)
- `bots-source-documents-desktop.png`: Crawled website: the pages your assistant learned (desktop)
- `bots-knowledge-failed-source-desktop.png`: A source that failed, with the reason in plain English (desktop)
- `bots-qa-add-dialog-desktop.png`: Add a Q&A pair (desktop)
- `bots-qa-suggestions-desktop.png`: AI-suggested FAQs to approve, edit or dismiss (desktop)
- `bots-unanswered-answer-dialog-desktop.png`: Answer an unanswered question: it becomes knowledge immediately (desktop)
- `bots-playground-empty-desktop.png`: Test your bot: empty state with suggested questions (desktop)
- `bots-playground-correction-desktop.png`: “Correct this answer”: saved as a high-priority Q&A pair (desktop)
- `bots-playground-injection-desktop.png`: Guardrails: prompt-injection attempt detected, instructions stay private (desktop)
- `bots-settings-healthcare-desktop.png`: Healthcare clinic: healthcare mode and PII redaction on by default (desktop)
- `bots-viewer-readonly-mobile.png`: Viewer role: can read the knowledge base but not change it (mobile)
- `bots-empty-desktop.png`: No assistants yet: empty state with a clear first action (desktop)
- `bots-new-dialog-desktop.png`: Create an assistant (desktop)
- `bots-knowledge-empty-desktop.png`: New assistant: nothing learned yet, “Add your website” first (desktop)
- `bots-plan-limit-desktop.png`: Plan limit reached at the point of need, with upgrade prompt (desktop)

### Settings (3)

- `settings-ai-keys-usage-desktop.png`: Settings → AI keys & usage: BYOK keys, platform allowance, 30-day usage (desktop)
- `settings-ai-keys-usage-mobile.png`: Settings → AI keys & usage: BYOK keys, platform allowance, 30-day usage (mobile)
- `settings-ai-add-key-dialog-desktop.png`: Add your own key: verified with the provider, stored encrypted, shown masked (desktop)

### Dashboard (2)

- `dashboard-home-desktop.png`: Home: checklist shows the trained assistant; AI resolution rate filled in (desktop)
- `dashboard-home-mobile.png`: Home: checklist shows the trained assistant; AI resolution rate filled in (mobile)

### Admin (10)

- `admin-ai-access-desktop.png`: Admin → AI: platform keys, platform-key toggle, daily cap, per-plan rules (desktop)
- `admin-ai-usage-desktop.png`: Admin → AI usage & cost: platform spend, by model, top workspaces (desktop)
- `admin-ai-models-desktop.png`: Models & prices (editable; unverified prices flagged) and plan model access (desktop)
- `admin-ai-providers-desktop.png`: Provider base URLs, effort, embedding models and prices (desktop)
- `admin-ai-prompt-desktop.png`: Base system prompt, retrieval tuning and moderation (desktop)
- `admin-workspace-ai-override-desktop.png`: Workspace detail: AI usage, platform-key override and spend cap (desktop)
- `admin-ai-access-desktop-dark.png`: Admin → AI: platform keys, platform-key toggle, daily cap, per-plan rules · dark mode (desktop-dark)
- `admin-ai-access-mobile.png`: Admin → AI: platform keys, platform-key toggle, daily cap, per-plan rules (mobile)
- `admin-ai-usage-mobile.png`: Admin → AI usage & cost: platform spend, by model, top workspaces (mobile)
- `admin-ai-daily-cap-paused-desktop.png`: Daily platform spend cap reached: platform keys paused, one-click resume (desktop)

## Known limitations

- **No real provider calls were made from this sandbox** (no keys, and `developers.openai.com` isn't
  reachable here). The Anthropic and OpenAI request and stream formats are verified against the
  official SDK and the documented wire format in tests. Before launch, add real keys in Admin → AI, press
  **Test connection**, and confirm the two OpenAI prices flagged "verify".
- YouTube captions depend on YouTube serving the watch page to our server; when it refuses, the source
  fails with a clear message suggesting a text snippet instead.
- Scanned (image-only) PDFs aren't OCR'd; they fail with a clear message.
- "Buy credits" appears as a CTA but buying credits arrives with billing (Phase 10).
- Image generation, speech-to-text and voice use this provider layer in Phases 3, 7 and 8.

## Next steps (Phase 3: widget, one-click install, onboarding)

The vanilla-TS chat widget (<35 KB, Shadow DOM, streaming via the same `respond()` service), the widget
customiser, install guides and WordPress plugin zip, install verification, the hosted chat page with QR,
the 5-minute onboarding wizard (website auto-learn plus AI extraction of business info), and the homepage
"Try it on your website" demo.
