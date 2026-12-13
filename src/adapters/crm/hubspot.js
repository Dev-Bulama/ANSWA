/**
 * HubSpot CRM (D-125): OAuth with the platform's HubSpot app (legacy private apps can no longer be
 * created since Oct 2026), contacts through the date-versioned CRM API (`/crm/objects/<version>/contacts`).
 *
 *   authUrl({ redirectUri, state })        → https://app.hubspot.com/oauth/authorize?…
 *   exchange(code, redirectUri)            → { accessToken, refreshToken, expiresAt, hubId }
 *   refresh(refreshToken, redirectUri)     → same shape (access tokens last 30 minutes)
 *   upsertContacts(token, contacts)        → batch upsert by email, 100 per request
 *   modifiedContacts(token, { since, after }) → { results, after } (search, lastmodifieddate GT since)
 *
 * Tests swap the driver with setCrmDriverFactory, or HTTP with setProviderFetch.
 */
import { getSetting, getSecret } from '../../modules/platform/settings.service.js';
import { providerFetch } from '../http.js';

let override = null;
export function setCrmDriverFactory(fn) {
  override = fn;
}

export const CONTACT_PROPS = [
  'email',
  'firstname',
  'lastname',
  'phone',
  'company',
  'city',
  'lastmodifieddate',
];

export async function hubspotDriver({ demo = false } = {}) {
  if (override) return override({ demo });
  if (demo) return demoHubspotDriver();
  const cfg = (await getSetting('integrations')).hubspot;
  return hubspotClient(cfg, await getSecret('integrations.hubspot.clientSecret'));
}

export function hubspotClient(cfg, clientSecret) {
  const api = cfg.apiBase.replace(/\/+$/, '');
  const objects = `${api}/crm/objects/${cfg.apiVersion}/contacts`;
  const tokens = async (form) => {
    const { json } = await providerFetch(`${api}/oauth/v3/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: cfg.clientId,
        client_secret: clientSecret ?? '',
        ...form,
      }).toString(),
    });
    if (!json?.access_token) throw new Error('HubSpot did not return an access token');
    return {
      accessToken: json.access_token,
      refreshToken: json.refresh_token ?? form.refresh_token ?? null,
      expiresAt: Date.now() + (Number(json.expires_in) || 1800) * 1000,
      hubId: json.hub_id ?? null,
    };
  };
  const call = async (url, token, body) =>
    (
      await providerFetch(url, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
    ).json ?? {};
  return {
    demo: false,
    authUrl({ redirectUri, state }) {
      const q = new URLSearchParams({
        client_id: cfg.clientId,
        redirect_uri: redirectUri,
        scope: cfg.scopes.join(' '),
        state,
      });
      return `${cfg.authBase.replace(/\/+$/, '')}/oauth/authorize?${q}`;
    },
    exchange(code, redirectUri) {
      return tokens({ grant_type: 'authorization_code', redirect_uri: redirectUri, code });
    },
    refresh(refreshToken, redirectUri) {
      return tokens({
        grant_type: 'refresh_token',
        redirect_uri: redirectUri,
        refresh_token: refreshToken,
      });
    },
    async upsertContacts(token, contacts) {
      let n = 0;
      for (let i = 0; i < contacts.length; i += 100) {
        const inputs = contacts.slice(i, i + 100).map((c) => ({
          id: c.email,
          idProperty: 'email',
          properties: Object.fromEntries(
            Object.entries(c).filter(([k, v]) => k !== 'email' && v != null && v !== ''),
          ),
        }));
        const r = await call(`${objects}/batch/upsert`, token, { inputs });
        n += r.results?.length ?? inputs.length;
      }
      return n;
    },
    async modifiedContacts(token, { since, after = null }) {
      const r = await call(`${objects}/search`, token, {
        filterGroups: [
          {
            filters: [
              {
                propertyName: 'lastmodifieddate',
                operator: 'GT',
                value: String(new Date(since).getTime()),
              },
            ],
          },
        ],
        sorts: [{ propertyName: 'lastmodifieddate', direction: 'ASCENDING' }],
        properties: CONTACT_PROPS,
        limit: 100,
        ...(after ? { after } : {}),
      });
      return {
        results: (r.results ?? []).map((x) => ({ id: String(x.id), ...x.properties })),
        after: r.paging?.next?.after ?? null,
      };
    },
  };
}

/** Demo Mode: a pretend HubSpot account with two contacts; pushes are accepted and counted. */
export function demoHubspotDriver() {
  return {
    demo: true,
    authUrl() {
      return null;
    },
    async exchange() {
      return {
        accessToken: 'demo',
        refreshToken: 'demo',
        expiresAt: Date.now() + 3600e3,
        hubId: 1,
      };
    },
    async refresh() {
      return this.exchange();
    },
    async upsertContacts(_t, contacts) {
      return contacts.length;
    },
    async modifiedContacts(_t, { since, after }) {
      if (after) return { results: [], after: null };
      const now = new Date().toISOString();
      return {
        results:
          new Date(since).getTime() > 0
            ? []
            : [
                {
                  id: 'demo-1',
                  email: 'chidi.okafor@example.com',
                  firstname: 'Chidi',
                  lastname: 'Okafor',
                  phone: '+2348030000101',
                  company: 'Okafor Logistics',
                  lastmodifieddate: now,
                },
                {
                  id: 'demo-2',
                  email: 'amina.bello@example.com',
                  firstname: 'Amina',
                  lastname: 'Bello',
                  phone: null,
                  company: 'Bello Foods',
                  lastmodifieddate: now,
                },
              ],
        after: null,
      };
    },
  };
}
