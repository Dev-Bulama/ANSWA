/**
 * Facebook & Instagram (D-124): one Facebook Login connects a Page and the Instagram professional
 * account linked to it. From there:
 *   - Messenger and Instagram DM channels (the normal inbound pipeline answers them with the AI);
 *   - posts to the Page / Instagram, now or scheduled (job social.publish, scheduler social.tick);
 *   - AI replies to new comments, public or private (webhook → social_comments → job social.comment).
 *
 * Page tokens come from a long-lived user token, so they don't expire unless the person changes
 * their password or removes the app; a token error marks the account `error` (reconnect fixes it).
 */
import sharp from 'sharp';
import { db } from '../../db/knex.js';
import { env } from '../../config/env.js';
import { AppError, notFound } from '../../lib/errors.js';
import { encrypt, decrypt, randomToken } from '../../lib/crypto.js';
import { newPublicId } from '../../lib/ids.js';
import { logger } from '../../lib/logger.js';
import { enqueue } from '../../jobs/queue.js';
import { registerJob } from '../../jobs/registry.js';
import { getSetting, getSecret } from '../platform/settings.service.js';
import { socialDriver, META_SCOPES } from '../../adapters/social/index.js';
import { readStored } from '../../adapters/storage/index.js';
import { connectChannel, demoAllowed, disconnectChannel } from '../messaging/channels.service.js';
import { respond } from '../ai/chat.service.js';
import { findTrigger, runTrigger } from './triggers.js';

const PENDING = 'meta_pages'; // integrations row holding the login between "log in" and "pick a Page"
export const COMMENT_MODES = ['off', 'public', 'private', 'both'];
const IG_CAPTION = 2200;
const json = (v, d = null) => (v == null ? d : typeof v === 'string' ? JSON.parse(v) : v);
const base = () => env.APP_URL.replace(/\/$/, '');

/* ---------------- options ---------------- */

export async function socialOptions() {
  const cfg = await getSetting('messaging');
  const appSecret = await getSecret('messaging.meta.appSecret');
  const ready = Boolean(cfg.meta.appId && appSecret);
  return {
    available: ready,
    demo: demoAllowed(),
    login: ready
      ? {
          appId: cfg.meta.appId,
          sdkVersion: cfg.meta.sdkVersion,
          configId: cfg.meta.pagesConfigId || null,
          scopes: cfg.meta.pagesConfigId ? null : META_SCOPES,
        }
      : null,
    messenger: Boolean(cfg.providers.messenger),
    instagram: Boolean(cfg.providers.instagram),
  };
}

/* ---------------- accounts ---------------- */

export function serializeAccount(a, channels = []) {
  return {
    id: a.public_id,
    pageId: a.page_id,
    pageName: a.page_name,
    picture: a.page_picture,
    instagram: a.ig_id ? { id: a.ig_id, username: a.ig_username } : null,
    status: a.status,
    lastError: a.last_error,
    demo: Boolean(a.demo),
    commentMode: a.comment_mode,
    botId: a.bot_public_id ?? null,
    channels: channels.map((c) => ({ id: c.public_id, type: c.type, status: c.status })),
    createdAt: a.created_at,
  };
}

async function accountChannels(a) {
  const ids = [a.page_id, a.ig_id].filter(Boolean);
  if (a.demo) {
    const cfg = json(a.config, {});
    return db('channels')
      .where({ workspace_id: a.workspace_id })
      .whereIn('public_id', cfg.channels ?? [])
      .whereNot('status', 'disconnected');
  }
  return db('channels')
    .where({ workspace_id: a.workspace_id, provider: 'meta' })
    .whereIn('type', ['messenger', 'instagram'])
    .whereIn('external_id', ids)
    .whereNot('status', 'disconnected');
}

