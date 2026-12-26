# Deploying to Hostinger (hPanel)

This guide takes the app from GitHub to a live HTTPS site on Hostinger, then connects the outside
services. It assumes a Hostinger plan that can run **Node.js apps** (Business / Cloud web hosting, or a
VPS). hPanel's menu names change from time to time: look for the Node.js, Databases, SSL, Cron Jobs and
Git sections if a name below doesn't match exactly.

> Everything the app needs at runtime is in the repository, including the built dashboard and widget
> (D-006), so the server never has to run a build.

## 1. Before you start

- A domain (or subdomain) for the app, e.g. `app.yourbrand.com`, pointed at your Hostinger hosting.
- Node.js **20 or 22** available for your Node.js app.
- The production `.env` file (the production env file from earlier, or `.env.example` filled in).
- Your Git repository URL (GitHub), with access for Hostinger (deploy key or token), or a ZIP of the
  repository.

## 2. Create the database

1. hPanel → **Databases → MySQL Databases** → create a database and a user with a strong password.
2. Note the **database name**, **user**, **password** and **host** (usually `localhost`).
3. Put them in `.env`: `DB_HOST`, `DB_PORT=3306`, `DB_NAME`, `DB_USER`, `DB_PASSWORD`.

MySQL 8 or MariaDB 10.6+ are supported (the app detects which and adapts).

## 3. Get the code onto the server

**Option A: Git (recommended).** hPanel → **Advanced → Git** → add the repository and branch, deploy to
the folder your Node.js app will use (e.g. `~/domains/app.yourbrand.com/nodeapp`). Later updates are a
"Pull" (see §11).

**Option B: upload.** Upload the repository ZIP with the File Manager and extract it into that folder.

## 4. Create the Node.js app

hPanel → **Websites → Node.js** (or **Advanced → Node.js**):

| Setting          | Value                  |
| ---------------- | ---------------------- |
| Node.js version  | 22 (or 20)             |
| Application root | the folder from step 3 |
| Application URL  | your domain            |
| Entry file       | `server.cjs`           |
| Build command    | leave empty            |

Use **`server.cjs`**, not `server.js`. Hostinger loads the entry file with `require()`, and `server.cjs`
is the file built for that: it starts the app from the right folder, and if something is wrong it shows a
page saying what to fix instead of a bare **503**. The dashboard and widget are already built, so no build
command is needed; hPanel installs the packages (`npm install`) itself. If you deploy by hand, run
`npm ci --omit=dev` in the app root.

## 5. Environment variables

Upload your production `.env` into the application root (or enter each variable in the Node.js app's
**Environment variables** panel; the panel wins if both are set). Check these:

- `NODE_ENV=production`, `APP_URL=https://app.yourbrand.com` (no trailing slash), `TRUST_PROXY=true`.
- `APP_ENCRYPTION_KEY`, `SESSION_SECRET`, `CRON_TOKEN`, `VOICE_GATEWAY_SECRET`: long random values (the
  production file has them generated). Generate a new key any time with `npm run keys:generate`.
