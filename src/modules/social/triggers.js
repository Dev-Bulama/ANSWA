/**
 * Comment to DM (D-142). A business sets keyword rules ("comment PRICE and we'll send it to you"):
 * when a new Facebook or Instagram comment matches, the person gets one private message (Meta
 * private reply: one message per comment, within 7 days) and, optionally, a short public reply.
 * When they answer the DM, it lands in the inbox like any Messenger / Instagram chat and the
 * assistant carries on.
 *
 * Rules run before the general AI comment replies (`comment_mode`), and they work even when those
 * are off. Most specific wins: a rule for one post, then one Page, then every Page.
 */
import { db } from '../../db/knex.js';
import { AppError, notFound } from '../../lib/errors.js';
import { newPublicId } from '../../lib/ids.js';

export const MAX_TRIGGERS = 50;
const json = (v, d = null) => (v == null ? d : typeof v === 'string' ? JSON.parse(v) : v);
const norm = (s) =>
  String(s ?? '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

export function serializeTrigger(t, accounts = []) {
  const acc = accounts.find((a) => a.id === t.account_id);
  return {
    id: t.public_id,
    name: t.name,
    accountId: acc?.public_id ?? null,
    accountName: acc ? acc.page_name : null,
    keywords: json(t.keywords, []),
    match: t.match,
    network: t.network,
    postId: t.post_id,
    dmMessage: t.dm_message,
    linkUrl: t.link_url,
    publicReply: t.public_reply,
    enabled: Boolean(t.enabled),
    stats: { matched: t.matched, sent: t.sent, failed: t.failed },
    lastFiredAt: t.last_fired_at,
    createdAt: t.created_at,
  };
}

async function accountsOf(wsId) {
  return db('social_accounts').where({ workspace_id: wsId }).select('id', 'public_id', 'page_name');
}

export async function listTriggers(ws) {
  const rows = await db('comment_triggers').where({ workspace_id: ws.id }).orderBy('id');
  const accounts = await accountsOf(ws.id);
  return rows.map((t) => serializeTrigger(t, accounts));
}

async function triggerFor(ws, publicId) {
  const t = await db('comment_triggers')
    .where({ workspace_id: ws.id, public_id: String(publicId) })
    .first();
  if (!t) throw notFound('Rule');
  return t;
}

async function rowFrom(ws, input) {
  const row = {};
  if (input.accountId !== undefined) {
    if (input.accountId) {
      const a = await db('social_accounts')
        .where({ workspace_id: ws.id, public_id: input.accountId })
        .whereNot('status', 'disconnected')
        .first();
      if (!a) throw notFound('Page');
      row.account_id = a.id;
    } else row.account_id = null;
  }
  if (input.name !== undefined) row.name = input.name;
  if (input.keywords !== undefined) {
    const kws = [...new Set(input.keywords.map(norm).filter(Boolean))];
    row.keywords = JSON.stringify(kws);
  }
  if (input.match !== undefined) row.match = input.match;
  if (input.network !== undefined) row.network = input.network;
  if (input.postId !== undefined) row.post_id = postIdFrom(input.postId);
  if (input.dmMessage !== undefined) row.dm_message = input.dmMessage;
  if (input.linkUrl !== undefined) row.link_url = input.linkUrl || null;
  if (input.publicReply !== undefined) row.public_reply = input.publicReply || null;
  if (input.enabled !== undefined) row.enabled = input.enabled;
  return row;
}

/** A post can be given as its Graph id or pasted as a link; we keep the numeric id. */
export function postIdFrom(v) {
  const s = String(v ?? '').trim();
  if (!s) return null;
  if (/^[\w-]{1,128}$/.test(s)) return s;
  const m =
    s.match(/story_fbid=(\d+)/) ||
    s.match(/\/posts\/(?:pfbid)?([\w]+)/) ||
    s.match(/\/(?:p|reel)\/([\w-]+)/) ||
    s.match(/\/(\d{6,})\/?(?:\?|$)/);
  if (!m) throw new AppError('BAD_POST', 'That doesn’t look like a post link or ID.', 422);
  return m[1].slice(0, 128);
}

export async function createTrigger(ws, input) {
  const n = await db('comment_triggers').where({ workspace_id: ws.id }).count({ n: '*' }).first();
  if (Number(n.n) >= MAX_TRIGGERS)
    throw new AppError('TOO_MANY', `You can have up to ${MAX_TRIGGERS} comment rules.`, 422);
  const row = await rowFrom(ws, input);
  if (input.match !== 'any' && !json(row.keywords, []).length)
    throw new AppError('NO_KEYWORDS', 'Add at least one keyword, or choose “Any comment”.', 422);
  const publicId = newPublicId();
  await db('comment_triggers').insert({ ...row, public_id: publicId, workspace_id: ws.id });
  return serializeTrigger(await triggerFor(ws, publicId), await accountsOf(ws.id));
}

export async function updateTrigger(ws, publicId, input) {
  const t = await triggerFor(ws, publicId);
  const row = await rowFrom(ws, input);
  if (Object.keys(row).length) await db('comment_triggers').where({ id: t.id }).update(row);
  return serializeTrigger(await triggerFor(ws, publicId), await accountsOf(ws.id));
}

export async function deleteTrigger(ws, publicId) {
  const t = await triggerFor(ws, publicId);
  await db('comment_triggers').where({ id: t.id }).delete();
}

/** Does this comment text match a rule? */
export function matches(t, text) {
  const words = norm(text);
  if (t.match === 'any') return Boolean(words);
  const kws = json(t.keywords, []);
  if (t.match === 'exact') return kws.includes(words);
  const padded = ` ${words} `;
  return kws.some((k) => padded.includes(` ${k} `));
}

/** The rule (if any) for a new comment on account `a`. Post rules beat Page rules beat global ones. */
export async function findTrigger(a, ev) {
  const rows = await db('comment_triggers')
    .where({ workspace_id: a.workspace_id, enabled: true })
    .where((q) => q.whereNull('account_id').orWhere('account_id', a.id))
    .whereIn('network', ['all', ev.network]);
  const post = String(ev.postId ?? '');
  const onPost = (t) =>
    !t.post_id || post === t.post_id || post.endsWith(`_${t.post_id}`) || post.includes(t.post_id);
  const rank = (t) => (t.post_id ? 0 : t.account_id ? 1 : 2) + (t.match === 'any' ? 3 : 0);
  return (
    rows
      .filter((t) => onPost(t) && matches(t, ev.text))
      .sort((x, y) => rank(x) - rank(y) || x.id - y.id)[0] ?? null
  );
}

const firstName = (n) => String(n ?? '').split(/\s+/)[0] || 'there';
export const fill = (text, c) =>
  String(text ?? '')
    .replace(/\{name\}/gi, firstName(c.from_name))
    .trim();

/** The private message for a rule: their text with {name} filled in, plus the link. */
export function dmText(t, c) {
  const body = fill(t.dm_message, c);
  return (t.link_url && !body.includes(t.link_url) ? `${body}\n\n${t.link_url}` : body).slice(
    0,
    1000,
  );
}

/** Someone who already got this rule's DM in the last week doesn't get it again. */
export async function alreadySent(t, c) {
  if (!c.from_id) return false;
  const since = new Date(Date.now() - 7 * 86400e3);
  const row = await db('social_comments')
    .where({ trigger_id: t.id, from_id: c.from_id, status: 'replied' })
    .whereNot('id', c.id)
    .where('replied_at', '>', since)
    .first('id');
  return Boolean(row);
}

/** Send a rule's DM (and public reply). `driver`/`page` come from the social service. */
export async function runTrigger(c, t, { driver, page }) {
  const done = (patch) => db('social_comments').where({ id: c.id }).update(patch);
  await db('comment_triggers')
    .where({ id: t.id })
    .update({ matched: db.raw('matched + 1'), last_fired_at: new Date() });
  if (await alreadySent(t, c))
    return done({ status: 'skipped', note: `Already sent “${t.name}” to this person this week.` });
  const dm = dmText(t, c);
  try {
    await driver.privateReply(page, { commentId: c.comment_id, message: dm });
  } catch (err) {
    await db('comment_triggers')
      .where({ id: t.id })
      .update({ failed: db.raw('failed + 1') });
    throw err;
  }
  await db('comment_triggers')
    .where({ id: t.id })
    .update({ sent: db.raw('sent + 1') });
  if (t.public_reply)
    await driver
      .replyToComment(page, {
        network: c.network,
        commentId: c.comment_id,
        message: fill(t.public_reply, c).slice(0, 500),
      })
      .catch(() => {}); // the DM is what matters
  return done({ status: 'replied', reply: dm, reply_mode: 'private', replied_at: new Date() });
}