export async function listAccounts(ws) {
  const rows = await db('social_accounts')
    .leftJoin('bots', 'bots.id', 'social_accounts.bot_id')
    .where('social_accounts.workspace_id', ws.id)
    .whereNot('social_accounts.status', 'disconnected')
    .orderBy('social_accounts.id')
    .select('social_accounts.*', 'bots.public_id as bot_public_id');
  const out = [];
  for (const a of rows) out.push(serializeAccount(a, await accountChannels(a)));
  return out;
}

export async function accountFor(ws, publicId) {
  const a = await db('social_accounts')
    .where({ workspace_id: ws.id, public_id: String(publicId) })
    .whereNot('status', 'disconnected')
    .first();
  if (!a) throw notFound('Account');
  return a;
}

const pageOf = (a) => ({
  pageId: a.page_id,
  igId: a.ig_id,
  pageToken: a.token_enc ? decrypt(a.token_enc) : null,
});
const driverFor = (a) => socialDriver({ demo: Boolean(a.demo) });

/**
 * Step 1: the person logged in with Facebook. Keep the long-lived user token (encrypted) and the
 * Page tokens until they pick a Page; return the Pages they manage.
 */
export async function startConnect(ws, { code, accessToken, demo = false }) {
  if (demo && !demoAllowed()) throw new AppError('DEMO_OFF', 'Demo Mode is off.', 422);
  if (!demo && !(await socialOptions()).available)
    throw new AppError(
      'META_NOT_SET_UP',
      'Facebook & Instagram aren’t set up on this platform yet. Ask the platform admin.',
      422,
    );
  if (!demo && !code && !accessToken)
    throw new AppError('META_LOGIN', 'Log in with Facebook first.', 422);
  const driver = await socialDriver({ demo });
  let userToken;
  let pages;
  try {
    userToken = code ? await driver.exchangeCode(code) : await driver.extendToken(accessToken);
    pages = await driver.pages(userToken);
  } catch (err) {
    throw new AppError(
      'META_LOGIN_FAILED',
      `Facebook didn’t accept the login: ${err.message}. Try again and allow every permission.`,
      422,
    );
  }
  const elsewhere = new Set(
    (
      await db('social_accounts')
        .whereIn(
          'page_id',
          pages.map((p) => p.id),
        )
        .whereNot('workspace_id', ws.id)
        .whereNot('status', 'disconnected')
        .where('demo', false)
        .select('page_id')
    ).map((r) => r.page_id),
  );
  const secret = encrypt(JSON.stringify({ userToken, demo, pages }));
  await db('integrations')
    .insert({
      workspace_id: ws.id,
      provider: PENDING,
      status: 'connected',
      config: JSON.stringify({ at: new Date().toISOString(), demo }),
      credentials_enc: secret,
    })
    .onConflict(['workspace_id', 'provider'])
    .merge(['status', 'config', 'credentials_enc', 'updated_at']);
  return pages.map((p) => ({
    id: p.id,
    name: p.name,
    picture: p.picture ?? null,
    instagram: p.instagram,
    connectedElsewhere: !demo && elsewhere.has(p.id),
  }));
}

