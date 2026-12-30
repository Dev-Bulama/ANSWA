/**
 * ElevenLabs Agents (D-217): the voice AI that answers and places phone calls over a SIP trunk.
 *
 *   check()                                   → { ok, name } (GET /v1/user)
 *   createAgent(config) / updateAgent(id, config) / deleteAgent(id)
 *   importSipNumber({ e164, label, outbound, inbound }) → { id }   (POST /v1/convai/phone-numbers)
 *   assignAgent(phoneId, agentId|null) / deletePhoneNumber(phoneId)
 *   outboundCall({ agentId, phoneId, to, firstMessage, variables }) → { conversationId }
 *   conversations({ agentId, afterUnix }) → [{ id, status, startUnix }]
 *   conversation(id) → normalised { id, status, direction, external, agentNumber, startUnix,
 *                                   durationS, transcript: [{ role, text, at }], summary, successful }
 *
 * Shapes follow ElevenLabs' docs: agent config in `conversation_config.agent.prompt` with webhook
 * `tools` and `built_in_tools` (end_call, transfer_to_number); SIP trunk numbers imported with
 * provider `sip_trunk` + `outbound_trunk_config { address, transport, media_encryption,
 * credentials }`; outbound calls via POST /v1/convai/sip-trunk/outbound-call. Inbound calls reach
 * ElevenLabs at sip:<number>@<sipHost> (set at the SIP provider). Model names, voice and base URL
 * come from settings `voice.elevenlabs`. Tests swap with setElevenLabsFactory or setProviderFetch.
 */
import crypto from 'node:crypto';
import { providerFetch } from '../http.js';

let override = null;
export function setElevenLabsFactory(fn) {
  override = fn;
}

/** ElevenLabs errors come as { detail: { message } } or { detail: "…" }: say them plainly. */
export function explainElevenLabsError(err) {
  const d = err?.body?.detail;
  const msg = typeof d === 'string' ? d : (d?.message ?? err?.message ?? 'ElevenLabs refused');
  if (err?.status === 401) return 'ElevenLabs rejected the API key. Check it and try again.';
  if (/quota|credits|insufficient/i.test(msg))
    return 'The ElevenLabs account has run out of credits. Top it up in ElevenLabs, then try again.';
  if (/permission|scope/i.test(msg))
    return 'The ElevenLabs API key doesn’t have permission for voice agents. Create a key with full access to Agents.';
  return String(msg)
    .replace(/^\d{3}\s+/, '')
    .slice(0, 300);
}