- `DEMO_MODE=off` for real customers (`auto` while you're trying it out). Whatever it says, a production
  server never accepts fake "demo" payments (D-205): connect a payment gateway (Admin → Billing for plans,
  Settings → Payments for each business) before taking money.
- `SEED_ADMIN_EMAIL` and `SEED_ADMIN_PASSWORD` (at least 10 characters, in quotes).
- `LOG_MASK_PII=auto` (masks emails and phone numbers in logs).
- **Uploads and backups must live outside the app folder.** Each deploy replaces the app folder, and with
  it `storage/files` (logos, product photos, generated images) and `storage/backups`. Either use a bucket
  (Admin → Settings → Storage → S3-compatible, e.g. Cloudflare R2: recommended), or set absolute paths
  outside the app folder, e.g. `STORAGE_LOCAL_PATH=/home/<user>/zatai-data/files` and
  `BACKUP_DIR=/home/<user>/zatai-data/backups` (create the folders first). Admin → System warns while
  they're inside the app folder.

  **Setting up Cloudflare R2:**

  1. In Cloudflare → R2, create a bucket. It can stay private: the app serves files itself.
  2. Under **Manage API tokens**, create a token with **Object Read & Write** for that bucket.
  3. Copy the **S3 credentials** shown once: the Access Key ID and the Secret Access Key. Don't copy
     the token value.
  4. In Admin → Settings → Storage, choose S3-compatible and fill in:
     - Endpoint: `https://<account id>.r2.cloudflarestorage.com`, with no bucket name after it;
     - Region: `auto`;
     - the bucket name;
     - both keys.
  5. Save, then press **Test**. If the test fails, it says which part is wrong.
  6. Then go to Admin → System and press **Move files to cloud storage**. This copies files that were
     uploaded before the switch.

  Files that a deploy already deleted can't be recovered. They're listed as lost: upload those logos
  and photos again, and regenerate those images.

The app **won't start** in production while `APP_ENCRYPTION_KEY`, `SESSION_SECRET`, `CRON_TOKEN` or
`DB_PASSWORD` is missing. Your domain then shows a "The app is not running yet" page that names the missing
variables (never their values).

> **Never change `APP_ENCRYPTION_KEY` casually.** Every saved API key and token is encrypted with it.
> To change it, follow §12.

## 6. Create the tables and your admin account

Nothing to run: on every start the app creates or updates its tables. On an empty database it also creates
the plans, settings, email templates, legal pages and your admin account (`SEED_ADMIN_EMAIL` /
`SEED_ADMIN_PASSWORD`), with no demo businesses. To do this by hand instead, set `AUTO_SETUP=false` and run
`npm run migrate`, then `npm run seed -- --no-demo`, from SSH.

## 7. HTTPS

hPanel → **Security → SSL** → install the free SSL certificate for your domain and turn on **Force
HTTPS**. Payment gateways, WhatsApp, voice providers and Google all require HTTPS webhooks.

Check: open `https://app.yourbrand.com/api/health`: it should answer `{"ok":true,…}`.

## 8. Background jobs (cron)

The app runs its own scheduler while the process is awake. On shared hosting the process can sleep, so
add a one-minute cron as a backup. hPanel → **Advanced → Cron Jobs** → every minute (`* * * * *`):

```bash
curl -fsS -X POST "https://app.yourbrand.com/internal/cron/tick?token=YOUR_CRON_TOKEN" > /dev/null
```

Use the `CRON_TOKEN` from `.env`. Admin → **System** shows each task's last run, so you can confirm it's
working (renewals, reminders, campaign sending, review requests, backups…).

## 9. First login and Admin checklist

1. Go to `https://app.yourbrand.com/app/login` and sign in with `SEED_ADMIN_EMAIL` and
   `SEED_ADMIN_PASSWORD`. Opening Admin asks you to scan a QR code with an authenticator app (Google
   Authenticator, Microsoft Authenticator, 1Password…) and keep the recovery codes; two-factor is
   required for staff.
2. Work through Admin in this order:

| Where                         | What                                                                                            |
| ----------------------------- | ----------------------------------------------------------------------------------------------- |
| Settings → Branding           | Name, logo, colours, support email and WhatsApp, legal name and address                         |
| Settings → Email              | SMTP or Resend / Brevo / Mailgun / Postmark / SES, then **Send test email**                     |
| AI                            | OpenAI key (+ Anthropic optional), **Test**                                                     |
| Billing → Gateways & settings | Paystack / Stripe / Flutterwave keys, webhook secrets, **Test connection**; tax rate and tax ID |
| Plans                         | Check prices, limits and trial days                                                             |
| Messaging                     | Meta app (or 360dialog partner key) for WhatsApp                                                |
| Voice                         | Telnyx and/or Signals keys, default provider, country rules                                     |
| Billing → Reminders & calls   | Platform WhatsApp number + SMS sender for billing alerts; platform phone number for AI calls    |
| Settings → Integrations       | Google OAuth client (Calendar sync)                                                             |
| System                        | Confirm cron, WebSockets and backups look healthy                                               |

## 10. Webhook URLs to register

Replace `https://app.yourbrand.com` with your domain.

| Service                                             | Where to paste it                                                                                                                 | URL                                                       |
| --------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| **Paystack** (your plan billing)                    | Paystack Dashboard → Settings → API Keys & Webhooks                                                                               | `https://app.yourbrand.com/webhooks/billing/paystack`     |
| **Flutterwave** (your plan billing)                 | Flutterwave → Settings → Webhooks (same secret hash as in Admin)                                                                  | `https://app.yourbrand.com/webhooks/billing/flutterwave`  |
| **Stripe** (your plan billing)                      | Stripe → Developers → Webhooks; events `checkout.session.completed`, `payment_intent.succeeded`, `payment_intent.payment_failed`  | `https://app.yourbrand.com/webhooks/billing/stripe`       |
| **Meta** (WhatsApp, Messenger, Instagram, Lead Ads) | Meta app → WhatsApp → Configuration (verify token from Admin → Messaging); subscribe to `messages` (and `leadgen` for Lead Ads)   | `https://app.yourbrand.com/webhooks/meta`                 |
| **Resend** (business email in/out)                  | Resend → Webhooks: events `email.received`, `email.delivered`, `email.bounced`, `email.complained`                                | `https://app.yourbrand.com/webhooks/email/resend`         |
| **Mailgun** (business email in/out)                 | Mailgun → Receiving → Routes are created by the app; Sending → Webhooks: delivered, permanent fail, complained                    | `https://app.yourbrand.com/webhooks/email/mailgun`        |
| **Postmark** (business email in/out)                | Postmark → Server → Webhooks: delivery, bounce, spam complaint (the inbound hook is set by the app)                               | `https://app.yourbrand.com/webhooks/email/postmark`       |
| **Brevo** (business email events)                   | Brevo → Transactional → Settings → Webhook: delivered, hard bounce, spam (URL with its secret token is in Admin → Business Email) | `https://app.yourbrand.com/webhooks/email/events/brevo/…` |
| **Google OAuth**                                    | Google Cloud → Credentials → OAuth client → Authorised redirect URI                                                               | `https://app.yourbrand.com/oauth/google/calendar`         |

Set automatically, nothing to paste:

- **Cloudflare Email Routing** (businesses that choose it): the wizard gives them a small Email Worker
  that posts to `/webhooks/email/cloudflare/<domain id>`, signed with that domain's own secret.
- **Phone lines** (Telnyx, Signals, Twilio): the app creates the voice application and its webhooks
  (`/voice/incoming/…`) when a business gets a line.
- **Businesses' own accounts** (their Paystack/Flutterwave for orders, Termii, Africa's Talking, Twilio
  SMS, 360dialog, Gupshup, Telegram): each channel or payment account shows its own webhook URL in the
  business's dashboard when they connect it (Stripe and Telegram are registered automatically).
