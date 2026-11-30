/**
 * Voice gateway: bridges a Twilio Media Stream (μ-law 8 kHz, base64 JSON
 * frames) to an OpenAI Realtime session (audio/pcmu in and out, server VAD).
 *
 * It holds no secrets and no business logic: on "start" it fetches the call's
 * session config from the app (GET /voice/session/:call, HMAC token from the
 * TwiML <Parameter>), forwards tool calls to POST /voice/session/:call/tool and
 * reports transcript lines, usage and the end of the stream.
 */
import { WebSocket, WebSocketServer } from 'ws';

const noop = () => {};

/** @param {{appUrl: string, log?: object, fetchImpl?: typeof fetch, WebSocketImpl?: typeof WebSocket}} opts */
export function createBridge({
  appUrl,
  log = console,
  fetchImpl = fetch,
  WebSocketImpl = WebSocket,
}) {
  const base = appUrl.replace(/\/$/, '');

  async function app(path, { method = 'GET', token, body } = {}) {
    const res = await fetchImpl(`${base}${path}`, {
      method,
      headers: {
        'x-gateway-token': token,
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`app ${method} ${path} → ${res.status}`);
    return res.json();
  }

  /** Handle one Twilio media-stream WebSocket. */
  return function handle(twilio, req = null) {
    // Twilio and Signals send `streamSid`; Telnyx sends `stream_id`.
    let streamSid = null;
    let telnyx = false;
    const query = req?.url ? Object.fromEntries(new URL(req.url, 'http://x').searchParams) : {};
    let callId = null;
    let token = null;
    let upstream = null;
    let upstreamOpen = false;
    let startedAt = 0;
    let ended = false;
    const pending = [];
    const post = (action, body) =>
      app(`/voice/session/${callId}/${action}`, { method: 'POST', token, body }).catch((err) => {
        log.warn?.({ err: err.message, action }, 'voice-gateway app call failed');
        return null;
      });
    const toTwilio = (msg) => twilio.readyState === 1 && twilio.send(JSON.stringify(msg));
    const toModel = (msg) => {
      if (upstreamOpen) upstream.send(JSON.stringify(msg));
      else if (pending.length < 200) pending.push(msg);
    };

    async function finish() {
      if (ended) return;
      ended = true;
      if (callId) {
        await post('usage', {
          seconds: startedAt ? Math.round((Date.now() - startedAt) / 1000) : 0,
        });
        await post('end', {});
      }
      try {
        upstream?.close();
      } catch {
        /* already closed */
      }
      if (twilio.readyState === 1) twilio.close();
    }

    async function start(msg) {
      telnyx = Boolean(msg.stream_id) && !msg.streamSid;
      streamSid = msg.start?.streamSid ?? msg.streamSid ?? msg.stream_id;
      // Parameters: <Parameter> values (start message), else the stream URL's query string.
      const p = {
        ...query,
        ...(msg.start?.customParameters ?? msg.start?.custom_parameters ?? {}),
      };
      callId = p.callId;
      token = p.token;
      if (!callId || !token) return twilio.close();
      let session;
      try {
        session = await app(`/voice/session/${callId}`, { token });
      } catch (err) {
        log.warn?.({ err: err.message }, 'voice-gateway: no session');
        return finish();
      }
      if (!session.openai) {
        await post('fallback', {});
        return finish();
      }
      const { url, model, apiKey, transcribeModel } = session.openai;
      upstream = new WebSocketImpl(`${url}?model=${encodeURIComponent(model)}`, {
        headers: { Authorization: `Bearer ${apiKey}` },
      });
      upstream.on('open', () => {
        upstreamOpen = true;
        startedAt = Date.now();
        upstream.send(
          JSON.stringify({
            type: 'session.update',
            session: {
              type: 'realtime',
              model,
              instructions: session.instructions,
              output_modalities: ['audio'],
              audio: {
                input: {
                  format: { type: 'audio/pcmu' },
                  turn_detection: { type: 'server_vad', silence_duration_ms: 500 },
                  ...(transcribeModel ? { transcription: { model: transcribeModel } } : {}),
                },
                output: { format: { type: 'audio/pcmu' }, voice: session.voice },
              },
              tools: session.tools,
              tool_choice: 'auto',
            },
          }),
        );
        // Speak first: the greeting (with the AI disclosure) the business configured.
        upstream.send(
          JSON.stringify({
            type: 'response.create',
            response: {
              instructions: `Greet the caller with exactly this, then listen: "${session.greeting}"`,
            },
          }),
        );
        for (const m of pending.splice(0)) upstream.send(JSON.stringify(m));
      });
      upstream.on('message', (data) =>
        onModel(data).catch((err) =>
          log.warn?.({ err: err.message }, 'voice-gateway model event failed'),
        ),
      );
      upstream.on('close', () => finish());
      upstream.on('error', async (err) => {
        log.warn?.({ err: err.message }, 'voice-gateway: realtime connection failed');
        if (!startedAt) await post('fallback', {});
        finish();
      });
      setTimeout(() => finish(), (session.maxSeconds ?? 1800) * 1000).unref?.();
    }

    async function onModel(data) {
      const ev = JSON.parse(String(data));
      switch (ev.type) {
        case 'response.output_audio.delta':
        case 'response.audio.delta':
          toTwilio(
            telnyx
              ? { event: 'media', stream_id: streamSid, media: { payload: ev.delta } }
              : { event: 'media', streamSid, media: { payload: ev.delta } },
          );
          break;
        case 'input_audio_buffer.speech_started':
          // Barge-in: stop playing what the model was saying.
          toTwilio(
            telnyx ? { event: 'clear', stream_id: streamSid } : { event: 'clear', streamSid },
          );
          break;
        case 'conversation.item.input_audio_transcription.completed':
          if (ev.transcript?.trim())
            await post('transcript', { role: 'caller', text: ev.transcript.trim() });
          break;
        case 'response.output_audio_transcript.done':
        case 'response.audio_transcript.done':
          if (ev.transcript?.trim())
            await post('transcript', { role: 'ai', text: ev.transcript.trim() });
          break;
        case 'response.function_call_arguments.done': {
          let args = {};
          try {
            args = JSON.parse(ev.arguments || '{}');
          } catch {
            /* the model sent bad JSON: run with no arguments */
          }
          const r = await post('tool', { name: ev.name, arguments: args });
          toModel({
            type: 'conversation.item.create',
            item: {
              type: 'function_call_output',
              call_id: ev.call_id,
              output: JSON.stringify(r?.output ?? { error: 'unavailable' }),
            },
          });
          toModel({ type: 'response.create' });
          break;
        }
        case 'error':
          log.warn?.({ error: ev.error }, 'realtime error event');
          break;
        default:
      }
    }

    twilio.on('message', (data) => {
      let msg;
      try {
        msg = JSON.parse(String(data));
      } catch {
        return;
      }
      if (msg.event === 'start') start(msg).catch(() => finish());
      else if (msg.event === 'media' && msg.media?.payload)
        toModel({ type: 'input_audio_buffer.append', audio: msg.media.payload });
      else if (msg.event === 'stop') finish();
    });
    twilio.on('close', () => finish());
    twilio.on('error', noop);
  };
}

/** Serve the bridge on `path` of an existing HTTP server (embedded mode, or the standalone server). */
export function attachVoiceGateway(server, { path = '/voice/stream', ...opts }) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 256 * 1024 });
  const handle = createBridge(opts);
  server.on('upgrade', (req, socket, head) => {
    if (new URL(req.url, 'http://x').pathname !== path) return;
    wss.handleUpgrade(req, socket, head, (ws) => handle(ws, req));
  });
  wss.on('connection', noop);
  return wss;
}