/** Verify ElevenLabs-Signature "t=<unix>,v0=<hex>" over `${t}.${rawBody}` (30-minute window). */
export function verifyElevenLabsSignature(raw, header, secret, now = Date.now()) {
  if (!secret || !header) return false;
  const parts = Object.fromEntries(
    String(header)
      .split(',')
      .map((p) => p.trim().split('='))
      .filter((p) => p.length === 2),
  );
  const t = Number(parts.t);
  if (!t || Math.abs(now / 1000 - t) > 1800 || !parts.v0) return false;
  const want = crypto.createHmac('sha256', secret).update(`${t}.${raw}`).digest('hex');
  const a = Buffer.from(want);
  const b = Buffer.from(String(parts.v0));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function signElevenLabs(raw, secret, t = Math.floor(Date.now() / 1000)) {
  return `t=${t},v0=${crypto.createHmac('sha256', secret).update(`${t}.${raw}`).digest('hex')}`;
}

/** Normalise a conversation detail response. */
export function normaliseConversation(c) {
  const meta = c?.metadata ?? {};
  const phone = meta.phone_call ?? {};
  return {
    id: c?.conversation_id,
    agentId: c?.agent_id ?? null,
    status: c?.status ?? 'done',
    direction: phone.direction === 'outbound' ? 'outbound' : 'inbound',
    external: phone.external_number ?? null,
    agentNumber: phone.agent_number ?? null,
    startUnix: Number(meta.start_time_unix_secs ?? 0) || null,
    durationS: Number(meta.call_duration_secs ?? 0) || 0,
    transcript: (c?.transcript ?? [])
      .filter((t) => t?.message)
      .map((t) => ({
        role: t.role === 'agent' ? 'ai' : 'caller',
        text: String(t.message),
        at: t.time_in_call_secs ?? null,
      })),
    summary: c?.analysis?.transcript_summary ?? null,
    successful: c?.analysis?.call_successful ?? null,
  };
}

export function elevenLabsClient({ apiKey, apiBase = 'https://api.elevenlabs.io' }) {
  const base = String(apiBase).replace(/\/$/, '');
  const call = async (path, { method = 'GET', body } = {}) => {
    try {
      const { json } = await providerFetch(`${base}${path}`, {
        method,
        headers: { 'xi-api-key': apiKey, 'content-type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined,
        timeoutMs: 25_000,
      });
      return json ?? {};
    } catch (err) {
      const e = new Error(explainElevenLabsError(err));
      e.status = err.status;
      e.permanent = err.permanent;
      throw e;
    }
  };
  return {
    provider: 'elevenlabs',
    async check() {
      const u = await call('/v1/user');
      return { ok: true, name: u?.first_name ?? u?.subscription?.tier ?? 'ElevenLabs' };
    },
    async createAgent(config) {
      const r = await call('/v1/convai/agents/create', { method: 'POST', body: config });
      return { id: r.agent_id };
    },
    async updateAgent(id, config) {
      await call(`/v1/convai/agents/${encodeURIComponent(id)}`, { method: 'PATCH', body: config });
      return { id };
    },
    async deleteAgent(id) {
      await call(`/v1/convai/agents/${encodeURIComponent(id)}`, { method: 'DELETE' });
    },
    async importSipNumber({ e164, label, outbound, inbound = null }) {
      const r = await call('/v1/convai/phone-numbers', {
        method: 'POST',
        body: {
          provider: 'sip_trunk',
          phone_number: e164,
          label,
          outbound_trunk_config: {
            address: outbound.address,
            transport: outbound.transport ?? 'tcp',
            media_encryption: outbound.mediaEncryption ?? 'allowed',
            ...(outbound.username
              ? { credentials: { username: outbound.username, password: outbound.password ?? '' } }
              : {}),
          },
          ...(inbound
            ? {
                inbound_trunk_config: {
                  ...(inbound.allowedAddresses?.length
                    ? { allowed_addresses: inbound.allowedAddresses }
                    : {}),
                  ...(inbound.username
                    ? { credentials: { username: inbound.username, password: inbound.password } }
                    : {}),
                },
              }
            : {}),
        },
      });
      return { id: r.phone_number_id };
    },
    async assignAgent(phoneId, agentId) {
      await call(`/v1/convai/phone-numbers/${encodeURIComponent(phoneId)}`, {
        method: 'PATCH',
        body: { agent_id: agentId },
      });
    },
    async deletePhoneNumber(phoneId) {
      await call(`/v1/convai/phone-numbers/${encodeURIComponent(phoneId)}`, { method: 'DELETE' });
    },
    async outboundCall({ agentId, phoneId, to, firstMessage = null, variables = {} }) {
      const r = await call('/v1/convai/sip-trunk/outbound-call', {
        method: 'POST',
        body: {
          agent_id: agentId,
          agent_phone_number_id: phoneId,
          to_number: to,
          conversation_initiation_client_data: {
            ...(firstMessage
              ? { conversation_config_override: { agent: { first_message: firstMessage } } }
              : {}),
            dynamic_variables: variables,
          },
        },
      });
      if (r.success === false) {
        const e = new Error(r.message || 'The call couldn’t be started');
        e.permanent = true;
        throw e;
      }
      return { conversationId: r.conversation_id ?? null };
    },
    async conversations({ agentId, afterUnix = null }) {
      const q = new URLSearchParams({ agent_id: agentId, page_size: '100' });
      if (afterUnix) q.set('call_start_after_unix', String(afterUnix));
      const r = await call(`/v1/convai/conversations?${q}`);
      return (r.conversations ?? []).map((c) => ({
        id: c.conversation_id,
        status: c.status,
        startUnix: c.start_time_unix_secs ?? null,
      }));
    },
    async conversation(id) {
      return normaliseConversation(
        await call(`/v1/convai/conversations/${encodeURIComponent(id)}`),
      );
    },
  };
}

// ---------------- Demo Mode ----------------
// One shared in-memory store so agents, numbers and conversations survive between requests.
const demo = { agents: new Map(), numbers: new Map(), conversations: new Map(), n: 0 };
const demoId = (kind) => `${kind}_demo${Date.now().toString(36)}${(demo.n++).toString(36)}`;

/** Add a finished demo conversation (tests and the demo "test call"). */
export function addDemoConversation(c) {
  const id = c.id ?? demoId('conv');
  demo.conversations.set(id, { status: 'done', ...c, id });
  return id;
}

export function demoElevenLabs() {
  return {
    provider: 'elevenlabs',
    isMock: true,
    async check() {
      return { ok: true, name: 'Demo ElevenLabs' };
    },
    async createAgent(config) {
      const id = demoId('agent');
      demo.agents.set(id, config);
      return { id };
    },
    async updateAgent(id, config) {
      demo.agents.set(id, { ...(demo.agents.get(id) ?? {}), ...config });
      return { id };
    },
    async deleteAgent(id) {
      demo.agents.delete(id);
    },
    async importSipNumber({ e164, outbound }) {
      if (!outbound?.address) throw new Error('The SIP address is missing');
      const id = demoId('phnum');
      demo.numbers.set(id, { e164, agentId: null });
      return { id };
    },
    async assignAgent(phoneId, agentId) {
      const n = demo.numbers.get(phoneId) ?? {};
      demo.numbers.set(phoneId, { ...n, agentId });
    },
    async deletePhoneNumber(phoneId) {
      demo.numbers.delete(phoneId);
    },
    async outboundCall({ agentId, phoneId, to, firstMessage }) {
      const from = demo.numbers.get(phoneId)?.e164 ?? null;
      const id = addDemoConversation({
        agentId,
        direction: 'outbound',
        external: to,
        agentNumber: from,
        startUnix: Math.floor(Date.now() / 1000),
        durationS: 42,
        transcript: [
          { role: 'ai', text: firstMessage ?? 'Hello! This is a quick call from us.', at: 0 },
          { role: 'caller', text: 'Yes, I can hear you clearly. Thank you.', at: 6 },
          { role: 'ai', text: 'Wonderful. Have a lovely day. Goodbye!', at: 10 },
        ],
        summary: 'Test call: the person heard the AI receptionist clearly.',
        successful: 'success',
      });
      return { conversationId: id };
    },
    async conversations({ agentId }) {
      return [...demo.conversations.values()]
        .filter((c) => c.agentId === agentId)
        .map((c) => ({ id: c.id, status: c.status, startUnix: c.startUnix }));
    },
    async conversation(id) {
      const c = demo.conversations.get(id);
      if (!c) {
        const e = new Error('Conversation not found');
        e.status = 404;
        throw e;
      }
      return { transcript: [], summary: null, successful: null, durationS: 0, ...c };
    },
    /** Demo only: the agent config we were sent (tests check the tools). */
    agentConfig: (id) => demo.agents.get(id),
    numberOf: (id) => demo.numbers.get(id),
  };
}

/**
 * The client for a business: its own key, else the platform's key, else the demo client
 * (Demo Mode only). Returns null when nothing can answer.
 */
export function elevenLabsFor({ apiKey, apiBase, demoAllowed }) {
  if (override) return override({ apiKey, apiBase, demoAllowed });
  if (apiKey) return elevenLabsClient({ apiKey, apiBase });
  return demoAllowed ? demoElevenLabs() : null;
}
