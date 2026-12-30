/**
 * D-221: restaurants and food vendors. Kitchen hours (no orders while closed, and the AI and store say when
 * it opens), ready-time estimates in every confirmation, dine-in orders from a QR code on each table, the
 * kitchen screen's list of live orders, and the AI's live "kitchen open/closed" facts.
 * Settings live in `commerce.kitchen` (workspaces.settings).
 */
import QRCode from 'qrcode';
import { db } from '../../db/knex.js';
import { env } from '../../config/env.js';
import { AppError } from '../../lib/errors.js';
import { DAYS, DEFAULT_KITCHEN, commerceSettings } from './settings.js';

export { DEFAULT_KITCHEN };
import { addDays, zonedParts } from '../bookings/time.js';
import { formatMoney } from '../../lib/money.js';

export const kitchenOf = (ws) => {
  const k = commerceSettings(ws).kitchen ?? {};
  return {
    ...DEFAULT_KITCHEN,
    ...k,
    hours: k.hours ?? DEFAULT_KITCHEN.hours,
    dineIn: { ...DEFAULT_KITCHEN.dineIn, ...(k.dineIn ?? {}) },
  };
};

const DAY_NAMES = {
  mon: 'Monday',
  tue: 'Tuesday',
  wed: 'Wednesday',
  thu: 'Thursday',
  fri: 'Friday',
  sat: 'Saturday',
  sun: 'Sunday',
};
const pretty = (hhmm) => {
  const [h, m] = hhmm.split(':').map(Number);
  const ap = h >= 12 ? 'pm' : 'am';
  const h12 = h % 12 || 12;
  return m ? `${h12}:${String(m).padStart(2, '0')}${ap}` : `${h12}${ap}`;
};

/**
 * Is the kitchen taking orders now? `{ open, until, opens }`: `until` = closing time today ("9pm"), `opens` =
 * the next opening in words ("today at 10am", "tomorrow at 9am", "Monday at 9am").
 */
export function kitchenStatus(ws, now = new Date()) {
  const k = kitchenOf(ws);
  if (!k.hoursOn) return { open: true, always: true, until: null, opens: null };
  const tz = ws.timezone || 'Africa/Lagos';
  const p = zonedParts(now, tz);
  const today = k.hours[p.weekday] ?? [];
  const cur = today.find(([a, b]) => p.time >= a && (b <= a ? true : p.time < b));
  if (cur) return { open: true, until: pretty(cur[1]), opens: null };
  const later = today.filter(([a]) => a > p.time).sort()[0];
  if (later) return { open: false, until: null, opens: `today at ${pretty(later[0])}` };
  const idx = DAYS.indexOf(p.weekday);
  for (let i = 1; i <= 7; i += 1) {
    const day = DAYS[(idx + i) % 7];
    const first = [...(k.hours[day] ?? [])].sort()[0];
    if (first)
      return {
        open: false,
        until: null,
        opens: `${i === 1 ? 'tomorrow' : DAY_NAMES[day]} at ${pretty(first[0])}`,
        opensDate: addDays(p.date, i),
      };
  }
  return { open: false, until: null, opens: null };
}

export function closedText(ws, st = kitchenStatus(ws)) {
  const k = kitchenOf(ws);
  if (k.closedMessage?.trim()) return k.closedMessage.trim();
  return st.opens
    ? `Sorry, our kitchen is closed right now. We open ${st.opens}, and you can order then.`
    : 'Sorry, we aren’t taking orders right now.';
}

/** Placing an order while the kitchen is closed is refused with when it opens. */
export function assertKitchenOpen(ws, lines = []) {
  // Only food (physical) orders wait for the kitchen; downloads, tokens and airtime go any time.
  if (lines.length && !lines.some((l) => l.kind === 'physical')) return;
  const st = kitchenStatus(ws);
  if (!st.open) throw new AppError('KITCHEN_CLOSED', closedText(ws, st), 422);
}