/** Step 2: connect the chosen Page (+ its Instagram), subscribe webhooks, create DM channels. */
export async function connectPage(
  ws,
  { pageId, messenger = true, instagram = true, botId = null, commentMode = 'public' },
) {
  const pending = await db('integrations')
    .where({ workspace_id: ws.id, provider: PENDING })
    .first();
  const saved = pending?.credentials_enc ? json(decrypt(pending.credentials_enc), {}) : null;
  const page = saved?.pages?.find((p) => p.id === String(pageId));
  if (!page)
    throw new AppError('META_LOGIN', 'Log in with Facebook again, then pick the Page.', 422);
  const demo = Boolean(saved.demo);
  if (!demo) {
    const taken = await db('social_accounts')
      .where({ page_id: page.id, demo: false })
      .whereNot('workspace_id', ws.id)
      .whereNot('status', 'disconnected')
      .first();
    if (taken)
      throw new AppError(
        'PAGE_TAKEN',
        'That Page is connected to another workspace. Disconnect it there first.',
        409,
      );
  }
  const bot = botId
    ? await db('bots')
        .where({ workspace_id: ws.id, public_id: botId })
        .whereNull('deleted_at')
        .first()
    : await db('bots').where({ workspace_id: ws.id }).whereNull('deleted_at').orderBy('id').first();

  const driver = await socialDriver({ demo });
  let lastError = null;
  try {
    await driver.subscribePage(page.id, page.token);
  } catch (err) {
    lastError = `Couldn’t subscribe the Page to updates: ${err.message}`.slice(0, 500);
  }

  const row = {
    page_name: String(page.name ?? 'Facebook Page').slice(0, 191),
    page_picture: page.picture ? String(page.picture).slice(0, 1024) : null,
    ig_id: page.instagram?.id ?? null,
    ig_username: page.instagram?.username ?? null,
    token_enc: encrypt(page.token),
    demo,
    status: 'active',
    last_error: lastError,
    comment_mode: COMMENT_MODES.includes(commentMode) ? commentMode : 'public',
    bot_id: bot?.id ?? null,
  };
  const existing = await db('social_accounts')
    .where({ workspace_id: ws.id, page_id: page.id })
    .first();
  if (existing) await db('social_accounts').where({ id: existing.id }).update(row);
  else
    await db('social_accounts').insert({
      public_id: newPublicId(),
      workspace_id: ws.id,
      page_id: page.id,
      ...row,
    });
  const account = await db('social_accounts')
    .where({ workspace_id: ws.id, page_id: page.id })
    .first();

  // DM channels: refresh the token on ones already connected, create the rest.
  const notes = [];
  const made = [];
  const want = [
    messenger && { type: 'messenger', id: page.id, name: `Messenger · ${page.name}` },
    instagram &&
      page.instagram && {
        type: 'instagram',
        id: page.instagram.id,
        name: `Instagram · @${page.instagram.username ?? page.name}`,
      },
  ].filter(Boolean);
  const creds = { pageToken: page.token, pageId: page.id, igId: page.instagram?.id ?? null };
  for (const w of want) {
    const current = demo
      ? null
      : await db('channels')
          .where({ workspace_id: ws.id, type: w.type, provider: 'meta', external_id: w.id })
          .whereNot('status', 'disconnected')
          .first();
    if (current) {
      await db('channels')
        .where({ id: current.id })
        .update({
          credentials_enc: encrypt(JSON.stringify(creds)),
          status: 'active',
          last_error: null,
        });
      made.push(current.public_id);
      continue;
    }
    try {
      const ch = await connectChannel(ws, {
        type: w.type,
        provider: demo ? 'demo' : 'meta',
        name: w.name,
        botId: bot?.id ?? null,
        credentials: demo ? {} : creds,
        address:
          w.type === 'instagram' && page.instagram?.username
            ? `@${page.instagram.username}`
            : page.name,
      });
      made.push(ch.public_id);
    } catch (err) {
      notes.push(`${w.type === 'messenger' ? 'Messenger' : 'Instagram'} messages: ${err.message}`);
    }
  }
  if (demo) {
    const prev = json(account.config, {})?.channels ?? [];
    await db('social_accounts')
      .where({ id: account.id })
      .update({ config: JSON.stringify({ channels: [...new Set([...prev, ...made])] }) });
  }
  await db('integrations').where({ workspace_id: ws.id, provider: PENDING }).delete();
  const fresh = await db('social_accounts').where({ id: account.id }).first();
  return {
    account: serializeAccount(
      { ...fresh, bot_public_id: bot?.public_id ?? null },
      await accountChannels(fresh),
    ),
    notes,
  };
}

