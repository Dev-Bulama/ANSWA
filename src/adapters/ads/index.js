/**
 * Click-to-WhatsApp ads through Meta's Marketing API (D-216). The business logs in with Facebook
 * (ads permissions); we keep its long-lived user token and create everything in its own ad account,
 * so Meta bills the business directly.
 *
 *   exchangeCode(code) / extendToken(token)   → long-lived user token
 *   adAccounts(token)                         → [{ id: 'act_…', name, currency, active }]
 *   pages(token)                              → [{ id, name, token, whatsapp }]
 *   findCity(token, { q, country })           → Meta location key | null
 *   uploadImage(token, account, buffer)       → image hash
 *   createCampaign / createAdSet / createCreative / createAd → { id }
 *   setStatus(token, id, 'ACTIVE'|'PAUSED'|'DELETED')
 *   adsState(token, adIds)                    → { [adId]: { status, note } }
 *   insights(token, adsetId)                  → [{ adId, spend (minor), impressions, clicks, conversations }]
 *
 * Shapes follow Meta's click-to-WhatsApp guide: campaign objective OUTCOME_ENGAGEMENT, ad set
 * destination_type WHATSAPP + optimization_goal CONVERSATIONS + billing_event IMPRESSIONS,
 * promoted_object { page_id, whatsapp_phone_number }, creative CTA WHATSAPP_MESSAGE.
 * Tests swap the driver with setAdsDriverFactory, or HTTP with setProviderFetch.
 */
import { getSetting, getSecret } from '../../modules/platform/settings.service.js';
import { providerFetch } from '../http.js';
import { randomToken } from '../../lib/crypto.js';

let override = null;
export function setAdsDriverFactory(fn) {
  override = fn;
}

/** Permissions asked for in the Facebook Login popup (when no Login-for-Business config is set). */
export const ADS_SCOPES = [
  'ads_management',
  'ads_read',
  'business_management',
  'pages_show_list',
  'pages_read_engagement',
  'pages_manage_ads',
];

/** The "conversations started" action Meta reports for messaging ads. */
const CONVERSATION_ACTIONS = [
  'onsite_conversion.messaging_conversation_started_7d',
  'onsite_conversion.total_messaging_connection',
];
/** Currencies Meta counts in whole units (no cents). */
const NO_CENTS = new Set(['JPY', 'KRW', 'CLP', 'VND', 'PYG', 'ISK', 'HUF', 'TWD', 'COP', 'IDR']);
export const metaOffset = (currency) => (NO_CENTS.has(String(currency).toUpperCase()) ? 1 : 100);

export async function adsDriver({ demo = false, currency = 'NGN' } = {}) {
  if (override) return override({ demo, currency });
  if (demo) return demoAdsDriver({ currency });
  const cfg = (await getSetting('messaging')).meta;
  const appSecret = await getSecret('messaging.meta.appSecret');
  return metaAdsDriver(cfg, { appId: cfg.appId, appSecret });
}

