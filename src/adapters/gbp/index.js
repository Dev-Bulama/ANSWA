/**
 * Google Business Profile (D-134): the business's Google listing. OAuth with the platform's Google
 * web client (the same one Calendar uses, scope business.manage), then:
 *
 *   authUrl({ redirectUri, state })          → Google consent URL (offline, refresh token)
 *   exchange(code, redirectUri) / refresh(rt) → { accessToken, refreshToken, expiresAt }
 *   locations(token)                          → [{ name: 'locations/1', account: 'accounts/9', title, address, hours }]
 *   reviews(token, loc)                       → [{ id, name, author, rating, body, postedAt, reply }]
 *   reply(token, loc, reviewId, comment)      → posts (or replaces) the public reply
 *   createPost(token, loc, { summary, url, imageUrl }) → { name, url }
 *   updateHours(token, loc, periods)          → periods [{ day: 'MONDAY', open: '09:00', close: '17:00' }]
 *
 * Endpoints (base URLs in settings `integrations.googleBusiness`): Account Management v1 (accounts),
 * Business Information v1 (locations, hours), and v4 for reviews and local posts. Google must approve
 * the platform's Cloud project for these APIs (Business Profile API access form) before they answer.
 * Tests swap the driver with setGbpDriverFactory, or HTTP with setProviderFetch.
 */
import crypto from 'node:crypto';
import { getSetting, getSecret } from '../../modules/platform/settings.service.js';
import { providerFetch } from '../http.js';

let override = null;
export function setGbpDriverFactory(fn) {
  override = fn;
}

export const STAR = { ONE: 1, TWO: 2, THREE: 3, FOUR: 4, FIVE: 5 };
export const DAYS = ['MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY', 'SUNDAY'];

export async function gbpDriver({ demo = false } = {}) {
  if (override) return override({ demo });
  if (demo) return demoGbpDriver();
  const all = await getSetting('integrations');
  return gbpClient(
    { ...all.googleBusiness, ...all.google },
    await getSecret('integrations.google.clientSecret'),
  );
}

const hhmm = (t) =>
  `${String(t?.hours ?? 0).padStart(2, '0')}:${String(t?.minutes ?? 0).padStart(2, '0')}`;
const toTime = (s) => {
  const [h, m] = String(s).split(':').map(Number);
  return m ? { hours: h, minutes: m } : { hours: h };
};

/** Google's regularHours.periods → our simple periods, and back. */
export const fromGoogleHours = (rh) =>
  (rh?.periods ?? []).map((p) => ({
    day: p.openDay,
    open: hhmm(p.openTime),
    close: hhmm(p.closeTime),
  }));
export const toGoogleHours = (periods) => ({
  periods: periods.map((p) => ({
    openDay: p.day,
    openTime: toTime(p.open),
    closeDay: p.close <= p.open ? DAYS[(DAYS.indexOf(p.day) + 1) % 7] : p.day,
    closeTime: toTime(p.close),
  })),
});