export async function updateAccount(ws, publicId, { commentMode, botId }) {
  const a = await accountFor(ws, publicId);
  const patch = {};
  if (commentMode !== undefined) patch.comment_mode = commentMode;
  if (botId !== undefined) {
    const bot = botId
      ? await db('bots')
          .where({ workspace_id: ws.id, public_id: botId })
          .whereNull('deleted_at')
          .first()
      : null;
    if (botId && !bot) throw notFound('Assistant');
    patch.bot_id = bot?.id ?? null;
  }
  if (Object.keys(patch).length) await db('social_accounts').where({ id: a.id }).update(patch);
  return (await listAccounts(ws)).find((x) => x.id === a.public_id);
}

export async function disconnectAccount(ws, publicId) {
  const a = await accountFor(ws, publicId);
  for (const ch of await accountChannels(a)) await disconnectChannel(ch);
  await db('social_posts')
    .where({ account_id: a.id, status: 'scheduled' })
    .update({ status: 'cancelled' });
  await db('social_accounts')
    .where({ id: a.id })
    .update({ status: 'disconnected', token_enc: null, last_error: null });
}

/** A Graph error that means the token no longer works (password changed, app removed). */
function tokenDead(err) {
  const e = err?.body?.error;
  return e?.code === 190 || err?.status === 401;
}
function graphMessage(err) {
  const e = err?.body?.error;
  return String(e?.error_user_msg || e?.message || err?.message || 'failed').slice(0, 400);
}
async function markTokenError(a, err) {
  if (!tokenDead(err)) return;
  await db('social_accounts')
    .where({ id: a.id })
    .update({
      status: 'error',
      last_error:
        `Facebook stopped accepting the connection (${graphMessage(err)}). Reconnect the Page.`.slice(
          0,
          500,
        ),
    });
}

/* ---------------- posts ---------------- */

export function mediaUrl(post) {
  return post.media_token ? `${base()}/sm/${post.media_token}.jpg` : null;
}

export async function serializePost(p, account = null) {
  const a = account ?? (await db('social_accounts').where({ id: p.account_id }).first());
  const file = p.file_id ? await db('files').where({ id: p.file_id }).first('public_id') : null;
  return {
    id: p.public_id,
    account: a ? { id: a.public_id, pageName: a.page_name, igUsername: a.ig_username } : null,
    caption: p.caption,
    link: p.link,
    imageUrl: mediaUrl(p),
    fileId: file?.public_id ?? null,
    targets: json(p.targets, []),
    status: p.status,
    scheduledAt: p.scheduled_at,
    publishedAt: p.published_at,
    results: json(p.results, {}),
    createdAt: p.created_at,
  };
}

export async function listPosts(ws, { status } = {}) {
  const q = db('social_posts').where({ workspace_id: ws.id });
  if (status) q.where({ status });
  const rows = await q.orderBy('scheduled_at', 'desc').limit(200);
  const accounts = new Map(
    (
      await db('social_accounts')
        .whereIn('id', [...new Set(rows.map((r) => r.account_id))])
        .select('*')
    ).map((a) => [a.id, a]),
  );
  return Promise.all(rows.map((r) => serializePost(r, accounts.get(r.account_id))));
}

/** The image to post: a Content Studio item or an uploaded file of this workspace. */
async function imageFile(ws, { contentItemId, fileId }) {
  if (contentItemId) {
    const it = await db('content_items')
      .where({ workspace_id: ws.id, public_id: contentItemId, kind: 'image' })
      .first();
    if (!it?.file_id) throw notFound('Image');
    return db('files').where({ id: it.file_id }).first();
  }
  if (fileId) {
    const f = await db('files').where({ workspace_id: ws.id, public_id: fileId }).first();
    if (!f || !String(f.mime).startsWith('image/')) throw notFound('Image');
    return f;
  }
  return null;
}