/** Meta's error, in words a business owner can act on. */
export function explainAdsError(err) {
  const m = String(err?.message ?? err ?? '');
  if (/payment|funding|billing/i.test(m))
    return 'Your Facebook ad account has no working payment method. Add a card in Facebook Ads Manager → Billing, then try again.';
  if (/whatsapp/i.test(m) && /(link|connect|number)/i.test(m))
    return 'Your WhatsApp number isn’t linked to your Facebook Page yet. Open your Page → Settings → Linked accounts → WhatsApp, link the number, then try again.';
  if (/permission|not authorized|OAuthException|#200|#10\b|access token/i.test(m))
    return 'Facebook didn’t give us permission to create ads. Connect Facebook again and allow every permission.';
  if (/budget/i.test(m) && /(low|minimum|at least)/i.test(m))
    return 'The budget is below Facebook’s minimum for this account. Raise the daily budget a little and try again.';
  if (/disabled|restricted|unsettled/i.test(m))
    return 'Facebook has restricted this ad account. Open Facebook Ads Manager to see why.';
  return `Facebook said: ${m.slice(0, 300)}`;
}

export function metaAdsDriver(cfg, { appId, appSecret }) {
  const base = `${cfg.graphBase.replace(/\/+$/, '')}/${cfg.graphVersion}`;
  const call = async (path, { token, method = 'GET', body, query = {} } = {}) => {
    const q = new URLSearchParams(query);
    const url = `${base}/${path.replace(/^\//, '')}${q.size ? `?${q}` : ''}`;
    const { json } = await providerFetch(url, {
      method,
      headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (json?.error) {
      const e = json.error;
      throw new Error(e.error_user_msg || e.message || 'Facebook error');
    }
    return json ?? {};
  };
  return {
    demo: false,
    async exchangeCode(code) {
      const short = await call('oauth/access_token', {
        query: { client_id: appId, client_secret: appSecret, code },
      });
      if (!short.access_token) throw new Error('Meta did not return an access token');
      return this.extendToken(short.access_token);
    },
    async extendToken(userToken) {
      const long = await call('oauth/access_token', {
        query: {
          grant_type: 'fb_exchange_token',
          client_id: appId,
          client_secret: appSecret,
          fb_exchange_token: userToken,
        },
      });
      if (!long.access_token) throw new Error('Meta did not return an access token');
      return long.access_token;
    },
    async adAccounts(token) {
      const r = await call('me/adaccounts', {
        token,
        query: { fields: 'id,name,currency,account_status', limit: '100' },
      });
      return (r.data ?? []).map((a) => ({
        id: String(a.id),
        name: a.name ?? a.id,
        currency: String(a.currency ?? 'USD').toUpperCase(),
        active: Number(a.account_status) === 1,
      }));
    },
    async pages(token) {
      const r = await call('me/accounts', {
        token,
        query: { fields: 'id,name,access_token,whatsapp_number', limit: '100' },
      });
      return (r.data ?? []).map((p) => ({
        id: String(p.id),
        name: p.name,
        token: p.access_token ?? null,
        whatsapp: p.whatsapp_number ? String(p.whatsapp_number) : null,
      }));
    },
    async findCity(token, { q, country }) {
      const r = await call('search', {
        token,
        query: {
          type: 'adgeolocation',
          location_types: JSON.stringify(['city']),
          q,
          ...(country ? { country_code: country } : {}),
          limit: '1',
        },
      });
      const hit = r.data?.[0];
      return hit?.key ? { key: String(hit.key), name: hit.name } : null;
    },
    async uploadImage(token, account, buffer) {
      const r = await call(`${account}/adimages`, {
        token,
        method: 'POST',
        body: { bytes: buffer.toString('base64') },
      });
      const first = Object.values(r.images ?? {})[0];
      if (!first?.hash) throw new Error('Facebook didn’t accept the ad picture');
      return first.hash;
    },
    async createCampaign(token, account, { name }) {
      const r = await call(`${account}/campaigns`, {
        token,
        method: 'POST',
        body: {
          name,
          objective: 'OUTCOME_ENGAGEMENT',
          status: 'PAUSED',
          special_ad_categories: [],
          is_adset_budget_sharing_enabled: false,
        },
      });
      return { id: String(r.id) };
    },
    async createAdSet(
      token,
      account,
      { name, campaignId, pageId, whatsappNumber, totalBudget, startTime, endTime, targeting },
    ) {
      const r = await call(`${account}/adsets`, {
        token,
        method: 'POST',
        body: {
          name,
          campaign_id: campaignId,
          destination_type: 'WHATSAPP',
          optimization_goal: 'CONVERSATIONS',
          billing_event: 'IMPRESSIONS',
          bid_strategy: 'LOWEST_COST_WITHOUT_CAP',
          lifetime_budget: String(totalBudget),
          start_time: startTime.toISOString(),
          end_time: endTime.toISOString(),
          promoted_object: {
            page_id: pageId,
            ...(whatsappNumber ? { whatsapp_phone_number: whatsappNumber } : {}),
          },
          targeting,
          status: 'PAUSED',
        },
      });
      return { id: String(r.id) };
    },
    async createCreative(token, account, { name, pageId, imageHash, headline, body }) {
      const r = await call(`${account}/adcreatives`, {
        token,
        method: 'POST',
        body: {
          name,
          object_story_spec: {
            page_id: pageId,
            link_data: {
              image_hash: imageHash,
              link: 'https://api.whatsapp.com/send',
              message: body,
              name: headline,
              call_to_action: { type: 'WHATSAPP_MESSAGE', value: { app_destination: 'WHATSAPP' } },
            },
          },
        },
      });
      return { id: String(r.id) };
    },
    async createAd(token, account, { name, adsetId, creativeId }) {
      const r = await call(`${account}/ads`, {
        token,
        method: 'POST',
        body: { name, adset_id: adsetId, creative: { creative_id: creativeId }, status: 'ACTIVE' },
      });
      return { id: String(r.id) };
    },
    async setStatus(token, id, status) {
      await call(String(id), { token, method: 'POST', body: { status } });
    },
    async adsState(token, adIds) {
      if (!adIds.length) return {};
      const r = await call('', {
        token,
        query: { ids: adIds.join(','), fields: 'effective_status,ad_review_feedback' },
      });
      const out = {};
      for (const [id, a] of Object.entries(r)) {
        const fb = a?.ad_review_feedback?.global ?? {};
        out[id] = {
          status: String(a?.effective_status ?? 'UNKNOWN'),
          note: Object.values(fb).filter(Boolean).join(' ').slice(0, 500) || null,
        };
      }
      return out;
    },
    async insights(token, adsetId, { currency = 'USD' } = {}) {
      const r = await call(`${adsetId}/insights`, {
        token,
        query: {
          level: 'ad',
          date_preset: 'maximum',
          fields: 'ad_id,spend,impressions,clicks,actions',
          limit: '50',
        },
      });
      return (r.data ?? []).map((row) => ({
        adId: String(row.ad_id),
        spend: Math.round(Number(row.spend ?? 0) * metaOffset(currency)),
        impressions: Number(row.impressions ?? 0),
        clicks: Number(row.clicks ?? 0),
        conversations: (row.actions ?? [])
          .filter((a) => CONVERSATION_ACTIONS.includes(a.action_type))
          .reduce((n, a) => Math.max(n, Number(a.value ?? 0)), 0),
      }));
    },
  };
}

/**
 * Demo Mode: a pretend ad account. Ids carry their creation time, so review ("2 minutes") and
 * results (spend climbs towards the budget over the run) need no stored state.
 */
export const DEMO_REVIEW_MS = 2 * 60_000;
const demoId = (kind, extra = '') => `demo_${kind}_${Date.now()}_${extra}${randomToken(4)}`;
const bornAt = (id) => Number(String(id).split('_')[2]) || Date.now();

export function demoAdsDriver({ currency = 'NGN' } = {}) {
  const budgets = new Map();
  return {
    demo: true,
    async exchangeCode() {
      return 'demo-user-token';
    },
    async extendToken() {
      return 'demo-user-token';
    },
    async adAccounts() {
      return [{ id: 'act_100000000000001', name: 'Demo ad account', currency, active: true }];
    },
    async pages() {
      return [
        { id: '100000000000001', name: 'Demo Page', token: 'demo-page-token', whatsapp: null },
      ];
    },
    async findCity(_t, { q }) {
      return q ? { key: '2420605', name: q } : null;
    },
    async uploadImage() {
      return `demohash${randomToken(6)}`;
    },
    async createCampaign() {
      return { id: demoId('campaign') };
    },
    async createAdSet(_t, _a, { totalBudget, startTime, endTime }) {
      // Budget and run length ride along in the id: b<total>-<ms>.
      const id = demoId('adset', `b${totalBudget}-${endTime - startTime}-`);
      budgets.set(id, totalBudget);
      return { id };
    },
    async createCreative() {
      return { id: demoId('creative') };
    },
    async createAd() {
      return { id: demoId('ad') };
    },
    async setStatus() {},
    async adsState(_t, adIds) {
      const out = {};
      for (const id of adIds)
        out[id] = {
          status: Date.now() - bornAt(id) < DEMO_REVIEW_MS ? 'PENDING_REVIEW' : 'ACTIVE',
          note: null,
        };
      return out;
    },
    async insights(_t, adsetId, { adIds = [] } = {}) {
      const m = /_b(\d+)-(\d+)-/.exec(String(adsetId));
      const total = Number(m?.[1] ?? 0);
      const runMs = Math.max(1, Number(m?.[2] ?? 1));
      const live = Math.max(0, Date.now() - bornAt(adsetId) - DEMO_REVIEW_MS);
      const share = Math.min(1, live / runMs);
      const n = Math.max(1, adIds.length);
      return adIds.map((adId, i) => {
        // The first version does best, so the optimiser has something to act on.
        const weight = n === 1 ? 1 : ([0.5, 0.3, 0.2][i] ?? 0.1);
        const spend = Math.round(total * share * weight);
        const impressions = Math.round(spend / 40);
        return {
          adId,
          spend,
          impressions,
          clicks: Math.round(impressions * 0.03),
          conversations: Math.round((impressions * 0.012) / (i + 1)),
        };
      });
    },
  };
}
