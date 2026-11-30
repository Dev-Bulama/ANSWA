# voice-gateway

Realtime voice bridge: Twilio Media Streams (μ-law 8 kHz) ↔ a realtime speech model (OpenAI Realtime,
`audio/pcmu` in and out). See D-065.

- **Embedded** (default for VPS/containers): set `VOICE_GATEWAY_MODE=embedded`. The main server serves
  `wss://<app>/voice/stream`.
- **Standalone** (when the main host has no WebSockets, e.g. shared hosting): run this folder anywhere
  with Node ≥ 20, then set `VOICE_GATEWAY_MODE=external` and put its URL in Admin → Voice → External
  gateway URL.

```bash
cd services/voice-gateway && npm install
APP_URL=https://app.example.com PORT=8080 npm start
```

It needs no secrets. Per call it fetches the session (instructions, voice, tools, model key) from
`APP_URL/voice/session/:call` using the signed token Twilio passes in `<Parameter name="token">`, and
posts tool calls, transcript lines and usage back. Put it behind TLS (Twilio requires `wss://`).

Health check: `GET /health` → `ok`.