/** "Ready in about 25 minutes." / "Delivered in about 1 hour 10 minutes." or null. */
export function readyText(ws, fulfilment) {
  const k = kitchenOf(ws);
  if (!k.prepMinutes) return null;
  const mins = k.prepMinutes + (fulfilment === 'delivery' ? k.deliveryMinutes || 0 : 0);
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  const words = [h && `${h} hour${h > 1 ? 's' : ''}`, m && `${m} minutes`]
    .filter(Boolean)
    .join(' ');
  if (fulfilment === 'delivery') return `Delivery in about ${words}.`;
  if (fulfilment === 'table') return `Your food will be at your table in about ${words}.`;
  return `Ready in about ${words}.`;
}

/** A table name from a QR link: "5", "A3", "Terrace 2". */
export function cleanTable(v) {
  const t = String(v ?? '')
    .trim()
    .replace(/[^A-Za-z0-9 -]/g, '')
    .slice(0, 20)
    .trim();
  return t || null;
}

/** One link (+ QR picture) per table: the store opens with dine-in at that table. */
export async function tableLinks(ws) {
  const k = kitchenOf(ws);
  const n = Math.max(1, Math.min(200, Number(k.dineIn.tables) || 1));
  const base = env.APP_URL.replace(/\/$/, '');
  const out = [];
  for (let i = 1; i <= n; i += 1) {
    const url = `${base}/s/${ws.slug}?table=${i}`;
    out.push({
      table: String(i),
      url,
      qr: await QRCode.toDataURL(url, { margin: 1, width: 360 }),
    });
  }
  return out;
}

const OPEN = ['pending_payment', 'paid', 'processing', 'ready', 'out_for_delivery'];

/** The kitchen screen: today's orders still to make or hand over, oldest first. */
export async function kitchenOrders(ws) {
  const since = new Date(Date.now() - 24 * 3600_000);
  const rows = await db('orders')
    .where({ workspace_id: ws.id })
    .whereIn('status', OPEN)
    .where('created_at', '>=', since)
    // Unpaid orders are only cooked when the customer pays at the counter/door.
    .where((q) =>
      q.whereNot({ status: 'pending_payment' }).orWhere({ payment_status: 'pay_on_delivery' }),
    )
    .whereNot({ fulfilment: 'none' })
    .orderBy('created_at', 'asc')
    .limit(100);
  const items = rows.length
    ? await db('order_items')
        .whereIn(
          'order_id',
          rows.map((r) => r.id),
        )
        .select('order_id', 'name', 'qty')
    : [];
  return rows.map((o) => ({
    id: o.public_id,
    number: o.number,
    status: o.status,
    paid: o.payment_status === 'paid',
    payOnDelivery: o.payment_status === 'pay_on_delivery',
    fulfilment: o.fulfilment,
    table: o.table_label,
    customer: o.customer_name,
    phone: o.customer_phone,
    note: o.note,
    total: formatMoney(o.total, o.currency),
    createdAt: o.created_at,
    items: items.filter((i) => i.order_id === o.id).map((i) => ({ name: i.name, qty: i.qty })),
  }));
}

/** Live facts for the assistant (D-221): is the kitchen open, how long food takes, dine-in. */
export function kitchenContext({ workspace: ws }) {
  const s = commerceSettings(ws);
  if (!s.enabled) return [];
  const k = kitchenOf(ws);
  const food = ws.industry === 'restaurant' || ws.industry === 'bakery';
  if (!k.hoursOn && !k.prepMinutes && !food) return [];
  const out = [];
  const st = kitchenStatus(ws);
  if (k.hoursOn)
    out.push(
      st.open
        ? `The kitchen is open and taking orders now${st.until ? ` (until ${st.until} today)` : ''}.`
        : `The kitchen is CLOSED right now and orders can’t be placed${st.opens ? `; it opens ${st.opens}` : ''}. Say so before taking an order; the customer can still ask questions or book a table.`,
    );
  if (k.prepMinutes)
    out.push(
      `Food is usually ready about ${k.prepMinutes} minutes after ordering${k.deliveryMinutes ? `, and delivery takes about ${k.deliveryMinutes} more minutes` : ''}. Give these as estimates, never promises.`,
    );
  if (k.dineIn.enabled)
    out.push(
      'Guests sitting in the restaurant can scan the QR code on their table to order from their phone.',
    );
  return out;
}
