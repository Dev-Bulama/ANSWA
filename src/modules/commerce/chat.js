/**
 * Selling and booking inside the conversation, on every channel.
 * Deterministic actions run before the AI: button taps (shop:*, book:*),
 * numbered replies on channels without buttons, "where is my order?",
 * booking and cart intents. Shopping questions still get an AI answer, with
 * matching product cards attached (D-060).
 */
import { kitchenContext } from './kitchen.js';
import { db } from '../../db/knex.js';
import { env } from '../../config/env.js';
import { AppError } from '../../lib/errors.js';
import { formatMoney } from '../../lib/money.js';
import * as catalog from './catalog.js';
import * as cartSvc from './cart.js';
import { recentOrdersForContact, orderUrl, STATUS_LABEL } from './orders.js';
import { commerceSettings, bookingSettings } from './settings.js';
import { nextSlots } from '../bookings/availability.js';
import { cancelBooking, createBooking, manageUrl } from '../bookings/service.js';
import { formatWhen } from '../bookings/time.js';
import { utilityChat, utilitySalesContext } from './utility-chat.js';
import { registerContextProvider } from '../ai/chat.service.js';
import { cardImagePath } from './card-image.js';

const base = () => env.APP_URL.replace(/\/$/, '');
const json = (v) => (typeof v === 'string' ? JSON.parse(v) : (v ?? null));
const short = (s, n = 20) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