- **WhatsApp through your Gupshup partner account** ("enter your number"): the app sets each business's
  Gupshup callbacks itself (`/webhooks/gupshup/…`) when its number goes live. Allow outbound HTTPS to
  `partner.gupshup.io`.

## 11. Live chat and realtime voice (WebSockets)

- **Dashboard live updates and the chat widget** use Socket.IO. If the host doesn't pass WebSockets
  through, it falls back to long-polling automatically: it keeps working, just a little slower. Admin →
  System shows which transport browsers are using.
- **Natural realtime voice** needs real WebSockets (`wss://`). Three options:
  1. `VOICE_GATEWAY_MODE=embedded`: works where WebSockets reach Node (VPS, Cloud plans that support them).
  2. `VOICE_GATEWAY_MODE=external`: run `services/voice-gateway` on a small VPS behind TLS (see its
     README), then put its URL in `VOICE_GATEWAY_URL` / Admin → Voice.
  3. `VOICE_GATEWAY_MODE=off`: calls use the speech menu (IVR). Everything else works the same.

## 12. Updating

```bash
git pull
```

(or hPanel Git → Pull), then in the app's terminal:

```bash
npm ci --omit=dev
```

```bash
npm run migrate
```

Restart the Node.js app. Migrations only add or change what's needed; take a backup first (§13).

