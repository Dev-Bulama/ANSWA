/**
 * Facebook Pages + Instagram professional accounts through Meta's Graph API (D-124), with
 * Facebook Login for Business. One Page access token (from a long-lived user token, so it doesn't
 * expire) covers Messenger, Instagram DMs, posting and comment replies for that Page and the
 * Instagram account linked to it.
 *
 *   exchangeCode(code) / extendToken(token) → long-lived user token
 *   pages(userToken)                        → [{ id, name, token, instagram: { id, username } | null }]
 *   subscribePage(pageId, pageToken)        → Page webhooks (messages, postbacks, feed, leadgen)
 *   publishFacebook(page, { message, imageUrl, link }) → { id, url }
 *   publishInstagram(page, { imageUrl, caption })      → { id, url } | { pending: containerId }
 *   instagramStatus(page, containerId)      → FINISHED | IN_PROGRESS | ERROR | EXPIRED | PUBLISHED
 *   replyToComment(page, { network, commentId, message }) → { id }
 *   privateReply(page, { commentId, message })           → { id }
 *
 * `page` = { pageId, pageToken, igId }. Tests swap the driver with setSocialDriverFactory, or the
 * HTTP transport with setProviderFetch.
 */
import { getSetting, getSecret } from '../../modules/platform/settings.service.js';
import { providerFetch } from '../http.js';
import { newPublicId } from '../../lib/ids.js';

let override = null;
export function setSocialDriverFactory(fn) {
  override = fn;
}

/** Permissions asked for in the Facebook Login popup (when no Login-for-Business config id is set). */
export const META_SCOPES = [
  'pages_show_list',
  'pages_manage_metadata',
  'pages_messaging',
  'pages_read_engagement',
  'pages_manage_posts',
  'pages_manage_engagement',
  'instagram_basic',
  'instagram_manage_messages',
  'instagram_content_publish',
  'instagram_manage_comments',
  'business_management',
];

/** Page webhook fields (Instagram's are set in the Meta app dashboard, not per Page). */
export const PAGE_FIELDS = ['messages', 'messaging_postbacks', 'feed', 'leadgen'];

export async function socialDriver({ demo = false } = {}) {
  if (override) return override({ demo });
  if (demo) return demoSocialDriver();
  const cfg = (await getSetting('messaging')).meta;
  const appSecret = await getSecret('messaging.meta.appSecret');
  return metaSocialDriver(cfg, { appId: cfg.appId, appSecret });
}

export function metaSocialDriver(cfg, { appId, appSecret }) {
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
    /** Page tokens read with a long-lived user token don't expire. */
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
    async pages(userToken) {
      const out = [];
      let after = null;
      for (let i = 0; i < 10; i++) {
        const r = await call('me/accounts', {
          token: userToken,
          query: {
            fields: 'id,name,access_token,picture{url},instagram_business_account{id,username}',
            limit: '100',
            ...(after ? { after } : {}),
          },
        });
        for (const p of r.data ?? [])
          out.push({
            id: String(p.id),
            name: p.name,
            token: p.access_token,
            picture: p.picture?.data?.url ?? null,
            instagram: p.instagram_business_account
              ? {
                  id: String(p.instagram_business_account.id),
                  username: p.instagram_business_account.username ?? null,
                }
              : null,
          });
        after = r.paging?.next ? r.paging?.cursors?.after : null;
        if (!after) break;
      }
      return out;
    },
    async subscribePage(pageId, pageToken) {
      await call(`${pageId}/subscribed_apps`, {
        token: pageToken,
        method: 'POST',
        query: { subscribed_fields: PAGE_FIELDS.join(',') },
      });
    },
    async publishFacebook(page, { message, imageUrl, link }) {
      const r = imageUrl
        ? await call(`${page.pageId}/photos`, {
            token: page.pageToken,
            method: 'POST',
            body: { url: imageUrl, ...(message ? { message } : {}) },
          })
        : await call(`${page.pageId}/feed`, {
            token: page.pageToken,
            method: 'POST',
            body: { message, ...(link ? { link } : {}) },
          });
      const id = r.post_id ?? r.id;
      return { id, url: id ? `https://www.facebook.com/${id}` : null };
    },
    async publishInstagram(page, { imageUrl, caption, containerId }) {
      let creation = containerId;
      if (!creation) {
        const c = await call(`${page.igId}/media`, {
          token: page.pageToken,
          method: 'POST',
          body: { image_url: imageUrl, ...(caption ? { caption } : {}) },
        });
        creation = c.id;
      }
      // Images are usually ready at once; otherwise the job checks again a minute later.
      const status = await this.instagramStatus(page, creation);
      if (status === 'IN_PROGRESS') return { pending: creation };
      if (status === 'ERROR' || status === 'EXPIRED')
        throw Object.assign(new Error(`Instagram couldn’t process the image (${status})`), {
          permanent: true,
        });
      const p = await call(`${page.igId}/media_publish`, {
        token: page.pageToken,
        method: 'POST',
        body: { creation_id: creation },
      });
      const media = p.id
        ? await call(String(p.id), { token: page.pageToken, query: { fields: 'permalink' } }).catch(
            () => ({}),
          )
        : {};
      return { id: p.id, url: media.permalink ?? null };
    },
    async instagramStatus(page, containerId) {
      const r = await call(String(containerId), {
        token: page.pageToken,
        query: { fields: 'status_code' },
      });
      return r.status_code ?? 'FINISHED';
    },
    async replyToComment(page, { network, commentId, message }) {
      const r =
        network === 'instagram'
          ? await call(`${commentId}/replies`, {
              token: page.pageToken,
              method: 'POST',
              body: { message },
            })
          : await call(`${commentId}/comments`, {
              token: page.pageToken,
              method: 'POST',
              body: { message },
            });
      return { id: r.id ?? null };
    },
    async privateReply(page, { commentId, message }) {
      const r = await call(`${page.pageId}/messages`, {
        token: page.pageToken,
        method: 'POST',
        body: { recipient: { comment_id: commentId }, message: { text: message } },
      });
      return { id: r.message_id ?? null };
    },
  };
}

/** Demo Mode: a pretend Page with a linked Instagram account; every call succeeds. */
export function demoSocialDriver() {
  return {
    demo: true,
    async exchangeCode() {
      return 'demo-user-token';
    },
    async extendToken() {
      return 'demo-user-token';
    },
    async pages() {
      return [
        {
          id: '100000000000001',
          name: 'Demo Page',
          token: 'demo-page-token',
          picture: null,
          instagram: { id: '17840000000000001', username: 'demo.business' },
        },
      ];
    },
    async subscribePage() {},
    async publishFacebook() {
      const id = `demo_${newPublicId()}`;
      return { id, url: null };
    },
    async publishInstagram() {
      return { id: `demo_${newPublicId()}`, url: null };
    },
    async instagramStatus() {
      return 'FINISHED';
    },
    async replyToComment() {
      return { id: `demo_${newPublicId()}` };
    },
    async privateReply() {
      return { id: `demo_${newPublicId()}` };
    },
  };
}