export async function createPost(
  ws,
  user,
  { accountId, caption = '', link = null, contentItemId, fileId, targets, scheduledAt = null },
) {
  const a = await accountFor(ws, accountId);
  if (a.status !== 'active')
    throw new AppError('ACCOUNT_ERROR', 'Reconnect this Page before posting.', 422);
  const nets = [...new Set(targets)];
  if (!nets.length) throw new AppError('NO_TARGETS', 'Choose Facebook, Instagram or both.', 422);
  if (nets.includes('instagram') && !a.ig_id)
    throw new AppError(
      'NO_INSTAGRAM',
      'This Page has no Instagram professional account linked. Link one in Meta Business Suite, then reconnect.',
      422,
    );
  const file = await imageFile(ws, { contentItemId, fileId });
  if (nets.includes('instagram') && !file)
    throw new AppError('IMAGE_REQUIRED', 'Instagram posts need an image.', 422);
  if (!file && !String(caption).trim() && !link)
    throw new AppError('EMPTY_POST', 'Write something or add an image.', 422);
  if (nets.includes('instagram') && String(caption).length > IG_CAPTION)
    throw new AppError(
      'CAPTION_TOO_LONG',
      `Instagram captions are up to ${IG_CAPTION} characters.`,
      422,
    );
  const when = scheduledAt ? new Date(scheduledAt) : new Date();
  if (Number.isNaN(when.getTime())) throw new AppError('BAD_DATE', 'Pick a valid time.', 422);
  if (when.getTime() > Date.now() + 180 * 86400_000)
    throw new AppError('TOO_FAR', 'Schedule posts up to 6 months ahead.', 422);
  const publicId = newPublicId();
  await db('social_posts').insert({
    public_id: publicId,
    workspace_id: ws.id,
    account_id: a.id,
    created_by: user?.id ?? null,
    file_id: file?.id ?? null,
    caption: String(caption).slice(0, 5000) || null,
    link: link || null,
    media_token: file ? randomToken(18) : null,
    targets: JSON.stringify(nets),
    status: 'scheduled',
    scheduled_at: when,
    results: JSON.stringify({}),
  });
  const post = await db('social_posts').where({ public_id: publicId }).first();
  if (when.getTime() <= Date.now() + 30_000) await queuePublish(post);
  return serializePost(await db('social_posts').where({ id: post.id }).first(), a);
}

async function queuePublish(post, delayMs = 0) {
  const n = await db('social_posts')
    .where({ id: post.id })
    .whereIn('status', ['scheduled', 'publishing'])
    .update({ status: 'publishing' });
  if (n) await enqueue('social.publish', { postId: post.id }, { delayMs });
}

export async function postFor(ws, publicId) {
  const p = await db('social_posts')
    .where({ workspace_id: ws.id, public_id: String(publicId) })
    .first();
  if (!p) throw notFound('Post');
  return p;
}

export async function cancelPost(ws, publicId) {
  const p = await postFor(ws, publicId);
  if (p.status !== 'scheduled')
    throw new AppError('NOT_SCHEDULED', 'Only scheduled posts can be cancelled.', 409);
  await db('social_posts').where({ id: p.id }).update({ status: 'cancelled' });
  return serializePost({ ...p, status: 'cancelled' });
}

export async function retryPost(ws, publicId) {
  const p = await postFor(ws, publicId);
  if (!['failed', 'partial'].includes(p.status))
    throw new AppError('NOT_FAILED', 'Only failed posts can be retried.', 409);
  await db('social_posts').where({ id: p.id }).update({ status: 'scheduled', attempts: 0 });
  await queuePublish(p);
  return serializePost(await db('social_posts').where({ id: p.id }).first());
}

export async function deletePost(ws, publicId) {
  const p = await postFor(ws, publicId);
  if (p.status === 'publishing')
    throw new AppError('PUBLISHING', 'Wait until this post finishes publishing.', 409);
  await db('social_posts').where({ id: p.id }).delete();
}