### Changing the encryption key

1. Put the current key in `APP_ENCRYPTION_KEY_PREVIOUS` and a new one (`npm run keys:generate`) in
   `APP_ENCRYPTION_KEY`. Restart.
2. Run `npm run keys:rotate`. It re-encrypts every stored secret and reports any it couldn't read.
3. When it reports 0 failed, remove `APP_ENCRYPTION_KEY_PREVIOUS` and restart.

## 13. Backups

- A full database backup is written **every day** to `storage/backups/` (outside the web root, last 7
  kept). Admin → System → **Back up now** / **Download**. From the terminal: `npm run backup`.
- Uploaded files are in `storage/files/` (or your S3/R2 bucket if you set one up).
- **Keep a copy off the server.** Download a backup (and `storage/files`) weekly, or use Hostinger's own
  backups as well.
- **Restore** (into an empty database):

```bash
gunzip < storage/backups/backup-YYYYMMDD-HHMMSS.sql.gz | mysql -u DB_USER -p DB_NAME
```

The backup format was verified by restoring into a fresh database and comparing every table's
checksum.

## 14. Agency custom domains

When an agency connects `app.theiragency.com` in Billing → Agency, they add a CNAME to your app's
domain. You also need the domain served with HTTPS on your hosting: add it in hPanel (as an alias /
parked domain pointing at the same app) and issue SSL for it, or put it behind Cloudflare. Until then
their clients use your address, with the agency's branding in widgets and emails.

## 15. Troubleshooting

| Symptom                          | Check                                                                          |
| -------------------------------- | ------------------------------------------------------------------------------ |
| App won't start                  | The Node.js app's log: missing `.env` values are named in the error            |
| `Cannot reach the database`      | `DB_*` values; database user has all privileges on the database                |
| No emails                        | Admin → Settings → Email → Send test email; Admin → Logs → Emails              |
| Payments stuck "pending"         | Webhook URL and secret in the gateway; Admin → Billing → Invoices shows errors |
| Reminders / renewals not running | Admin → System → Cron (the cron job in §8)                                     |
| Logs                             | `storage/logs/app.log` (if `LOG_DIR` is set) and Admin → Logs                  |
| Health                           | `https://app.yourbrand.com/api/health`                                         |

## Troubleshooting: "503 Service Unavailable"

A plain Hostinger **503** page means the Node.js process isn't running.

1. Check the entry file is **`server.cjs`** (`server.js` also works now, but `server.cjs` is the
   recommended one) and the Node.js version is 20 or 22. After changing it, **redeploy**.
2. Open `https://yourdomain/api/health`:
   - `{"ok":true,…}`: the app is up. Clear your browser cache or CDN.
   - `{"status":"starting","error":…,"hint":…}`: the app is waiting on a setting. Do what the hint says
     (usually a missing environment variable or a wrong `DB_*` value), then **restart** the app. Database
     errors are retried every 30 seconds.
   - Still Hostinger's 503: the process crashed before it could start. Read the log: in File Manager,
     `domains/<your domain>/` → the Node.js build folder → `stderr.log`, and `storage/logs/startup-error.log`
     in the app root. Common causes are the packages not being installed (redeploy) and the plan's memory
     limit.
3. After changing environment variables in hPanel, always **restart** (or redeploy) the app.
