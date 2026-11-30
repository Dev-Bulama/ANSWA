/**
 * Background commerce work:
 * - commerce.followups: a customer asked about a product (or filled a cart)
 *   and went quiet → one polite follow-up after N hours, within channel rules.
 * - commerce.restock: a product is back in stock → tell everyone who asked.
 */
import { db } from '../../db/knex.js';
import { on } from '../../lib/events.js';
import { enqueue } from '../../jobs/queue.js';
import { registerJob } from '../../jobs/registry.js';
import { messageCustomer } from './customers.js';
import { commerceSettings } from './settings.js';

const json = (v) => (typeof v === 'string' ? JSON.parse(v) : (v ?? null));
const fill = (t, vars) => String(t).replace(/\{\{(\w+)\}\}/g, (_, k) => vars[k] ?? '');

export async function runFollowups(now = new Date()) {
  let sent = 0;
  const workspaces = await db('workspaces')
    .whereNull('deleted_at')
    .select('id', 'name', 'settings', 'public_id', 'currency');
  for (const ws of workspaces) {
    const s = commerceSettings(ws);
    if (!s.enabled || !s.followUp.enabled) continue;
    const cutoff = new Date(now.getTime() - s.followUp.hours * 3600_000);
    const oldest = new Date(now.getTime() - 3 * 86400_000);

    // Carts with items left in a conversation.
    const carts = await db('carts')
      .where({ workspace_id: ws.id, status: 'open' })
      .whereNotNull('conversation_id')
      .whereNull('followed_up_at')
      .whereBetween('last_activity_at', [oldest, cutoff])
      .limit(200);
    for (const cart of carts) {
      const items = json(cart.items) ?? [];
      if (!items.length) continue;
      const conv = await db('conversations').where({ id: cart.conversation_id }).first();
      if (!conv || new Date(conv.last_message_at) > cutoff || conv.bot_paused) continue;
      const p = await db('products')
        .where({ workspace_id: ws.id, public_id: items[0].productId })
        .first('name');
      const contact = await db('contacts').where({ id: conv.contact_id }).first('name');
      const r = await messageCustomer({
        workspace: ws,
        conversationId: conv.id,
        text: fill(s.followUp.message, {
          name: contact?.name?.split(' ')[0] ?? 'there',
          product: p?.name ?? 'your order',
        }),
        buttons: [
          { id: 'shop:checkout', title: 'Checkout' },
          { id: 'shop:cart', title: 'View cart' },
        ],
      });
      await db('carts')
        .where({ id: cart.id })
        .update({ followed_up_at: now, status: r.chat ? 'open' : 'abandoned' });
      if (r.chat) sent++;
    }

    // Product questions with no order.
    const inquiries = await db('product_inquiries as i')
      .join('conversations as c', 'c.id', 'i.conversation_id')
      .where('i.workspace_id', ws.id)
      .where('i.converted', false)
      .whereNull('i.followed_up_at')
      .whereBetween('i.created_at', [oldest, cutoff])
      .where('c.last_message_at', '<', cutoff)
      .where('c.bot_paused', false)
      .whereNotExists(
        db('carts')
          .whereRaw('carts.conversation_id = i.conversation_id')
          .whereNotNull('followed_up_at'),
      )
      .select('i.id', 'i.conversation_id', 'i.product_id', 'c.contact_id')
      .orderBy('i.id', 'desc')
      .limit(200);
    const done = new Set();
    for (const q of inquiries) {
      await db('product_inquiries').where({ id: q.id }).update({ followed_up_at: now });
      if (done.has(q.conversation_id)) continue; // one follow-up per conversation
      done.add(q.conversation_id);
      const p = await db('products')
        .where({ id: q.product_id })
        .first('name', 'public_id', 'status');
      if (!p || p.status !== 'active') continue;
      const contact = await db('contacts').where({ id: q.contact_id }).first('name');
      const r = await messageCustomer({
        workspace: ws,
        conversationId: q.conversation_id,
        text: fill(s.followUp.message, {
          name: contact?.name?.split(' ')[0] ?? 'there',
          product: p.name,
        }),
        buttons: [{ id: `shop:add:${p.public_id}`, title: 'Add to cart' }],
      });
      if (r.chat) sent++;
    }
  }
  return sent;
}

registerJob('commerce.followups', async () => {
  await runFollowups();
});

registerJob('commerce.restock', async ({ productId }) => {
  const p = await db('products').where({ id: productId }).first();
  if (!p || p.status !== 'active') return;
  const ws = await db('workspaces').where({ id: p.workspace_id }).first();
  const s = commerceSettings(ws);
  const waiting = await db('restock_requests').where({ product_id: p.id }).whereNull('notified_at');
  for (const r of waiting) {
    const contact = await db('contacts').where({ id: r.contact_id }).first('email', 'name');
    await messageCustomer({
      workspace: ws,
      conversationId: r.conversation_id,
      text: fill(s.restockMessage, { product: p.name, name: contact?.name ?? '' }),
      buttons: [{ id: `shop:add:${p.public_id}`, title: 'Add to cart' }],
    });
    await db('restock_requests').where({ id: r.id }).update({ notified_at: new Date() });
  }
});

on('product.restocked', ({ productId }) =>
  enqueue(
    'commerce.restock',
    { productId },
    { uniqueKey: `restock:${productId}:${Math.floor(Date.now() / 60000)}` },
  ),
);

/**
 * Keep each assistant's "Products & prices" knowledge source in step with the
 * catalogue, so answers quote today's prices and stock (D-061).
 */
export async function syncCatalogKnowledge(workspaceId) {
  const bots = await db('bots').where({ workspace_id: workspaceId }).whereNull('deleted_at');
  const hasProducts = await db('products')
    .where({ workspace_id: workspaceId, status: 'active' })
    .whereNull('deleted_at')
    .first('id');
  for (const bot of bots) {
    let source = await db('kb_sources')
      .where({ bot_id: bot.id, type: 'catalog' })
      .whereRaw("JSON_EXTRACT(options, '$.fromShop') = true")
      .first();
    if (!source && !hasProducts) continue;
    if (!source) {
      const { newPublicId } = await import('../../lib/ids.js');
      await db('kb_sources').insert({
        public_id: newPublicId(),
        workspace_id: workspaceId,
        bot_id: bot.id,
        type: 'catalog',
        title: 'Products & prices (from your catalogue)',
        options: JSON.stringify({ fromShop: true }),
        status: 'queued',
        resync: 'none',
      });
      source = await db('kb_sources')
        .where({ bot_id: bot.id, type: 'catalog' })
        .whereRaw("JSON_EXTRACT(options, '$.fromShop') = true")
        .first();
    }
    await enqueue(
      'kb.ingest',
      { sourceId: source.id },
      {
        queue: 'crawl',
        workspaceId,
        maxAttempts: 3,
        timeoutS: 600,
        uniqueKey: `kbshop:${source.id}:${Math.floor(Date.now() / 30_000)}`,
      },
    );
  }
}

registerJob('commerce.kb_sync', async ({ workspaceId }) => {
  await syncCatalogKnowledge(workspaceId);
});

const debounceSync = ({ workspaceId }) =>
  enqueue(
    'commerce.kb_sync',
    { workspaceId },
    {
      workspaceId,
      delayMs: 20_000,
      uniqueKey: `kbsync:${workspaceId}:${Math.floor(Date.now() / 60_000)}`,
    },
  );
for (const ev of [
  'product.created',
  'product.updated',
  'product.deleted',
  'product.restocked',
  'catalog.imported',
])
  on(ev, debounceSync);
