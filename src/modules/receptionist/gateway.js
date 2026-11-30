/**
 * Is the realtime voice engine available for this workspace, and the signed
 * token the voice-gateway uses to fetch a call's session config (D-065).
 */
import crypto from 'node:crypto';
import { env } from '../../config/env.js';
import { getSetting } from '../platform/settings.service.js';
import { platformKey, workspaceKey } from '../ai/resolve.js';
import { globalKeyStatus } from '../ai/metering.js';

export function gatewaySecret() {
  return env.VOICE_GATEWAY_SECRET || env.SESSION_SECRET;
}

export function streamToken(callPublicId, ttlS = 4 * 3600) {
  const exp = Math.floor(Date.now() / 1000) + ttlS;
  const sig = crypto
    .createHmac('sha256', gatewaySecret())
    .update(`${callPublicId}.${exp}`)
    .digest('base64url');
  return `${exp}.${sig}`;
}

export function verifyStreamToken(callPublicId, token) {
  const [exp, sig] = String(token ?? '').split('.');
  if (!exp || !sig || Number(exp) < Date.now() / 1000) return false;
  const want = Buffer.from(
    crypto
      .createHmac('sha256', gatewaySecret())
      .update(`${callPublicId}.${exp}`)
      .digest('base64url'),
  );
  const got = Buffer.from(sig);
  return want.length === got.length && crypto.timingSafeEqual(want, got);
}

/** wss:// URL of the media-stream endpoint, or null. */
export async function gatewayUrl() {
  if (env.VOICE_GATEWAY_MODE === 'off') return null;
  if (env.VOICE_GATEWAY_MODE === 'external') {
    const cfg = await getSetting('voice');
    const u = env.VOICE_GATEWAY_URL || cfg.gatewayUrl;
    return u ? u.replace(/^http/, 'ws').replace(/\/$/, '') + '/stream' : null;
  }
  return `${env.APP_URL.replace(/^http/, 'ws').replace(/\/$/, '')}/voice/stream`;
}

/** The OpenAI key the realtime session uses: the workspace's own, else the platform's (quota permitting). */
export async function realtimeKey(ws) {
  const own = await workspaceKey(ws.id, 'openai');
  if (own) return { key: own, keySource: 'own' };
  const platform = await platformKey('openai');
  if (platform && (await globalKeyStatus(ws)).allowed)
    return { key: platform, keySource: 'global' };
  return null;
}

export async function realtimeAvailable(ws, s) {
  if (s.engine === 'ivr' || env.DEMO_MODE === 'on') return false;
  const cfg = await getSetting('voice');
  if (!cfg.realtime.enabled) return false;
  if (!(await gatewayUrl())) return false;
  return Boolean(await realtimeKey(ws));
}
