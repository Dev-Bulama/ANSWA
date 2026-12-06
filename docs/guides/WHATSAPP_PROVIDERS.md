# WhatsApp while Meta reviews your app: providers and admin setup

Meta's **Tech Provider review** (needed for the "Official WhatsApp signup" button) can take weeks.
You don't have to wait. Official **Business Solution Providers (BSPs)** such as Gupshup, 360dialog and
Twilio are already approved by Meta. Businesses connect through them today, on the same official
WhatsApp Business Platform, with no ban risk.

When your Meta approval lands, nothing breaks: existing channels keep working and new businesses see
the official button first.

> Unofficial "WhatsApp Web" automation tools are deliberately **not** supported. They break WhatsApp's
> terms, and numbers get banned, often after a business has built up its customer list.

## Easiest for businesses: your Gupshup partner account ("enter your number")

Once you have a Gupshup **Partner** account (embedded signup / Solution ID approved, wallet funded), set it
up in **Admin → Messaging → Gupshup partner**. Businesses then only type their WhatsApp number, log in
with Facebook in Gupshup's signup window and verify the number by code: the app creates their Gupshup app,
sets the webhooks and turns the AI on. Messages are billed to your wallet, so each business has a monthly
cap you control (D-085). Use **Test mode** to try the flow before approval.

## Which provider to recommend

| Provider      | What the business pays the provider                                        | Setup for the business                                                         | Best for                                               |
| ------------- | -------------------------------------------------------------------------- | ------------------------------------------------------------------------------ | ------------------------------------------------------ |
| **Gupshup**   | Pay as you go: about $0.001 per message, no monthly fee (plus Meta's fees) | ~15 min: create app, "Go Live" with Facebook, paste 3 values, paste 1 URL back | **Default while waiting.** Small businesses, NG/Africa |
| **360dialog** | Flat licence of about €49 a month per number, no markup on Meta's fees     | **One click** once you're a 360dialog partner (no keys)                        | Busy businesses (thousands of messages a month)        |
| **Twilio**    | About $0.005 per message in or out (plus Meta's fees)                      | ~20 min, self-serve sender registration                                        | US businesses; teams already on Twilio                 |
| Own Meta app  | Nothing to a provider (Meta's fees only)                                   | Developer setup                                                                | Technical businesses only                              |

Prices are from public comparisons in November 2026 and change often. Check each provider's pricing page.

**Meta's own fees apply on every provider.** They're charged per delivered template message, by
country and category.

- **Nigeria:** since 1 October 2026, Meta also charges for service replies inside the 24-hour window
  (reported at about $0.0101 each).
- Keep **Admin → Messaging → Fee rates** in line with Meta's rate card so the in-app estimator stays
  accurate.

## Admin: do this today (10 minutes)

1. **Admin → Messaging → Providers**
   - Leave **Gupshup** and **Twilio** on.
   - Set **Recommended WhatsApp option** to **Auto** (or **Gupshup**). Businesses then see Gupshup first,
     with a "Recommended" badge and its step-by-step guide.
   - Optionally turn off "customer's own Meta app" if your customers aren't technical.
2. **Use your live HTTPS domain** as `APP_URL`. Providers can't deliver messages to `localhost` or plain
   HTTP.
3. **Admin → Messaging → Fee rates**: check the countries you sell in (including the Service column for
   Nigeria).
4. **Try it yourself:** connect a demo number first (Channels → Add a channel → WhatsApp → Use a demo
   number). Then connect a real Gupshup number for your own company and send yourself a message.

## Admin: make it one-click with 360dialog (optional, this week)

This removes even the copy-paste step for businesses.

1. Apply for the **360dialog Partner Program** (partner hub). You'll get a **Partner ID** and can create a
   **Partner API key**.
2. Go to **Admin → Messaging → Gateways → 360dialog**:
   - paste the Partner ID, and save;
   - add the Partner API key under its secret field;
   - click **Register return URL with 360dialog**. This tells 360dialog to send businesses back to
     `https://<your-domain>/app/connect/360dialog`.
3. With Recommended set to **Auto**, businesses now see **"360dialog – Continue with 360dialog"** first.
   - They sign up in 360dialog's window, connect their number with Facebook and allow API access.
   - They come back connected: we create the API key and register the webhook automatically.

## Admin: when Meta approves you

1. **Admin → Messaging → WhatsApp (Meta)**:
   - enter the App ID and Embedded Signup configuration ID;
   - save the App secret and a Webhook verify token;
   - point the Meta app's webhook at the callback URL shown there.
2. Leave Recommended on **Auto**: the official signup button moves to the top by itself.
3. Businesses already on Gupshup, 360dialog or Twilio can stay. Moving a number between providers is
   done in Meta Business Manager. It's never forced.

## What to tell businesses before they start

- **A phone number** that can receive an SMS or a call for verification.
  - It must **not** be active in the WhatsApp or WhatsApp Business app.
  - Otherwise they delete that WhatsApp account first, or use a new number (a cheap extra SIM works).
- A **Facebook account** that manages (or can create) their **Meta Business** account.
- Their business name and website (or Instagram page) as they'll appear to customers.
- A **debit or credit card** for the provider's wallet. Meta's fees are prepaid on Gupshup.
- New numbers start with a daily limit on business-initiated messages. It rises automatically as the
  quality rating stays good. Replies to customers are not limited this way.

Everything else is inside the dashboard: **Channels → Add a channel → WhatsApp** shows the
recommended option, a step-by-step guide with links, and (after connecting) the exact URL to paste
back, if the provider needs one.

## Troubleshooting

| Symptom                                    | Fix                                                                                                                                                |
| ------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| "The provider rejected these details"      | Wrong app name or API key (Gupshup: both must belong to the same app).                                                                             |
| Customers' messages don't arrive (Gupshup) | The callback URL wasn't pasted into Gupshup → Webhooks, or "Message" events aren't ticked.                                                         |
| Replies fail with a wallet or credit error | Top up the provider wallet.                                                                                                                        |
| "The 24-hour window has closed"            | Send an approved template (Inbox → Template). Create templates under Channels → WhatsApp → Templates, or in the provider's console, then **Sync**. |
| 360dialog one-click says "no API key"      | The business didn't allow API access in the popup. They can grant it in the 360dialog hub, then try again.                                         |