const RE = {
  wismo:
    /\b(where('?s| is)? my (order|package|delivery)|track(ing)? (my )?order|order status|status of my order|has my order)\b/i,
  orderNo: /#\s?(\d{4,7})\b/,
  book: /\b(book|booking|appointment|reserve|reservation|schedule|slot|available times?|availability)\b/i,
  cancelBooking:
    /\b(cancel|can'?t make|cannot make)\b.*\b(booking|appointment|reservation|visit)\b/i,
  moveBooking: /\b(reschedule|move|change)\b.*\b(booking|appointment|reservation|time)\b/i,
  cart: /\b(my cart|view cart|show (my )?cart|what('?s| is) in my cart)\b/i,
  checkout:
    /\b(check ?out|pay now|place (my |the )?order|complete (my )?order|i('?m| am) ready to pay)\b/i,
  shopping:
    /\b(price|prices|how much|cost|do you (have|sell)|you sell|buy|order|menu|catalog(ue)?|in stock|available|shop|products?|deliver)\b/i,
  // "What products do you have?", "what do you sell", "send me your menu / price list" (D-137).
  browse:
    /\b(what (else )?(products?|items?|things?|goods) (do |did )?(you|u) (have|sell|offer|got)|what (do|can) (you|u) (sell|offer)|what (do|have) (you|u) (have|got) (for sale|in stock|available)|(show|send|share|see|view)( me| us)? (all )?(your |the )?(products?|items?|goods|catalog(ue)?|menu|price ?list|stock)|(your|the) (products?|catalog(ue)?|menu|price ?list)|price ?list|catalog(ue)?|menu)\b/i,
};

/**
 * Messaging channels that show a product as its own message: photo, name, price and buttons
 * (WhatsApp interactive message with an image header, Messenger/Instagram generic template,
 * Telegram photo with inline buttons). The delivery job falls back to a numbered list when the
 * provider can't (D-133).
 */
export const CARD_CHANNELS = new Set([
  'whatsapp',
  'messenger',
  'instagram',
  'telegram',
  'line',
  'viber',
]);

const listText = (cards) =>
  cards
    .map((c, i) => `${i + 1}. ${c.name}: ${c.price}${c.inStock ? '' : ' (sold out)'}`)
    .join('\n');

const absolute = (u) => (!u ? null : /^https?:\/\//.test(u) ? u : `${base()}${u}`);

/** One product as a message for a messaging channel (D-133). */
export function cardMessage(c) {
  const lines = [`*${c.name}*`, `${c.price}${c.inStock ? '' : ' (sold out)'}`];
  if (c.blurb) lines.push(c.blurb);
  const buttons = c.utility
    ? [{ id: c.buttonId, title: 'Buy now' }]
    : !c.inStock
      ? [{ id: c.buttonId, title: 'Notify me' }]
      : c.multi
        ? [{ id: c.buttonId, title: 'Choose options' }]
        : [
            { id: c.buttonId, title: 'Add to cart' },
            { id: `shop:buy:${c.id}`, title: 'Buy now' },
          ];
  return { id: c.id, text: lines.join('\n'), image: absolute(c.cardImage ?? c.image), buttons };
}

/** Cards on a messaging channel: kept out of the text, with a fallback list for the delivery job. */
function richCards(cards) {
  const buttons = cards.slice(0, 3).map((c) => ({
    id: c.buttonId,
    title: short(`${c.verb} ${c.name}`, 20),
  }));
  return {
    cards: cards.map(cardMessage),
    cardsText: `\n\n${listText(cards)}`,
    cardButtons: buttons,
    options: buttons,
  };
}

/** Build a reply. Channels without buttons get numbered options instead. */
function reply(channel, body, { buttons = [], cards = [], link = null } = {}) {
  const noButtons = channel === 'sms';
  let text = body;
  const btns = buttons.slice(0, 10);
  if (cards.length && CARD_CHANNELS.has(channel)) {
    const rich = richCards(cards);
    if (link) text += `\n${link.url}`;
    return {
      body: text,
      payload: {
        buttons: btns.length && btns.length <= 3 ? btns : null,
        cards: rich.cards,
        cardsText: rich.cardsText,
        cardButtons: btns.length ? null : rich.cardButtons,
        link,
        options: btns.length ? btns : rich.options,
      },
    };
  }
  if (cards.length && channel !== 'widget') text += `\n\n${listText(cards)}`;
  if (btns.length && (noButtons || btns.length > 3))
    text += `\n\n${btns.map((b, i) => `Reply ${i + 1} for ${b.title}`).join('\n')}`;
  if (link && channel !== 'widget') text += `\n${link.url}`;
  return {
    body: text,
    payload: {
      buttons: noButtons ? null : btns.length > 3 && channel !== 'widget' ? null : btns,
      cards: channel === 'widget' ? cards : null,
      link,
      options: btns,
    },
  };
}

const blurb = (d) => {
  const t = String(d ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  return t ? short(t, 120) : null;
};

function card(p) {
  const multi = p.variants.length > 0;
  if (p.utility)
    return {
      id: p.id,
      name: p.name,
      price: multi
        ? `from ${formatMoney(Math.min(...p.variants.map((v) => v.price)), p.currency)}`
        : p.priceLabel,
      image: p.images[0] ?? null,
      cardImage: cardImagePath(p),
      inStock: true,
      buttonId: `shop:util:${p.id}`,
      buttonTitle: 'Buy now',
      verb: 'Buy',
      utility: true,
      blurb: blurb(p.description),
    };
  const base = {
    id: p.id,
    name: p.name,
    price: multi
      ? `from ${formatMoney(Math.min(...p.variants.map((v) => v.price)), p.currency)}`
      : p.priceLabel,
    image: p.images[0] ?? null,
    cardImage: cardImagePath(p),
    inStock: p.inStock,
    ...(p.action && p.action !== 'cart'
      ? {
          buttonId: `shop:ask:${p.id}`,
          buttonTitle: 'Ask about this',
          verb: 'Ask',
          multi,
          blurb: blurb(p.description),
        }
      : {}),
  };
  if (base.buttonId) return base;
  return {
    ...base,
    buttonId: p.inStock ? `shop:add:${p.id}` : `shop:notify:${p.id}`,
    buttonTitle: p.inStock ? (multi ? 'Choose options' : 'Add to cart') : 'Notify me',
    verb: p.inStock ? 'Add' : 'Notify',
    multi,
    blurb: blurb(p.description),
  };
}

/** On channels without buttons, "2" means the 2nd option of our last message. */
/** A reply of just a number ("2") picks that option from the last bot message's buttons. */
export async function numberedChoice(conv, text) {
  const m = /^\s*(\d{1,2})\s*$/.exec(text ?? '');
  if (!m) return null;
  const recent = await db('messages')
    .where({ conversation_id: conv.id, direction: 'out' })
    .whereIn('sender', ['bot', 'system'])
    .orderBy('id', 'desc')
    .limit(6)
    .select('payload');
  // Product cards sent with buttons have none to number: the answer above them does (D-137).
  const last = recent.map((r) => json(r.payload) ?? {}).find((p) => !p.productCard || p.options);
  const opts = last?.options ?? [];
  return opts[Number(m[1]) - 1]?.id ?? null;
}

async function cartReply(ws, conv, channel, lead) {
  const cart = await cartSvc.cartForConversation(conv, channel);
  const t = await cartSvc.totals(ws, cart);
  if (!t.lines.length)
    return reply(
      channel,
      `${lead ? `${lead}\n\n` : ''}Your cart is empty. Tell me what you’re looking for!`,
    );
  return reply(channel, `${lead ? `${lead}\n\n` : ''}${cartSvc.cartSummaryText(t)}`, {
    buttons: [
      { id: 'shop:checkout', title: 'Checkout' },
      { id: 'shop:clear', title: 'Empty cart' },
    ],
  });
}

async function serviceButtons(ws, channel, lead = 'What would you like to book?') {
  const services = await db('services')
    .where({ workspace_id: ws.id, status: 'active' })
    .orderBy(['sort', 'name'])
    .limit(10);
  if (!services.length) return null;
  if (services.length === 1) return slotButtons(ws, services[0], channel);
  return reply(channel, lead, {
    buttons: services.map((s) => ({
      id: `book:svc:${s.public_id}`,
      title: short(s.name, channel === 'widget' ? 40 : 20),
    })),
    link: { url: `${base()}/book/${ws.slug}`, label: 'See all times' },
  });
}

async function slotButtons(ws, service, channel, lead = null) {
  const tz = ws.timezone || 'UTC';
  const slots = await nextSlots(ws, service, 3);
  const page = `${base()}/book/${ws.slug}?service=${service.slug}`;
  if (!slots.length)
    return reply(
      channel,
      `${lead ? `${lead}\n\n` : ''}${service.name} is fully booked for the next two weeks. Want me to add you to the waitlist?`,
      {
        buttons: [{ id: `book:wait:${service.public_id}`, title: 'Join waitlist' }],
        link: { url: page, label: 'See the calendar' },
      },
    );
  const price = Number(service.price)
    ? ` (${formatMoney(service.price, service.currency)}${Number(service.deposit) ? `, ${formatMoney(service.deposit, service.currency)} deposit` : ''})`
    : '';
  return reply(
    channel,
    `${lead ? `${lead}\n\n` : ''}${service.name}${price}: here are the next free times. Tap one to book it.`,
    {
      buttons: slots.map((s) => ({
        id: `book:slot:${service.public_id}:${Math.round(s.start.getTime() / 60000)}`,
        title: short(formatWhen(s.start, tz), 20),
      })),
      link: { url: page, label: 'More times' },
    },
  );
}

/**
 * Run a deterministic action if the message asks for one.
 * @returns {Promise<null | {body: string, payload: object}>}
 */
export async function chatAction({ workspace: ws, conv, text, buttonId = null, channel }) {
  const commerceOn = commerceSettings(ws).enabled;
  const bookingsOn = bookingSettings(ws).enabled;
  // Typing the number of a listed option picks it, in the web chat too (the list is numbered there).
  const id = buttonId ?? (await numberedChoice(conv, text));
  const contact = conv.contact_id
    ? await db('contacts').where({ id: conv.contact_id }).first()
    : null;

  // Utilities (tokens, airtime, data, TV): their own step-by-step purchase (D-110).
  if (commerceOn && (!id || id.startsWith('shop:u'))) {
    const u = await utilityChat({ ws, conv, contact, id, text, channel, reply });
    if (u) return u;
  }

  if (id?.startsWith('shop:') && commerceOn) {
    const [, action, productId, variantId] = id.split(':');
    if (action === 'ask') {
      const p = await db('products')
        .where({ workspace_id: ws.id, public_id: productId, status: 'active' })
        .whereNull('deleted_at')
        .first();
      if (!p) return reply(channel, 'Sorry, that isn’t available any more.');
      return reply(
        channel,
        `Happy to help with ${p.name}! What would you like to know: the price, availability, or ${p.kind === 'listing' ? 'arranging a viewing' : 'how to get it'}? Ask me here and I’ll answer, or bring in the team.`,
      );
    }
    if (action === 'add' || action === 'notify' || action === 'buy') {
      const p = await db('products')
        .where({ workspace_id: ws.id, public_id: productId })
        .whereNull('deleted_at')
        .first();
      if (!p || p.status !== 'active')
        return reply(channel, 'Sorry, that product isn’t available any more.');
      if (p.kind === 'utility')
        return utilityChat({
          ws,
          conv,
          contact,
          id: `shop:util:${productId}${variantId ? `:${variantId}` : ''}`,
          text,
          channel,
          reply,
        });
      const full = (await catalog.hydrate([p]))[0];
      // Properties, made-to-order and price-on-request items are talked through, not carted (D-199).
      if (action !== 'notify' && full.action !== 'cart')
        return chatAction({
          workspace: ws,
          conv,
          text,
          buttonId: `shop:ask:${productId}`,
          channel,
        });
      if (action === 'notify') {
        if (contact)
          await db.raw(
            'INSERT IGNORE INTO restock_requests (workspace_id, product_id, contact_id, conversation_id) VALUES (?,?,?,?)',
            [ws.id, p.id, contact.id, conv.id],
          );
        return reply(channel, `Done! I’ll message you here as soon as ${p.name} is back in stock.`);
      }
      if (full.variants.length && !variantId) {
        const avail = full.variants.filter((v) => v.inStock);
        if (!avail.length)
          return reply(channel, `${p.name} is sold out right now.`, {
            buttons: [{ id: `shop:notify:${p.public_id}`, title: 'Notify me' }],
          });
        return reply(
          channel,
          `Which ${full.options[0]?.name?.toLowerCase() ?? 'option'} would you like for ${p.name}?`,
          {
            buttons: avail.map((v) => ({
              id: `shop:${action === 'buy' ? 'buy' : 'add'}:${p.public_id}:${v.id}`,
              title: short(`${v.name} · ${v.priceLabel}`, channel === 'widget' ? 40 : 20),
            })),
          },
        );
      }
      try {
        const cart = await cartSvc.setItem(await cartSvc.cartForConversation(conv, channel), {
          productId,
          variantId: variantId ?? null,
          qty: 1,
          add: true,
        });
        // "Buy now": straight to checkout.
        if (action === 'buy')
          return chatAction({ workspace: ws, conv, text: '', buttonId: 'shop:checkout', channel });
        const t = await cartSvc.totals(ws, cart);
        const v = variantId ? full.variants.find((x) => x.id === variantId) : null;
        return reply(
          channel,
          `Added ${p.name}${v ? ` (${v.name})` : ''} to your cart ✅\nCart: ${t.count} item${t.count === 1 ? '' : 's'}, ${t.labels.subtotal}`,
          {
            buttons: [
              { id: 'shop:checkout', title: 'Checkout' },
              { id: 'shop:cart', title: 'View cart' },
            ],
          },
        );
      } catch (err) {
        if (err.code === 'OUT_OF_STOCK')
          return reply(channel, `${err.message} Want me to tell you when it’s back?`, {
            buttons: [{ id: `shop:notify:${p.public_id}`, title: 'Notify me' }],
          });
        if (err instanceof AppError) return reply(channel, err.message);
        throw err;
      }
    }
    if (action === 'cart') return cartReply(ws, conv, channel);
    if (action === 'clear') {
      const cart = await cartSvc.cartForConversation(conv, channel);
      await db('carts')
        .where({ id: cart.id })
        .update({ items: JSON.stringify([]) });
      return reply(channel, 'Your cart is empty now.');
    }
    if (action === 'checkout') {
      const cart = await cartSvc.cartForConversation(conv, channel);
      const t = await cartSvc.totals(ws, cart);
      if (!t.lines.length)
        return reply(channel, 'Your cart is empty. Tell me what you’d like and I’ll add it.');
      const url = `${base()}/s/${ws.slug}/checkout/${cart.token}`;
      return reply(
        channel,
        `${cartSvc.cartSummaryText(t)}\n\nChoose delivery or pickup and pay securely here:`,
        { link: { url, label: 'Checkout & pay' } },
      );
    }
  }

  if (id?.startsWith('book:') && bookingsOn) {
    const [, action, a, b] = id.split(':');
    if (action === 'svc') {
      const service = await db('services')
        .where({ workspace_id: ws.id, public_id: a, status: 'active' })
        .first();
      return service
        ? slotButtons(ws, service, channel)
        : reply(channel, 'That service isn’t available any more.');
    }
    if (action === 'slot') {
      const service = await db('services').where({ workspace_id: ws.id, public_id: a }).first();
      if (!service) return reply(channel, 'That service isn’t available any more.');
      try {
        const { booking, payment } = await createBooking(ws, {
          service,
          start: new Date(Number(b) * 60000),
          conversation: conv,
          channel,
          customer: {
            name: contact?.name ?? null,
            phone: contact?.phone_e164 ?? null,
            email: contact?.email ?? null,
          },
          chat: false,
        });
        const when = formatWhen(new Date(booking.starts_at), ws.timezone || 'UTC');
        if (payment)
          return reply(
            channel,
            `Great, ${service.name} on ${when} is held for you. Pay the ${formatMoney(booking.deposit, booking.currency)} deposit to confirm it:`,
            {
              link: { url: payment.checkout_url, label: 'Pay deposit' },
            },
          );
        return reply(
          channel,
          `You’re booked ✅ ${service.name} on ${when}.${service.location ? `\n📍 ${service.location}` : ''}\nWe’ll remind you before. Need to change it?`,
          {
            link: { url: manageUrl(booking), label: 'Manage booking' },
          },
        );
      } catch (err) {
        if (err.code === 'SLOT_TAKEN')
          return slotButtons(ws, service, channel, 'Sorry, that time was just taken.');
        if (err instanceof AppError) return reply(channel, err.message);
        throw err;
      }
    }
    if (action === 'wait') {
      const service = await db('services').where({ workspace_id: ws.id, public_id: a }).first();
      if (service && contact) {
        const { joinWaitlist } = await import('../bookings/service.js');
        const { todayIn } = await import('../bookings/time.js');
        await joinWaitlist(ws, service, {
          contactId: contact.id,
          conversationId: conv.id,
          date: todayIn(ws.timezone || 'UTC'),
        });
      }
      return reply(channel, 'You’re on the waitlist. I’ll message you here if a slot opens up.');
    }
    if (action === 'cancel') {
      const bk = await db('bookings')
        .where({ workspace_id: ws.id, public_id: a, contact_id: contact?.id ?? 0 })
        .first();
      if (!bk) return reply(channel, 'I couldn’t find that booking.');
      try {
        await cancelBooking(ws, bk, { by: 'customer', chat: false });
        return reply(channel, 'Your booking is cancelled. Want to pick another time?', {
          buttons: [
            {
              id: `book:svc:${(await db('services').where({ id: bk.service_id }).first('public_id')).public_id}`,
              title: 'Book again',
            },
          ],
        });
      } catch (err) {
        if (err instanceof AppError) return reply(channel, err.message);
        throw err;
      }
    }
    if (action === 'keep')
      return reply(channel, 'No problem, your booking stays as it is. See you then!');
  }

  const t = String(text ?? '');
  if (!t.trim()) return null;

  // Where is my order?
  if (commerceOn && (RE.wismo.test(t) || (RE.orderNo.test(t) && /order/i.test(t)))) {
    const orders = await recentOrdersForContact(ws.id, contact?.id, 3);
    const num = RE.orderNo.exec(t)?.[1];
    const list = num ? orders.filter((o) => String(o.number) === num) : orders;
    if (!list.length)
      return reply(
        channel,
        num
          ? `I can’t find order #${num} for this chat. If you ordered with another phone number or email, a team member can look it up for you.`
          : 'I can’t find an order from this chat yet. If you ordered with another phone number or email, tell me the order number and a team member will check.',
      );
    return reply(
      channel,
      list
        .map(
          (o) =>
            `Order #${o.number}: ${STATUS_LABEL[o.status]}${o.status === 'pending_payment' ? ' (not paid yet)' : ''} · ${formatMoney(o.total, o.currency)}`,
        )
        .join('\n'),
      { link: { url: orderUrl(list[0]), label: `Track order #${list[0].number}` } },
    );
  }

  if (bookingsOn && contact && (RE.cancelBooking.test(t) || RE.moveBooking.test(t))) {
    const upcoming = await db('bookings')
      .where({ workspace_id: ws.id, contact_id: contact.id })
      .whereIn('status', ['confirmed', 'pending_deposit'])
      .where('starts_at', '>', new Date())
      .orderBy('starts_at')
      .first();
    if (upcoming) {
      const service = await db('services').where({ id: upcoming.service_id }).first();
      const when = formatWhen(new Date(upcoming.starts_at), ws.timezone || 'UTC');
      if (RE.cancelBooking.test(t))
        return reply(channel, `Cancel ${service.name} on ${when}?`, {
          buttons: [
            { id: `book:cancel:${upcoming.public_id}`, title: 'Yes, cancel it' },
            { id: `book:keep:${upcoming.public_id}`, title: 'Keep it' },
          ],
        });
      return reply(
        channel,
        `You can pick a new time for ${service.name} (currently ${when}) here:`,
        { link: { url: manageUrl(upcoming), label: 'Reschedule' } },
      );
    }
  }

  if (bookingsOn && RE.book.test(t) && !RE.shopping.test(t.replace(RE.book, ''))) {
    const r = await serviceButtons(ws, channel);
    if (r) return r;
  }

  if (commerceOn && RE.cart.test(t)) return cartReply(ws, conv, channel);
  if (commerceOn && RE.checkout.test(t)) {
    const cart = await db('carts').where({ conversation_id: conv.id, status: 'open' }).first();
    if (cart && (json(cart.items) ?? []).length)
      return chatAction({ workspace: ws, conv, text: '', buttonId: 'shop:checkout', channel });
  }
  return null;
}

/**
 * Product cards to attach to an AI answer (and remember the interest): products matching a
 * shopping question, plus any product the customer or the AI named ("jollof?", "Our Jollof Rice
 * is ₦3,500"), so the customer can add it to the cart straight away (D-133).
 */
export async function productCardsFor(ws, conv, text, channel, answer = '') {
  if (!commerceSettings(ws).enabled || channel === 'voice') return null;
  const limit = channel === 'widget' ? 4 : 3;
  const named = await catalog.productsNamedIn(ws.id, [text, answer], limit);
  const searched = RE.shopping.test(String(text ?? ''))
    ? await catalog.searchProducts(ws.id, text, limit)
    : [];
  const seen = new Set();
  let products = [...named, ...searched]
    .filter((p) => !seen.has(p.id) && seen.add(p.id))
    .slice(0, limit);
  // A general "what do you sell?" shows the best of the catalogue (D-137).
  if (!products.length && RE.browse.test(String(text ?? '')))
    products = await catalog.topProducts(ws.id, limit);
  if (!products.length) return null;
  const rows = await db('products')
    .where({ workspace_id: ws.id })
    .whereIn(
      'public_id',
      products.map((p) => p.id),
    )
    .select('id');
  for (const row of rows)
    await db.raw(
      'INSERT IGNORE INTO product_inquiries (workspace_id, conversation_id, product_id) VALUES (?,?,?)',
      [ws.id, conv.id, row.id],
    );
  const cards = products.map(card);
  if (channel === 'widget') return { cards, buttons: null, options: null };
  if (CARD_CHANNELS.has(channel)) return { text: '', ...richCards(cards), buttons: null };
  const buttons = cards.slice(0, 3).map((c) => ({
    id: c.buttonId,
    title: short(`${c.verb} ${c.name}`, 20),
  }));
  return {
    text: `\n\n${listText(cards)}${channel === 'sms' ? `\n\n${buttons.map((b, i) => `Reply ${i + 1} for ${b.title}`).join('\n')}` : ''}`,
    buttons: channel === 'sms' ? null : buttons,
    options: buttons,
  };
}

/**
 * The AI knows a product the moment it is saved (D-133): products the question names or is
 * about go into the prompt with today's price, options and stock, ahead of the knowledge base
 * (which re-indexes the catalogue in the background).
 */
export async function liveProductContext({ workspace, text }) {
  if (!commerceSettings(workspace).enabled) return [];
  const named = await catalog.productsNamedIn(workspace.id, [text], 4);
  const shopping = RE.shopping.test(String(text ?? ''));
  const searched = shopping ? await catalog.searchProducts(workspace.id, text, 4) : [];
  const seen = new Set();
  const products = [...named, ...searched]
    .filter((p) => !seen.has(p.id) && seen.add(p.id))
    .slice(0, 5);
  if (!products.length)
    return shopping || RE.browse.test(String(text ?? '')) ? catalogueOverview(workspace) : [];
  const lines = products.map((p) =>
    [
      `${p.name}: ${p.priceLabel}${p.inStock ? '' : ' (out of stock right now)'}`,
      p.variants.length
        ? `Options: ${p.variants.map((v) => `${v.name} ${v.priceLabel}${v.inStock ? '' : ' (sold out)'}`).join(', ')}`
        : null,
      p.description ? String(p.description).replace(/\s+/g, ' ').slice(0, 400) : null,
    ]
      .filter(Boolean)
      .join('\n'),
  );
  return [
    {
      key: 'live:products',
      kind: 'live',
      id: 0,
      title: 'Products (current prices and stock)',
      url: null,
      sourceType: 'catalog',
      text: `${lines.join('\n\n')}\n\nThe customer can tap Add to cart or Buy now under the product to order here in the chat.`,
      score: 1,
      cos: null,
    },
  ];
}

/**
 * "What do you sell?" names no product: give the AI the catalogue itself (names and prices of
 * up to 15 products, in-stock first), so it lists them instead of saying it doesn't know (D-137).
 */
async function catalogueOverview(workspace) {
  const products = await catalog.topProducts(workspace.id, 15);
  if (!products.length) return [];
  const total = await db('products')
    .where({ workspace_id: workspace.id, status: 'active' })
    .whereNull('deleted_at')
    .count({ n: '*' })
    .first();
  const more = Number(total?.n ?? 0) - products.length;
  return [
    {
      key: 'live:catalogue',
      kind: 'live',
      id: 0,
      title: 'What the business sells (current prices)',
      url: null,
      sourceType: 'catalog',
      text: `${products
        .map((p) => `- ${p.name}: ${p.priceLabel}${p.inStock ? '' : ' (out of stock right now)'}`)
        .join(
          '\n',
        )}${more > 0 ? `\n…and ${more} more products.` : ''}\n\nThe customer can tap Add to cart or Buy now under the products shown in the chat, or ask about any product by name.`,
      score: 1,
      cos: null,
    },
  ];
}

registerContextProvider(liveProductContext);
// D-221: kitchen open/closed, preparation time and dine-in for restaurants.
registerContextProvider(kitchenContext);
registerContextProvider(async (ctx) =>
  commerceSettings(ctx.workspace).enabled ? utilitySalesContext(ctx) : [],
);
