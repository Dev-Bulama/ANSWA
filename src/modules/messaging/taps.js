/**
 * Which of our buttons a customer tapped (D-168). Providers don't always give our button id back:
 * Gupshup sends the postback only on some accounts and payload versions, its Meta format may carry
 * its own id, and some customers type the button's words ("Buy now"). So an id we didn't make is
 * matched by the button's title, against the message the tap answers (context id) first, then the
 * latest messages we sent with buttons.
 */
import { db } from '../../db/knex.js';

const json = (v) => (typeof v === 'string' ? JSON.parse(v) : (v ?? null));
const OURS = /^(shop|book):|^qr_\d+$/;
const norm = (s) =>
  String(s ?? '')
    .toLowerCase()
    .replace(/^\s*\d+[.)]\s*/, '')
    .replace(/[^a-z0-9₦]+/g, ' ')
    .trim();

/** Every button a stored outbound message offered: answer buttons, card buttons, numbered options. */
export function buttonsOf(payload) {
  const p = payload ?? {};
  const all = [
    ...(p.buttons ?? []),
    ...(p.cardButtons ?? []),
    ...(p.productCard?.buttons ?? []),
    ...(p.cards ?? []).flatMap((c) => c?.buttons ?? []),
    ...(p.options ?? []),
  ];
  const seen = new Set();
  return all.filter((b) => b?.id && b.title && !seen.has(b.id) && seen.add(b.id));
}

/** Same title, allowing for the provider's 20-character cut and our "…". */
function sameTitle(a, b) {
  const x = norm(a);
  const y = norm(b).replace(/…$/, '');
  if (!x || !y) return false;
  if (x === y) return true;
  const cut = norm(String(b).replace(/…$/, ''));
  return cut.length >= 8 && x.startsWith(cut);
}

/**
 * @param {{id:number}} conv
 * @param {{buttonId?:string|null, tapped?:boolean, contextId?:string|null, text?:string|null}} ev
 * @returns {Promise<string|null>} our button id, or null when it isn't a tap of ours
 */
export async function resolveTap(
  conv,
  { buttonId = null, tapped = false, contextId = null, text },
) {
  if (buttonId && OURS.test(buttonId)) return buttonId;
  const title = String(text ?? '').trim();
  // Typed words only count when they are a button's words, not a sentence.
  if (!title || title.length > 40 || (!tapped && !buttonId && title.split(/\s+/).length > 4))
    return null;
  const recent = await db('messages')
    .where({ conversation_id: conv.id, direction: 'out' })
    .whereIn('sender', ['bot', 'system', 'agent'])
    .orderBy('id', 'desc')
    .limit(12)
    .select('id', 'payload', 'external_id');
  const rows = recent.map((r) => ({ ...r, buttons: buttonsOf(json(r.payload)) }));
  const answered = contextId ? rows.find((r) => r.external_id === contextId) : null;
  if (answered) {
    const hit = answered.buttons.find((b) => sameTitle(title, b.title));
    if (hit) return hit.id;
  }
  const hits = rows.flatMap((r) => r.buttons.filter((b) => sameTitle(title, b.title)));
  if (!hits.length) return null;
  // A tap: the newest matching button. Typed words: only when they can mean one button.
  if (tapped || buttonId) return hits[0].id;
  return new Set(hits.map((b) => b.id)).size === 1 ? hits[0].id : null;
}
