/**
 * Gupshup Partner (D-085): the platform owner's Gupshup partner account onboards each business.
 *
 * The business only types its WhatsApp number. We create a Gupshup app for it under the partner
 * account, hand it Gupshup's embedded signup link (Facebook login + number verification, run by
 * Gupshup for Meta), and when the app goes live we point its callbacks at our webhook and send
 * through the partner API. Docs: https://partner-docs.gupshup.io
 *
 * Partner calls (create app, signup link, app details) use the partner token from
 *   POST {base}/partner/account/login           (form: email, secret = client secret; 24 h)
 * or, when only a Universal Token is saved, `Authorization: Bearer <UT>`.
 * App calls (callbacks, send, templates) try, in order:
 *   1. the Universal Token        `Authorization: Bearer <UT>` (pasted, or minted with
 *                                  POST {base}/partner/{partnerId}/auth/token, 60 days)
 *   2. the legacy Partner App Token (raw `Authorization`, from the Partner Portal)
 *   3. the app's own access token  GET {base}/partner/app/{appId}/token (older partner accounts)
 *
 * Create app:   POST {base}/partner/app                                    (form: name, templateMessaging…)
 * Signup link:  GET  {base}/partner/app/{appId}/onboarding/embed/link        (valid 5 days)
 * Details:      GET  {base}/partner/app/{appId}/details                      (appDetails.live / phone)
 * Callbacks:    POST {base}/partner/app/{appId}/subscription                 (version 2: our Gupshup parser)
 * Send:         POST {base}/partner/app/{appId}/v3/message                   (Cloud API JSON)
 * Templates:    GET/POST {base}/partner/app/{appId}/templates
 *
 * Test mode (admin switch, Demo Mode only): no Gupshup calls at all; the "signup link" is our own
 * page that finishes the signup, and messages go to the demo outbox.
 */
import crypto from 'node:crypto';
import { providerFetch, providerFetchBinary, formBody } from '../http.js';
import { waPayload } from './meta.js';
import { gupshupTemplateForm } from './gupshup.js';
import { mockChannelDriver } from './mock.js';

const digits = (n) => String(n ?? '').replace(/\D/g, '');
export const partnerBase = (cfg) =>
  String(cfg?.baseUrl || 'https://partner.gupshup.io')
    .trim()
    .replace(/\/+$/, '');

/** Credentials the platform admin saved (decrypted secrets + settings). */
export function partnerReady(cfg, secrets) {
  return Boolean(secrets.universalToken || (cfg?.email && secrets.clientSecret));
}

/* ------------------------------ tokens ------------------------------ */

let partnerTokenCache = { key: null, token: null, until: 0 };
let utCache = { key: null, token: null, until: 0 };
const appTokenCache = new Map();
export function resetPartnerTokens() {
  partnerTokenCache = { key: null, token: null, until: 0 };
  utCache = { key: null, token: null, until: 0 };
  appTokenCache.clear();
}

const fingerprint = (...parts) =>
  crypto.createHash('sha256').update(parts.join('\n')).digest('hex').slice(0, 16);

/**
 * A Gupshup partner client.
 * @param {object} cfg       settings messaging.gupshupPartner
 * @param {object} secrets   { clientSecret, universalToken, appToken }
 * @param {object} [hooks]   { saveUniversalToken(token, untilMs) } to keep a minted UT
 */
