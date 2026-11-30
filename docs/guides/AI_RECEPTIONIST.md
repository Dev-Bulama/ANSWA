# AI Receptionist: setup

Businesses click **Get my AI phone line** and get a working number in seconds. To make that work, the
platform admin connects a phone provider once. Businesses never sign up with a provider, never see
prices, and never touch technical settings.

## Platform admin (once, about 15 minutes)

### 1. Telnyx: numbers for most countries (the default)

1. Sign up at telnyx.com and add a payment method (pay as you go: about $1/month per US number and about
   half a cent per minute; check telnyx.com/pricing).
2. In the Telnyx portal:
   - **Keys & Credentials → API Keys:** create a key.
   - **Keys & Credentials → Public Key:** copy it.
   - **Account settings:** copy the Account ID.
3. In **Admin → Voice → Telnyx**, paste the API key, Account ID and public key, click **Save**, then
   **Test connection**.
4. Some countries ask Telnyx for ID documents before numbers can be bought (Telnyx shows this in the
   portal under Numbers → Requirements). US and Canadian local numbers don't need them.

### 2. Signals by PressOne: Nigerian numbers

Signals is a Nigerian phone company (like Telnyx, but for +234 numbers). You open **one** account for
the platform; your businesses never deal with them.

1. Sign up at console.signals.pressone.africa and fund your balance (numbers and calls are charged in
   naira).
2. In the Signals console:
   - **Develop → API keys:** create a key with access to numbers and voice applications.
   - **Developers → Voice Account:** copy the Account SID, then **Show** and copy the auth token.
3. In **Admin → Voice → Signals**, paste the API key, Account SID and auth token. Click **Save**, then
   **Test connection**.
4. The "Nigeria → Signals" rule is already set in **Which provider gives businesses their number**.

If Signals isn't set up, Nigerian businesses get a number from the default provider instead.

### 3. Optional

- **Twilio** works too, as a third provider.
- **Natural real-time voice:** add an OpenAI key (Admin → AI) and set `VOICE_GATEWAY_MODE=embedded` in
  `.env` on a VPS or container. On shared hosting, run `services/voice-gateway` on a small server and
  enter its `wss://` URL. Without it, calls use the speech assistant, which works everywhere.
- **Texts after missed calls** come from the business's SMS channel (Channels → SMS, e.g. Termii in
  Nigeria). On Twilio lines they come from the same number.
- **Plans:** the number of phone lines per plan is in Admin → Plans (`phone_numbers`).

## Business owner (2 minutes)

1. **AI Receptionist → Get my AI phone line → Get my number.**
2. **Keep your current number:** from your business phone, dial the code shown (e.g. `**61*<new number>#`
   on MTN, Airtel, Glo, 9mobile and most GSM networks). Calls you don't answer go to your assistant.
3. **Test call:** rehearse in the browser, then call your number from another phone.
4. Optional: in **Settings**, pick when to ring your phone first and your transfer number for
   emergencies.

## Is it working?

- Admin → Voice shows **Connected** for each provider after **Test connection**.
- Each call appears in AI Receptionist → Calls within seconds, with a summary.
- The provider must reach your app over HTTPS (`APP_URL`). Webhooks are set automatically on each
  number.
