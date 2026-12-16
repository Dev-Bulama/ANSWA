/**
 * Voicebip (Nigerian +234 numbers, D-128). REST API from the official SDK
 * (github.com/voicebip/voicebip-go, OpenAPI via Fern): Bearer API key, base
 * https://api.voicebip.com.
 *
 * Unlike the markup providers (TwiML/TeXML/OneML), Voicebip runs speech-to-text
 * and text-to-speech itself and asks our webhook for each reply ("BYOM" agents):
 *   POST webhook_url  { event?: 'turn'|'call.screening', agent_id, call_id, from_number,
 *                       to_number, transcription, messages[] }
 *   → { text, end_call?, transfer_to?, dtmf? }
 * Lifecycle events (call.initiated|transcription|completed) arrive on the same URL
 * wrapped in { event_id, event_type, agent_id, number, from, timestamp, payload }.
 * Every request is signed: X-Voicebip-Signature: sha256=<hex HMAC-SHA256 of
 * "{X-Voicebip-Timestamp}.{raw body}"> with the workspace signing secret (±300 s);
 * after a rotation X-Voicebip-Signature-Previous carries the old one for 24 h.
 *
 * One Voicebip agent per number: its webhook is /voice/byom/<our number id>.
 */
import crypto from 'node:crypto';
import { providerFetch } from '../http.js';

const json = (v) => (typeof v === 'string' ? JSON.parse(v) : (v ?? {}));

/** Constant-time check of a Voicebip signature header against the signing secret(s). */
export function verifyVoicebipSignature({ secrets, headers, rawBody, now = Date.now() }) {
  const ts = Number(headers['x-voicebip-timestamp']);
  if (!Number.isFinite(ts) || Math.abs(now / 1000 - ts) > 300) return false;
  const given = [headers['x-voicebip-signature'], headers['x-voicebip-signature-previous']]
    .filter(Boolean)
    .map((h) => String(h).replace(/^sha256=/, ''));
  for (const secret of secrets.filter(Boolean)) {
    const want = crypto.createHmac('sha256', secret).update(`${ts}.${rawBody}`).digest('hex');
    for (const g of given) {
      const a = Buffer.from(want);
      const b = Buffer.from(g);
      if (a.length === b.length && crypto.timingSafeEqual(a, b)) return true;
    }
  }
  return false;
}

/** Sign a body like Voicebip does (tests, and the admin "send a test turn" check). */
export function signVoicebip(secret, rawBody, ts = Math.floor(Date.now() / 1000)) {
  const sig = crypto.createHmac('sha256', secret).update(`${ts}.${rawBody}`).digest('hex');
  return { 'x-voicebip-timestamp': String(ts), 'x-voicebip-signature': `sha256=${sig}` };
}

const REQUIRED_AGENT_FIELDS = new Set(['display_name', 'ai_provider', 'webhook_url']);