export function gupshupPartner(cfg, secrets, hooks = {}) {
  const base = partnerBase(cfg);

  async function partnerToken() {
    if (!cfg.email || !secrets.clientSecret) return null;
    const key = fingerprint(base, cfg.email, secrets.clientSecret);
    if (partnerTokenCache.key === key && partnerTokenCache.until > Date.now())
      return partnerTokenCache.token;
    const { json } = await providerFetch(`${base}/partner/account/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: formBody({ email: cfg.email, secret: secrets.clientSecret }),
    });
    if (!json?.token) throw new Error('Gupshup partner login returned no token');
    partnerTokenCache = { key, token: json.token, until: Date.now() + 23 * 3600_000 };
    return json.token;
  }

  /** The Universal Token: the saved one, or one we mint (needs partner ID + client secret). */
  async function universalToken() {
    if (secrets.universalToken) return secrets.universalToken;
    if (!cfg.partnerId || !cfg.email || !secrets.clientSecret) return null;
    const key = fingerprint(base, cfg.partnerId, cfg.email, secrets.clientSecret);
    if (utCache.key === key && utCache.until > Date.now()) return utCache.token;
    try {
      const { json } = await providerFetch(
        `${base}/partner/${encodeURIComponent(cfg.partnerId)}/auth/token`,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/x-www-form-urlencoded',
            accept: 'application/json',
          },
          body: formBody({
            email: cfg.email,
            clientSecret: secrets.clientSecret,
            name: `platform-${Date.now()}`,
          }),
        },
      );
      if (!json?.token) return null;
      const until = Date.now() + 59 * 86_400_000;
      utCache = { key, token: json.token, until };
      await hooks.saveUniversalToken?.(json.token, until);
      return json.token;
    } catch {
      // UT minting may be off for this partner (403): fall back to the other tokens.
      utCache = { key, token: null, until: Date.now() + 3600_000 };
      return null;
    }
  }

  /** Header for partner-level calls. */
  async function partnerHeaders() {
    const token = await partnerToken();
    if (token) return { token };
    const ut = await universalToken();
    if (ut) return { authorization: `Bearer ${ut}` };
    throw new Error('Gupshup partner credentials are missing');
  }

  async function legacyAppToken(appId) {
    const cached = appTokenCache.get(appId);
    if (cached && cached.until > Date.now()) return cached.token;
    const token = await partnerToken();
    if (!token) return null;
    const { json } = await providerFetch(
      `${base}/partner/app/${encodeURIComponent(appId)}/token/`,
      { headers: { token, accept: 'application/json' } },
    );
    const t = json?.token?.token ?? null;
    if (t) appTokenCache.set(appId, { token: t, until: Date.now() + 12 * 3600_000 });
    return t;
  }

  /** App-level call with the first token Gupshup accepts. */
  async function appCall(appId, path, { method = 'GET', headers = {}, body } = {}) {
    const url = `${base}/partner/app/${encodeURIComponent(appId)}${path}`;
    const tries = [
      async () => {
        const ut = await universalToken();
        return ut && `Bearer ${ut}`;
      },
      async () => secrets.appToken || null,
      async () => legacyAppToken(appId),
    ];
    let last;
    for (const t of tries) {
      let auth;
      try {
        auth = await t();
      } catch (err) {
        last = err;
        continue;
      }
      if (!auth) continue;
      try {
        return await providerFetch(url, {
          method,
          headers: { accept: 'application/json', ...headers, authorization: auth },
          body,
        });
      } catch (err) {
        last = err;
        if (err.status !== 401 && err.status !== 403) throw err;
      }
    }
    throw last ?? new Error('No Gupshup token is set up for app calls');
  }

  return {
    base,
    partnerHeaders,
    appCall,

    /** Checks the saved credentials (admin "Test connection"). */
    async verify() {
      const h = await partnerHeaders();
      // Any partner-scoped read proves the token; the app list is cheap.
      // This endpoint documents the partner token as a raw Authorization header.
      const { json } = await providerFetch(`${base}/partner/account/api/partnerApps?pageSize=1`, {
        headers: {
          accept: 'application/json',
          ...h,
          ...(h.token ? { authorization: h.token } : {}),
        },
      });
      const apps = json?.partnerAppsList ?? json?.apps ?? [];
      return { ok: true, apps: Array.isArray(apps) ? apps.length : null };
    },

    /** Creates the business's app. Gupshup app names: 6–150 letters/digits, unique. */
    async createApp(name) {
      const h = await partnerHeaders();
      const { json } = await providerFetch(`${base}/partner/app`, {
        method: 'POST',
        headers: {
          ...h,
          'content-type': 'application/x-www-form-urlencoded',
          accept: 'application/json',
        },
        body: formBody({
          name,
          templateMessaging: 'true',
          disableOptinPrefUrl: 'true',
          walletId: cfg.walletId || undefined,
        }),
      });
      const appId = json?.appId ?? json?.app?.id ?? null;
      if (!appId) throw new Error('Gupshup created no app');
      return { appId };
    },

    /** Gupshup's signup page for this app (Facebook login + number verification). */
    async signupLink(appId, { user, lang = 'en', regenerate = false }) {
      const h = await partnerHeaders();
      const q = new URLSearchParams({
        regenerate: String(Boolean(regenerate)),
        user: String(user ?? '').slice(0, 60),
        lang,
      });
      const { json } = await providerFetch(
        `${base}/partner/app/${encodeURIComponent(appId)}/onboarding/embed/link?${q}`,
        { headers: { ...h, accept: 'application/json' } },
      );
      if (!json?.link) throw new Error(json?.message ?? 'Gupshup returned no signup link');
      return json.link;
    },

    /** { live, phone, name } for the app. */
    async appStatus(appId) {
      const h = await partnerHeaders();
      const { json } = await providerFetch(
        `${base}/partner/app/${encodeURIComponent(appId)}/details`,
        { headers: { ...h, accept: 'application/json' } },
      );
      const d = json?.appDetails ?? {};
      return {
        live: Boolean(d.live) && !d.stopped,
        phone: d.phone ? `+${digits(d.phone)}` : null,
        name: d.name ?? null,
      };
    },

    /** Points the app's callbacks (Gupshup v2 format) at our webhook. */
    async setCallbacks(appId, url, secret) {
      await appCall(appId, '/subscription', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: formBody({
          modes: 'MESSAGE,SENT,DELIVERED,READ,FAILED',
          tag: 'platform',
          url,
          version: '2',
          showOnUI: 'false',
          meta: JSON.stringify({ 'X-Gupshup-Webhook-Secret': secret }),
        }),
      }).catch(async (err) => {
        // The tag already exists (reconnect): Gupshup answers 4xx; the existing one keeps working
        // only if it points at the same URL, so surface anything else.
        if (!/already exists|duplicate/i.test(err.message)) throw err;
      });
    },
  };
}

/** Driver for a connected partner app (creds: { appId, appName, phone, demo? }). */
export function gupshupPartnerDriver(creds, partner) {
  if (creds.demo) {
    const mock = mockChannelDriver('whatsapp');
    return {
      ...mock,
      async check() {
        return { address: creds.phone ?? null, name: creds.businessName ?? 'Demo' };
      },
    };
  }
  const json = { 'content-type': 'application/json' };
  return {
    kind: 'whatsapp',
    async send(msg) {
      const { json: r } = await partner.appCall(creds.appId, '/v3/message', {
        method: 'POST',
        headers: json,
        body: JSON.stringify(waPayload(msg)),
      });
      const id = r?.messages?.[0]?.id ?? r?.messageId ?? null;
      if (!id && r?.status === 'error')
        throw Object.assign(new Error(r.message ?? 'Gupshup refused the message'), {
          permanent: true,
        });
      return { externalId: id };
    },
    async markRead() {},
    async fetchMedia(ref) {
      // Inbound media links from Gupshup are pre-signed.
      return providerFetchBinary(ref, {});
    },
    async createTemplate(t) {
      const { json: r } = await partner.appCall(creds.appId, '/templates', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: formBody(gupshupTemplateForm(t)),
      });
      return {
        externalId: r?.template?.id ?? null,
        status: String(r?.template?.status ?? 'pending').toLowerCase(),
      };
    },
    async templateStatuses() {
      const { json: r } = await partner.appCall(creds.appId, '/templates');
      return (r?.templates ?? []).map((x) => ({
        name: x.elementName,
        language: x.languageCode,
        status: String(x.status ?? '').toLowerCase(),
        category: x.category,
        body: x.data ?? null,
        reason: x.reason ?? null,
        externalId: x.id,
      }));
    },
    async check() {
      const s = await partner.appStatus(creds.appId);
      if (!s.live) throw new Error('This number hasn’t finished WhatsApp signup yet');
      return { address: s.phone ?? creds.phone ?? null, name: creds.businessName ?? s.name };
    },
  };
}