/** The JPEG Instagram (and Facebook) download: /sm/:token.jpg. */
export async function postImage(token) {
  if (!/^[A-Za-z0-9_-]{16,40}$/.test(String(token))) return null;
  const p = await db('social_posts').where({ media_token: token }).first();
  if (!p?.file_id || p.status === 'cancelled') return null;
  const f = await db('files').where({ id: p.file_id }).first();
  const data = f && (await readStored(f.storage_key, f.driver));
  if (!data) return null;
  // Instagram takes JPEG only, up to 1440 px wide and 8 MB.
  return sharp(data)
    .rotate()
    .flatten({ background: '#ffffff' })
    .resize({ width: 1440, withoutEnlargement: true })
    .jpeg({ quality: 88, mozjpeg: true })
    .toBuffer();
}

/** Publish one post to each network it targets; Instagram may need another pass a minute later. */
export async function publishPost(postId) {
  const p = await db('social_posts').where({ id: postId }).first();
  if (!p || !['publishing', 'scheduled'].includes(p.status)) return;
  const a = await db('social_accounts').where({ id: p.account_id }).first();
  const results = json(p.results, {});
  const nets = json(p.targets, []);
  const finishAll = async (status, extra = {}) =>
    db('social_posts')
      .where({ id: p.id })
      .update({ status, results: JSON.stringify(results), ...extra });
  if (!a || a.status === 'disconnected') {
    for (const n of nets)
      if (results[n]?.status !== 'published')
        results[n] = { status: 'failed', error: 'The Page was disconnected.' };
    return finishAll('failed');
  }
  const driver = await driverFor(a);
  const page = pageOf(a);
  const imageUrl = mediaUrl(p);
  let waiting = false;
  for (const n of nets) {
    const r = results[n] ?? {};
    if (r.status === 'published') continue;
    try {
      if (n === 'facebook') {
        const out = await driver.publishFacebook(page, {
          message: p.caption ?? '',
          imageUrl,
          link: imageUrl ? null : p.link,
        });
        results.facebook = { status: 'published', id: out.id, url: out.url };
      } else if (n === 'instagram') {
        const caption = [p.caption, p.link].filter(Boolean).join('\n\n').slice(0, IG_CAPTION);
        const out = await driver.publishInstagram(page, {
          imageUrl,
          caption,
          containerId: r.container ?? null,
        });
        if (out.pending) {
          results.instagram = { status: 'processing', container: out.pending };
          waiting = true;
        } else results.instagram = { status: 'published', id: out.id, url: out.url };
      }
    } catch (err) {
      await markTokenError(a, err);
      const transient = !err.permanent && (!err.status || err.status >= 500 || err.status === 429);
      results[n] = { status: transient ? 'retrying' : 'failed', error: graphMessage(err) };
      if (transient) waiting = true;
    }
  }
  const attempts = p.attempts + 1;
  if (waiting && attempts < 6) {
    await db('social_posts')
      .where({ id: p.id })
      .update({ results: JSON.stringify(results), attempts });
    await enqueue('social.publish', { postId: p.id }, { delayMs: 60_000 });
    return;
  }
  for (const n of nets)
    if (results[n]?.status !== 'published')
      results[n] = {
        ...results[n],
        status: 'failed',
        error: results[n]?.error ?? 'Instagram took too long to process the image.',
      };
  const ok = nets.filter((n) => results[n]?.status === 'published').length;
  await finishAll(ok === nets.length ? 'published' : ok ? 'partial' : 'failed', {
    attempts,
    published_at: ok ? new Date() : null,
  });
}

/** Scheduler: queue posts whose time has come. */
export async function tick() {
  const due = await db('social_posts')
    .where({ status: 'scheduled' })
    .where('scheduled_at', '<=', new Date())
    .orderBy('scheduled_at')
    .limit(50);
  for (const p of due) await queuePublish(p);
  return due.length;
}

/* ---------------- comments ---------------- */

/**
 * Normalise comment webhooks. Page `feed` changes carry Facebook comments; Instagram sends
 * `comments` changes on the instagram object. Returns [{ network, owner, commentId, ... }].
 */