export function gbpClient(cfg, clientSecret) {
  const tokens = async (form) => {
    const { json } = await providerFetch(cfg.tokenUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: cfg.clientId,
        client_secret: clientSecret ?? '',
        ...form,
      }).toString(),
    });
    if (!json?.access_token) throw new Error('Google did not return an access token');
    return {
      accessToken: json.access_token,
      refreshToken: json.refresh_token ?? form.refresh_token ?? null,
      expiresAt: Date.now() + (Number(json.expires_in) || 3600) * 1000,
    };
  };
  const call = async (url, token, { method = 'GET', body } = {}) =>
    (
      await providerFetch(url, {
        method,
        headers: {
          authorization: `Bearer ${token}`,
          ...(body ? { 'content-type': 'application/json' } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      })
    ).json ?? {};
  const v4 = cfg.v4Base.replace(/\/+$/, '');
  const locPath = (loc) => `${loc.account}/${loc.name}`; // accounts/9/locations/1
  return {
    demo: false,
    authUrl({ redirectUri, state }) {
      const q = new URLSearchParams({
        client_id: cfg.clientId,
        redirect_uri: redirectUri,
        response_type: 'code',
        scope: cfg.scope,
        access_type: 'offline',
        prompt: 'consent',
        include_granted_scopes: 'true',
        state,
      });
      return `${cfg.authUrl}?${q}`;
    },
    exchange(code, redirectUri) {
      return tokens({ grant_type: 'authorization_code', redirect_uri: redirectUri, code });
    },
    refresh(refreshToken) {
      return tokens({ grant_type: 'refresh_token', refresh_token: refreshToken });
    },
    async locations(token) {
      const accounts = (await call(`${cfg.accountsBase.replace(/\/+$/, '')}/accounts`, token))
        .accounts;
      const out = [];
      for (const acc of (accounts ?? []).slice(0, 10)) {
        const q = new URLSearchParams({
          readMask: 'name,title,storefrontAddress,regularHours,websiteUri,metadata',
          pageSize: '100',
        });
        const r = await call(
          `${cfg.infoBase.replace(/\/+$/, '')}/${acc.name}/locations?${q}`,
          token,
        );
        for (const l of r.locations ?? [])
          out.push({
            name: l.name,
            account: acc.name,
            title: l.title,
            address: [...(l.storefrontAddress?.addressLines ?? []), l.storefrontAddress?.locality]
              .filter(Boolean)
              .join(', '),
            hours: fromGoogleHours(l.regularHours),
            mapsUrl: l.metadata?.mapsUri ?? null,
            reviewUrl: l.metadata?.newReviewUri ?? null,
          });
      }
      return out;
    },
    async reviews(token, loc) {
      const r = await call(
        `${v4}/${locPath(loc)}/reviews?pageSize=50&orderBy=${encodeURIComponent('updateTime desc')}`,
        token,
      );
      return (r.reviews ?? []).map((x) => ({
        id: x.reviewId ?? String(x.name).split('/').pop(),
        name: x.name,
        author: x.reviewer?.isAnonymous ? null : (x.reviewer?.displayName ?? null),
        rating: STAR[x.starRating] ?? 0,
        body: x.comment ?? null,
        postedAt: x.createTime,
        reply: x.reviewReply?.comment ?? null,
      }));
    },
    async reply(token, loc, reviewId, comment) {
      await call(`${v4}/${locPath(loc)}/reviews/${reviewId}/reply`, token, {
        method: 'PUT',
        body: { comment },
      });
    },
    async createPost(token, loc, { summary, url, imageUrl }) {
      const r = await call(`${v4}/${locPath(loc)}/localPosts`, token, {
        method: 'POST',
        body: {
          languageCode: 'en',
          topicType: 'STANDARD',
          summary,
          ...(url ? { callToAction: { actionType: 'LEARN_MORE', url } } : {}),
          ...(imageUrl ? { media: [{ mediaFormat: 'PHOTO', sourceUrl: imageUrl }] } : {}),
        },
      });
      return { name: r.name ?? null, url: r.searchUrl ?? null };
    },
    async updateHours(token, loc, periods) {
      await call(`${cfg.infoBase.replace(/\/+$/, '')}/${loc.name}?updateMask=regularHours`, token, {
        method: 'PATCH',
        body: { regularHours: toGoogleHours(periods) },
      });
    },
  };
}

/** Demo Mode: one listing with a few reviews; replies, posts and hours are kept in memory. */
const demoState = new Map();
export function demoGbpDriver() {
  const loc = {
    name: 'locations/demo-1',
    account: 'accounts/demo',
    title: 'Demo Business (Google)',
    address: '12 Admiralty Way, Lekki',
    hours: DAYS.slice(0, 6).map((day) => ({ day, open: '09:00', close: '18:00' })),
    mapsUrl: 'https://maps.google.com/?cid=demo',
    reviewUrl: 'https://search.google.com/local/writereview?placeid=demo',
  };
  const state = (token) => {
    if (!demoState.has(token))
      demoState.set(token, {
        posts: [],
        hours: loc.hours,
        reviews: [
          {
            id: 'demo-r1',
            author: 'Tolu A.',
            rating: 5,
            body: 'Fast service and the staff were lovely. Will come back!',
            daysAgo: 2,
          },
          {
            id: 'demo-r2',
            author: 'Chidi O.',
            rating: 2,
            body: 'Waited too long for my order on Saturday.',
            daysAgo: 1,
          },
          { id: 'demo-r3', author: null, rating: 4, body: null, daysAgo: 5 },
        ].map((r) => ({
          ...r,
          name: `${loc.account}/${loc.name}/reviews/${r.id}`,
          postedAt: new Date(Date.now() - r.daysAgo * 86400_000).toISOString(),
          reply: null,
        })),
      });
    return demoState.get(token);
  };
  return {
    demo: true,
    authUrl: () => null,
    async exchange() {
      return {
        accessToken: `demo_${crypto.randomBytes(6).toString('hex')}`,
        refreshToken: 'demo',
        expiresAt: Date.now() + 3600e3,
      };
    },
    async refresh() {
      return this.exchange();
    },
    async locations(token) {
      return [{ ...loc, hours: state(token).hours }];
    },
    async reviews(token) {
      return state(token).reviews.map(({ daysAgo: _d, ...r }) => ({ ...r }));
    },
    async reply(token, _loc, reviewId, comment) {
      const r = state(token).reviews.find((x) => x.id === reviewId);
      if (r) r.reply = comment;
    },
    async createPost(token, _loc, post) {
      state(token).posts.push(post);
      return { name: `${loc.name}/localPosts/${state(token).posts.length}`, url: loc.mapsUrl };
    },
    async updateHours(token, _loc, periods) {
      state(token).hours = periods;
    },
  };
}
