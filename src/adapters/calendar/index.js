/**
 * Calendar adapters for two-way booking sync. Google Calendar via OAuth
 * (client id/secret in platform settings, refresh token per staff member),
 * and a demo calendar with a few busy blocks for Demo Mode.
 */
import { formBody, providerFetch } from '../http.js';
import { decrypt } from '../../lib/crypto.js';

let override = null;
export function setCalendarDriverFactory(fn) {
  override = fn;
}

export function googleOAuth(cfg, clientSecret) {
  return {
    authUrl({ redirectUri, state }) {
      const q = new URLSearchParams({
        client_id: cfg.clientId,
        redirect_uri: redirectUri,
        response_type: 'code',
        scope: cfg.calendarScope,
        access_type: 'offline',
        prompt: 'consent',
        include_granted_scopes: 'true',
        state,
      });
      return `${cfg.authUrl}?${q}`;
    },
    async exchange(code, redirectUri) {
      const { json } = await providerFetch(cfg.tokenUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: formBody({
          code,
          client_id: cfg.clientId,
          client_secret: clientSecret,
          redirect_uri: redirectUri,
          grant_type: 'authorization_code',
        }),
      });
      if (!json?.refresh_token)
        throw new Error(
          'Google didn’t return offline access. Remove the app’s access in your Google account and try again.',
        );
      return {
        refreshToken: json.refresh_token,
        accessToken: json.access_token,
        expiresAt: Date.now() + (json.expires_in ?? 3600) * 1000,
      };
    },
  };
}

export function googleCalendarDriver(cfg, clientSecret, creds, calendarId = 'primary') {
  const base = cfg.calendarBase.replace(/\/+$/, '');
  let token = null;
  let tokenExp = 0;
  const auth = async () => {
    if (token && Date.now() < tokenExp - 60_000) return token;
    const { json } = await providerFetch(cfg.tokenUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: formBody({
        client_id: cfg.clientId,
        client_secret: clientSecret,
        refresh_token: creds.refreshToken,
        grant_type: 'refresh_token',
      }),
    });
    token = json.access_token;
    tokenExp = Date.now() + (json.expires_in ?? 3600) * 1000;
    return token;
  };
  const call = async (method, path, body) =>
    providerFetch(`${base}${path}`, {
      method,
      headers: { authorization: `Bearer ${await auth()}`, 'content-type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
  const cal = encodeURIComponent(calendarId);
  const eventBody = (e) => ({
    summary: e.summary,
    description: e.description,
    location: e.location ?? undefined,
    start: { dateTime: new Date(e.start).toISOString() },
    end: { dateTime: new Date(e.end).toISOString() },
    extendedProperties: { private: { bookingId: e.bookingId } },
  });
  return {
    provider: 'google',
    async account() {
      const { json } = await call('GET', `/calendars/${cal}`);
      return { email: json?.id ?? null, timeZone: json?.timeZone ?? null };
    },
    async createEvent(e) {
      const { json } = await call('POST', `/calendars/${cal}/events`, eventBody(e));
      return json.id;
    },
    async updateEvent(id, e) {
      await call('PATCH', `/calendars/${cal}/events/${encodeURIComponent(id)}`, eventBody(e));
    },
    async deleteEvent(id) {
      await call('DELETE', `/calendars/${cal}/events/${encodeURIComponent(id)}`).catch((err) => {
        if (err.status !== 404 && err.status !== 410) throw err;
      });
    },
    /** Event as Google has it now (null if deleted). */
    async getEvent(id) {
      try {
        const { json } = await call('GET', `/calendars/${cal}/events/${encodeURIComponent(id)}`);
        if (json.status === 'cancelled') return null;
        return {
          start: new Date(json.start?.dateTime ?? json.start?.date),
          end: new Date(json.end?.dateTime ?? json.end?.date),
        };
      } catch (err) {
        if (err.status === 404 || err.status === 410) return null;
        throw err;
      }
    },
    async busy(timeMin, timeMax) {
      const { json } = await call('POST', '/freeBusy', {
        timeMin: timeMin.toISOString(),
        timeMax: timeMax.toISOString(),
        items: [{ id: calendarId }],
      });
      return (json?.calendars?.[calendarId]?.busy ?? []).map((b) => ({
        start: new Date(b.start),
        end: new Date(b.end),
      }));
    },
  };
}

/** Demo calendar: remembers events in memory and reports a lunch meeting every weekday. */
const demoEvents = new Map();
export function demoCalendarDriver() {
  return {
    provider: 'demo',
    async account() {
      return { email: 'demo-calendar@calendar.example', timeZone: null };
    },
    async createEvent(e) {
      const id = `demo_${Math.random().toString(36).slice(2, 10)}`;
      demoEvents.set(id, { start: new Date(e.start), end: new Date(e.end) });
      return id;
    },
    async updateEvent(id, e) {
      demoEvents.set(id, { start: new Date(e.start), end: new Date(e.end) });
    },
    async deleteEvent(id) {
      demoEvents.delete(id);
    },
    async getEvent(id) {
      return demoEvents.get(id) ?? { start: null, end: null, unknown: true };
    },
    async busy(timeMin, timeMax) {
      const out = [];
      for (let d = new Date(timeMin); d < timeMax; d = new Date(d.getTime() + 86400_000)) {
        const day = d.getUTCDay();
        if (day === 0 || day === 6) continue;
        const s = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 12, 0));
        out.push({ start: s, end: new Date(s.getTime() + 3600_000) });
      }
      return out;
    },
  };
}

export async function calendarDriver(conn, cfg, clientSecret) {
  if (override) return override(conn);
  if (conn.provider === 'demo') return demoCalendarDriver();
  const creds = conn.credentials_enc ? JSON.parse(decrypt(conn.credentials_enc)) : {};
  return googleCalendarDriver(cfg, clientSecret, creds, conn.calendar_id || 'primary');
}