export function parseCommentWebhook(body) {
  const out = [];
  for (const entry of body?.entry ?? [])
    for (const ch of entry.changes ?? []) {
      const v = ch.value ?? {};
      if (body.object === 'page' && ch.field === 'feed' && v.item === 'comment' && v.verb === 'add')
        out.push({
          network: 'facebook',
          owner: String(entry.id),
          commentId: String(v.comment_id),
          postId: v.post_id ? String(v.post_id) : null,
          fromId: v.from?.id ? String(v.from.id) : null,
          fromName: v.from?.name ?? null,
          text: v.message ?? '',
        });
      else if (body.object === 'instagram' && ch.field === 'comments' && v.id)
        out.push({
          network: 'instagram',
          owner: String(entry.id),
          commentId: String(v.id),
          postId: v.media?.id ? String(v.media.id) : null,
          fromId: v.from?.id ? String(v.from.id) : null,
          fromName: v.from?.username ?? null,
          text: v.text ?? '',
        });
    }
  return out;
}

/** Store new comments for every workspace that has the Page / Instagram account, and queue a reply. */
export async function recordComments(events) {
  let queued = 0;
  for (const ev of events) {
    const col = ev.network === 'instagram' ? 'ig_id' : 'page_id';
    const accounts = await db('social_accounts')
      .where({ [col]: ev.owner, demo: false })
      .where('status', 'active');
    for (const a of accounts) queued += await recordComment(a, ev);
  }
  return queued;
}

export async function recordComment(a, ev) {
  // Our own replies come back as comments too.
  if (ev.fromId && (ev.fromId === a.page_id || ev.fromId === a.ig_id)) return 0;
  const text = String(ev.text ?? '').trim();
  // Keyword rules (D-142) work even when AI comment replies are off.
  const trigger = text ? await findTrigger(a, { ...ev, text }) : null;
  const skip = trigger
    ? null
    : a.comment_mode === 'off'
      ? 'Comment replies are off.'
      : !text
        ? 'No text.'
        : null;
  try {
    const [id] = await db('social_comments').insert({
      workspace_id: a.workspace_id,
      account_id: a.id,
      network: ev.network,
      comment_id: ev.commentId.slice(0, 128),
      post_id: ev.postId?.slice(0, 128) ?? null,
      from_id: ev.fromId?.slice(0, 64) ?? null,
      from_name: ev.fromName ? String(ev.fromName).slice(0, 191) : null,
      text: text.slice(0, 5000),
      status: skip ? 'skipped' : 'pending',
      note: skip,
      trigger_id: trigger?.id ?? null,
    });
    if (skip) return 0;
    await enqueue('social.comment', { commentId: id });
    return 1;
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') return 0; // Meta retries webhooks
    throw err;
  }
}

async function botFor(a) {
  return (
    (a.bot_id && (await db('bots').where({ id: a.bot_id }).whereNull('deleted_at').first())) ||
    (await db('bots')
      .where({ workspace_id: a.workspace_id })
      .whereNull('deleted_at')
      .orderBy('id')
      .first())
  );
}

