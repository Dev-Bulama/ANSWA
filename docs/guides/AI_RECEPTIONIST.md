# AI Receptionist: setup

## Platform admin (once)

1. **Twilio account** (twilio.com). Upgrade from trial so numbers can call any phone.
   - Admin → Voice → Twilio account: paste the **Account SID** and **Auth token**. The token is
     encrypted and also used to verify every Twilio webhook.
   - US numbers that send SMS need A2P 10DLC or toll-free verification. Businesses can register
     themselves in Channels → SMS registration.
2. **Number pricing:** set your cost per number type and a markup %. Businesses see the sale price.
3. **Natural real-time voice** (optional, recommended):
   - Needs an OpenAI key: the platform key in Admin → AI, or each business's own key.
   - On a VPS or container: set `VOICE_GATEWAY_MODE=embedded` in `.env` and restart. The app serves
     `wss://<your domain>/voice/stream`. The proxy must pass WebSocket upgrades.
   - On shared hosting (no WebSockets): deploy `services/voice-gateway` on any small server (see its
     README), set `VOICE_GATEWAY_MODE=external`, and enter its `wss://` URL in Admin → Voice.
   - Check the realtime model name against OpenAI's docs and update Admin → Voice → Model if needed.
   - Without any of this, calls still work with the speech menu (IVR) engine.
4. **Facebook Lead Ads** (optional): in your Meta app, subscribe the Page object to the `leadgen` field
   (same webhook as Messenger: `/webhooks/meta`), and request the `leads_retrieval` permission.

## Business owner (5 minutes)

1. AI Receptionist → **Numbers** → Get a number → pick one near you.
2. Either give customers the new number, or **forward your existing number** to it with the carrier
   codes shown (e.g. `**61*<number>#` forwards unanswered calls on most GSM networks).
3. **Settings:** greeting, voice, when to ring you first, your transfer number for emergencies, and the
   average job value (for "revenue saved").
4. **Test call:** rehearse a call in the browser, then call the number from your mobile.
5. **Leads:** add your website form (link or embed), Google Ads (webhook URL + key), Facebook Lead Ads
   (Page ID + Page token), or Zapier (webhook). Every lead gets a text within seconds.
