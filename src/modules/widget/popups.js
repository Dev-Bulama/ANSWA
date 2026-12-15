/**
 * Proactive chat popups (D-140). Rules live in the widget config (`popups`); the widget decides when
 * to show one (time on page, scroll depth, leaving the page, page address). Here: what the widget is
 * sent, the daily shown / clicked / chats counters, and starting a chat from a popup.
 */
import { db } from '../../db/knex.js';

/** Enabled popups only, without anything the visitor doesn't need. */
export function publicPopups(w) {
  return (w.popups ?? [])
    .filter((p) => p.enabled !== false && p.message)
    .map((p) => ({
      id: p.id,
      message: p.message,
      trigger: p.trigger ?? 'time',
      delaySec: p.delaySec ?? 10,
      scrollPct: p.scrollPct ?? 50,
      pages: String(p.pages ?? '')
        .split(',')
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean),
      repeat: p.repeat ?? 'visit',
    }));
}

export function findPopup(w, id) {
  return id ? (w.popups ?? []).find((p) => p.id === id && p.enabled !== false) : null;
}

const COLUMN = { shown: 'shown', clicked: 'clicked', chat: 'chats' };

/** Count one popup event for today (UTC). */
export async function countPopup(bot, popupId, event) {
  const col = COLUMN[event];
  if (!col) return;
  const day = new Date().toISOString().slice(0, 10);
  await db.raw(
    `INSERT INTO widget_popup_stats (workspace_id, bot_id, popup_id, day, ${col}) VALUES (?,?,?,?,1)
     ON DUPLICATE KEY UPDATE ${col} = ${col} + 1`,
    [bot.workspace_id, bot.id, popupId, day],
  );
}

/** Last 30 days per popup, for the dashboard editor. */
export async function popupStats(bot, days = 30) {
  const since = new Date(Date.now() - days * 86400_000).toISOString().slice(0, 10);
  const rows = await db('widget_popup_stats')
    .where({ workspace_id: bot.workspace_id, bot_id: bot.id })
    .where('day', '>=', since)
    .groupBy('popup_id')
    .select('popup_id')
    .sum({ shown: 'shown', clicked: 'clicked', chats: 'chats' });
  return Object.fromEntries(
    rows.map((r) => [
      r.popup_id,
      { shown: Number(r.shown), clicked: Number(r.clicked), chats: Number(r.chats) },
    ]),
  );
}