/** Answer one comment with the workspace's assistant, publicly and/or in a private message. */
export async function answerComment(commentRowId) {
  const c = await db('social_comments').where({ id: commentRowId }).first();
  if (!c || c.status !== 'pending') return;
  const a = await db('social_accounts').where({ id: c.account_id }).first();
  const done = (patch) => db('social_comments').where({ id: c.id }).update(patch);
  const trigger =
    c.trigger_id && (await db('comment_triggers').where({ id: c.trigger_id }).first());
  if (trigger && a?.status === 'active') {
    try {
      return await runTrigger(c, trigger, { driver: await driverFor(a), page: pageOf(a) });
    } catch (err) {
      await markTokenError(a, err);
      return done({ status: 'failed', note: graphMessage(err).slice(0, 500) });
    }
  }
  if (!a || a.status !== 'active' || a.comment_mode === 'off')
    return done({ status: 'skipped', note: 'Comment replies are off.' });
  const ws = await db('workspaces').where({ id: a.workspace_id }).whereNull('deleted_at').first();
  const bot = ws && (await botFor(a));
  if (!bot) return done({ status: 'skipped', note: 'No assistant to answer with.' });
  let r;
  try {
    r = await respond({ workspace: ws, bot, message: c.text, channel: c.network });
  } catch (err) {
    return done({
      status: 'failed',
      note: `The assistant couldn’t answer: ${err.message}`.slice(0, 500),
    });
  }
  if (r.handoff || !r.answer)
    return done({ status: 'skipped', note: 'The assistant wasn’t sure; left for a person.' });
  // Public replies stay short; long answers go private when allowed.
  const answer = String(r.answer).trim();
  const driver = await driverFor(a);
  const page = pageOf(a);
  try {
    if (a.comment_mode === 'private' || a.comment_mode === 'both')
      await driver.privateReply(page, { commentId: c.comment_id, message: answer.slice(0, 1000) });
    if (a.comment_mode === 'public' || a.comment_mode === 'both')
      await driver.replyToComment(page, {
        network: c.network,
        commentId: c.comment_id,
        message:
          a.comment_mode === 'both'
            ? 'Thanks for asking! We’ve sent you a message with the details.'
            : answer.slice(0, 2000),
      });
    return done({
      status: 'replied',
      reply: answer,
      reply_mode: a.comment_mode,
      replied_at: new Date(),
    });
  } catch (err) {
    await markTokenError(a, err);
    return done({ status: 'failed', reply: answer, note: graphMessage(err).slice(0, 500) });
  }
}

export async function listComments(ws, { limit = 100 } = {}) {
  const rows = await db('social_comments')
    .join('social_accounts', 'social_accounts.id', 'social_comments.account_id')
    .where('social_comments.workspace_id', ws.id)
    .orderBy('social_comments.id', 'desc')
    .limit(Math.min(Number(limit) || 100, 200))
    .select('social_comments.*', 'social_accounts.page_name', 'social_accounts.ig_username');
  const names = Object.fromEntries(
    (
      await db('comment_triggers')
        .whereIn('id', [...new Set(rows.map((c) => c.trigger_id).filter(Boolean))])
        .select('id', 'name')
    ).map((t) => [t.id, t.name]),
  );
  return rows.map((c) => ({
    id: c.id,
    network: c.network,
    rule: c.trigger_id ? (names[c.trigger_id] ?? null) : null,
    account: c.network === 'instagram' ? `@${c.ig_username}` : c.page_name,
    from: c.from_name,
    text: c.text,
    reply: c.reply,
    replyMode: c.reply_mode,
    status: c.status,
    note: c.note,
    createdAt: c.created_at,
    repliedAt: c.replied_at,
  }));
}

/** Demo Mode: pretend someone commented, so the flow can be seen end to end. */
export async function simulateComment(ws, publicId, { network = 'facebook', text, name }) {
  const a = await accountFor(ws, publicId);
  if (!a.demo) throw new AppError('DEMO_ONLY', 'Test comments are for demo Pages.', 422);
  const n = await recordComment(a, {
    network: network === 'instagram' && a.ig_id ? 'instagram' : 'facebook',
    owner: a.page_id,
    commentId: `demo_${newPublicId()}`,
    postId: null,
    fromId: `demo_${randomToken(6)}`,
    fromName: name || 'Ada (test)',
    text,
  });
  return { queued: n };
}

registerJob('social.publish', async ({ postId }) => publishPost(postId));
registerJob('social.tick', async () => {
  const n = await tick();
  if (n) logger.info({ n }, 'social posts queued');
});
registerJob('social.comment', async ({ commentId }) => answerComment(commentId));