export function voicebipVoiceDriver({
  apiKey,
  signingSecret = '',
  apiBase = 'https://api.voicebip.com',
  numberType = 'geo_did',
  language = 'en',
  ttsVoice = '',
  aiModel = '',
  own = false,
}) {
  const base = apiBase.replace(/\/+$/, '');
  const auth = { authorization: `Bearer ${apiKey}`, accept: 'application/json' };
  const write = { ...auth, 'content-type': 'application/json' };
  const post = (path, body, method = 'POST') =>
    providerFetch(`${base}${path}`, { method, headers: write, body: JSON.stringify(body) });

  const errText = (err) => `${err.message} ${JSON.stringify(err.body ?? '')}`;
  const unsupportedModel = (err) => err.status === 400 && /unsupported model/i.test(errText(err));

  /**
   * Send a JSON body; the live API decodes strictly and can lag its SDK (it refused
   * `greeting_text`, which the SDK lists): drop an optional field it calls unknown and retry.
   */
  const lenient = async (path, body, method = 'POST') => {
    const fields = { ...body };
    for (let tries = 0; tries < 10; tries++) {
      try {
        return await post(path, fields, method);
      } catch (err) {
        const field = /unknown field \\?"([a-z_]+)\\?"/i.exec(errText(err))?.[1];
        if (err.status !== 400 || !field || REQUIRED_AGENT_FIELDS.has(field) || !(field in fields))
          throw err;
        delete fields[field];
      }
    }
    throw new Error('Voicebip kept refusing the agent settings');
  };

  /** Voicebip's model catalogue (GET /v1/ai/models), platform defaults first. */
  const catalogue = async () => {
    const { json: r } = await providerFetch(`${base}/v1/ai/models`, { headers: auth }).catch(
      () => ({ json: null }),
    );
    return (r?.models ?? [])
      .filter((m) => m?.model_id)
      .sort(
        (a, b) => Number(Boolean(b.is_platform_default)) - Number(Boolean(a.is_platform_default)),
      );
  };

  /**
   * Create a BYOM agent. The live API can insist on `ai_model` for byom although its docs say
   * the field is ignored (`unsupported model "" for provider "byom"`), so on that error:
   *  1. retry with the admin's model, then the catalogue's byom models;
   *  2. else create it on Voicebip's default hosted AI and PATCH it to byom straight away
   *     (the documented way to switch an agent to your own webhook). A failed switch deletes it.
   */
  const createAgent = async (body) => {
    const pinned = aiModel ? { ai_model: aiModel } : {};
    let firstErr;
    try {
      return await lenient('/v1/agents', { ...body, ...pinned });
    } catch (err) {
      if (!unsupportedModel(err)) throw err;
      firstErr = err;
    }
    const models = await catalogue();
    const byom = models
      .filter((m) => String(m.provider_id).toLowerCase() === 'byom')
      .map((m) => m.model_id)
      .filter((id) => id !== aiModel);
    for (const id of byom) {
      try {
        return await lenient('/v1/agents', { ...body, ai_model: id });
      } catch (err) {
        if (!unsupportedModel(err)) throw err;
      }
    }

    // 2. Hosted first, then switch to byom.
    const { ai_provider: _p, screening_enabled, screening_fail_closed, ...hostedBody } = body;
    const hosted = models.find((m) => String(m.provider_id).toLowerCase() !== 'byom');
    let created;
    try {
      created = await lenient('/v1/agents', hostedBody);
    } catch (err) {
      if (!unsupportedModel(err) || !hosted) throw err;
      created = await lenient('/v1/agents', {
        ...hostedBody,
        ai_provider: hosted.provider_id,
        ai_model: hosted.model_id,
      });
    }
    const agentId = created?.json?.agent_id ?? created?.json?.id;
    if (!agentId) throw firstErr;
    try {
      await lenient(
        `/v1/agents/${agentId}`,
        {
          ai_provider: 'byom',
          webhook_url: body.webhook_url,
          ...(screening_enabled != null ? { screening_enabled, screening_fail_closed } : {}),
        },
        'PATCH',
      );
    } catch (err) {
      await providerFetch(`${base}/v1/agents/${agentId}`, {
        method: 'DELETE',
        headers: auth,
      }).catch(() => {});
      throw Object.assign(
        new Error(
          `Voicebip won’t create a webhook (BYOM) agent on this account (${err.message}). Ask Voicebip support to enable BYOM agents, or which ai_model to use for ai_provider "byom" (then set it in Admin → Voice → Voicebip → AI model).`,
        ),
        { status: 400, permanent: true, body: err.body },
      );
    }
    return created;
  };

  return {
    provider: 'voicebip',
    dialect: 'byom',
    canRecordLiveCalls: false,
    countries: ['NG'],
    own,
    hasSigningSecret: Boolean(signingSecret),
    async testConnection() {
      const { json: bal } = await providerFetch(`${base}/v1/billing/balance`, { headers: auth });
      return {
        ok: true,
        balance:
          bal?.balance_kobo != null
            ? { amount: Number(bal.balance_kobo) / 100, currency: bal.currency ?? 'NGN' }
            : null,
      };
    },
    /** A new webhook signing secret for the Voicebip workspace (shown once by Voicebip). */
    async rotateSigningSecret() {
      const { json: r } = await post('/v1/workspace/signing-secret/rotate', {});
      if (!r?.signing_secret) throw new Error('Voicebip did not return a signing secret');
      return r.signing_secret;
    },
    verifyWebhook({ headers, rawBody }) {
      return verifyVoicebipSignature({ secrets: [signingSecret], headers, rawBody });
    },
    async searchNumbers({ country = 'NG', areaCode, limit = 8 }) {
      if (country !== 'NG') return [];
      const q = new URLSearchParams({
        type: numberType,
        country_code: country,
        page_size: String(limit),
      });
      if (areaCode) q.set('area_code', String(areaCode).replace(/^0/, ''));
      const { json: r } = await providerFetch(`${base}/v1/numbers/available?${q}`, {
        headers: auth,
      });
      return (r?.numbers ?? [])
        .filter((n) => n.e164 && (!n.channels?.length || n.channels.includes('voice')))
        .slice(0, limit)
        .map((n) => ({
          e164: n.e164,
          friendlyName: n.e164,
          locality: 'Nigeria',
          capabilities: { voice: true, sms: false, mms: false },
          providerId: n.number_id,
        }));
    },
    /** Create the number's BYOM agent (webhook = ours), then attach the number to it. */
    async buyNumber(e164, { byomUrl, name, providerId, greeting, voice }) {
      const tts = voice || ttsVoice;
      const { json: agent } = await createAgent({
        display_name: String(name ?? `Receptionist ${e164}`).slice(0, 120),
        ai_provider: 'byom',
        webhook_url: byomUrl,
        language,
        ...(tts ? { tts_voice: tts } : {}),
        // Outbound calls open with this line; inbound calls get ours from the screening request.
        ...(greeting ? { greeting_text: greeting } : {}),
        screening_enabled: true,
        screening_fail_closed: false,
      });
      const agentId = agent?.agent_id ?? agent?.id;
      if (!agentId) throw new Error('Voicebip did not return an agent id');
      let number;
      try {
        ({ json: number } = providerId
          ? await post('/v1/numbers', {
              number_id: providerId,
              agent_id: agentId,
              channels: ['voice'],
            })
          : await post('/v1/numbers/auto', {
              agent_id: agentId,
              type: numberType,
              country_code: 'NG',
              channels: ['voice'],
            }));
      } catch (err) {
        await providerFetch(`${base}/v1/agents/${agentId}`, {
          method: 'DELETE',
          headers: auth,
        }).catch(() => {});
        throw err;
      }
      return {
        sid: number?.number_id ?? providerId,
        e164: number?.e164 ?? e164,
        meta: { agentId },
      };
    },
    async releaseNumber(row) {
      const meta = json(row.provider_meta);
      await providerFetch(`${base}/v1/numbers/${row.provider_sid}`, {
        method: 'DELETE',
        headers: auth,
      }).catch((err) => {
        if (err.status !== 404) throw err;
      });
      if (meta.agentId)
        await providerFetch(`${base}/v1/agents/${meta.agentId}`, {
          method: 'DELETE',
          headers: auth,
        }).catch(() => {});
    },
    /** Outbound call from the number's agent; each turn hits `webhookUrl`. */
    async call({ to, from, number, webhookUrl }) {
      const meta = json(number?.provider_meta);
      if (!meta.agentId) throw new Error('This Voicebip number has no agent');
      const { json: c } = await post('/v1/calls', {
        agent_id: meta.agentId,
        from_number: from,
        to_number: to,
        ...(webhookUrl ? { webhook_url: webhookUrl } : {}),
      });
      return { sid: c?.call_id ?? null };
    },
    async endCall(callId) {
      await providerFetch(`${base}/v1/calls/${callId}`, { method: 'DELETE', headers: auth }).catch(
        () => {},
      );
    },
    /** The TTS voices this account can use (GET /v1/voice/models): [{ id, name, provider, isDefault }]. */
    async listVoices() {
      const { json: r } = await providerFetch(`${base}/v1/voice/models`, { headers: auth });
      return (r?.voices ?? [])
        .filter((v) => v?.voice_id)
        .map((v) => ({
          id: String(v.voice_id),
          name: String(v.display_name || v.voice_id),
          provider: String(v.provider ?? ''),
          isDefault: Boolean(v.is_platform_default),
        }));
    },
    /** Change the voice a line's agent speaks with ('' = the platform default). */
    async setVoice(row, voiceId) {
      const meta = json(row?.provider_meta);
      if (!meta.agentId) return false;
      await post(`/v1/agents/${meta.agentId}`, { tts_voice: voiceId ?? '' }, 'PATCH');
      return true;
    },
    async updateNumber() {},
    async updateCall() {
      throw new Error('Voicebip calls are steered by the webhook reply');
    },
    async startRecording() {
      return false;
    },
    async fetchRecording() {
      throw Object.assign(new Error('Voicebip recordings aren’t available'), { permanent: true });
    },
  };
}
