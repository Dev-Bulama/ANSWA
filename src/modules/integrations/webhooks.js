/**
 * Outgoing webhooks (Zapier/Make-compatible triggers). Domain events become
 * signed JSON POSTs with retries and a delivery log. Signature header:
 *   X-Webhook-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<raw body>">
 * Receivers should reject timestamps older than 5 minutes (replay protection).
 */
import { db } from '../../db/knex.js';
import { on } from '../../lib/events.js';
import { encrypt, decrypt, hmac, randomToken } from '../../lib/crypto.js';
import { newPublicId } from '../../lib/ids.js';
import { safeFetch } from '../../lib/ssrf.js';
import { logger } from '../../lib/logger.js';
import { enqueue } from '../../jobs/queue.js';
import { registerJob } from '../../jobs/registry.js';
import { notifyWorkspace } from '../notifications/service.js';

const json = (v) => (typeof v === 'string' ? JSON.parse(v) : (v ?? null));
export const DISABLE_AFTER = 15;

let fetcher = (url, opts) => safeFetch(url, opts);
/** Tests replace the HTTP transport. */
export function setWebhookFetcher(fn) {
  fetcher = fn ?? ((url, opts) => safeFetch(url, opts));
}

// ---------- payloads ----------
async function contactData(id) {
  const c = id && (await db('contacts').where({ id }).first());
  if (!c) return null;
  const tags = await db('contact_tags as x')
    .join('tags as t', 't.id', 'x.tag_id')
    .where('x.contact_id', c.id)
    .pluck('t.name');
  return {
    id: c.public_id,
    name: c.name,
    email: c.email,
    phone: c.phone_e164,
    company: c.company,
    city: c.city,
    country: c.country,
    lifecycle: c.lifecycle,
    leadScore: c.lead_score,
    tags,
    customFields: json(c.custom_fields) ?? {},
    source: c.source,
    createdAt: c.created_at,
  };
}
async function conversationData(id) {
  const c = await db('conversations as c')
    .join('channels as ch', 'ch.id', 'c.channel_id')
    .where('c.id', id)
    .first('c.*', 'ch.type as channel');
  if (!c) return null;
  return {
    conversation: {
      id: c.public_id,
      channel: c.channel,
      status: c.status,
      rating: c.rating,
      handoffReason: c.handoff_reason,
      createdAt: c.created_at,
      closedAt: c.closed_at,
    },
    contact: await contactData(c.contact_id),
  };
}
async function dealData(id) {
  const d = await db('deals as d')
    .join('pipeline_stages as s', 's.id', 'd.stage_id')
    .join('pipelines as p', 'p.id', 'd.pipeline_id')
    .where('d.id', id)
    .first('d.*', 's.name as stage', 's.kind', 'p.name as pipeline');
  if (!d) return null;
  return {
    deal: {
      id: d.public_id,
      title: d.title,
      value: Number(d.value_minor),
      currency: d.currency,
      pipeline: d.pipeline,
      stage: d.stage,
      status: d.kind,
      closedAt: d.closed_at,
    },
    contact: await contactData(d.contact_id),
  };
}

/** Event catalogue: what subscribers can choose, and how each payload is built. */
export const WEBHOOK_EVENTS = {
  'contact.created': {
    label: 'New contact',
    build: async (p) => ({ contact: await contactData(p.contactId) }),
  },
  'lead.captured': {
    label: 'New lead (shared email or phone)',
    build: async (p) => ({ contact: await contactData(p.contactId), source: p.source ?? null }),
  },
  'form.submitted': {
    label: 'Chat form filled in',
    build: async (p) => {
      const f = await db('chat_forms').where({ id: p.formId }).first('public_id', 'title');
      return {
        form: f ? { id: f.public_id, title: f.title } : null,
        answers: p.data ?? {},
        contact: p.contactId ? await contactData(p.contactId) : null,
      };
    },
  },
  'contact.updated': {
    label: 'Contact updated',
    build: async (p) => ({ contact: await contactData(p.contactId), fields: p.fields ?? [] }),
  },
  'message.received': {
    label: 'New customer message',
    build: async (p) => {
      const m = await db('messages')
        .where({ conversation_id: p.conversationId, sender: 'contact' })
        .orderBy('id', 'desc')
        .first('public_id', 'body', 'created_at');
      return {
        ...(await conversationData(p.conversationId)),
        message: m ? { id: m.public_id, text: m.body, at: m.created_at } : null,
      };
    },
  },
  'email.received': {
    label: 'New business email received',
    build: async (p) => {
      const m = await db('email_messages').where({ id: p.emailId }).first();
      const t = m && (await db('email_threads').where({ id: m.thread_id }).first());
      if (!m || !t) return null;
      return {
        email: {
          id: m.public_id,
          threadId: t.public_id,
          from: { address: m.from_addr, name: m.from_name },
          to: typeof m.to === 'string' ? JSON.parse(m.to) : m.to,
          subject: m.subject,
          text: String(m.text ?? '').slice(0, 10_000),
          receivedAt: m.received_at,
        },
      };
    },
  },
  'conversation.handoff': {
    label: 'Customer needs a person',
    build: async (p) => ({ ...(await conversationData(p.conversationId)), reason: p.reason }),
  },
  'conversation.closed': {
    label: 'Conversation closed',
    build: async (p) => conversationData(p.conversationId),
  },
  'conversation.rated': {
    label: 'Conversation rated',
    build: async (p) => ({ ...(await conversationData(p.conversationId)), rating: p.rating }),
  },
  'deal.created': { label: 'New deal', build: async (p) => dealData(p.dealId) },
  'deal.stage_changed': {
    label: 'Deal moved stage',
    build: async (p) => ({ ...(await dealData(p.dealId)), from: p.from, to: p.to }),
  },
  'deal.won': { label: 'Deal won', build: async (p) => dealData(p.dealId) },
  'monitor.down': { label: 'Website monitor down', build: async (p) => monitorData(p) },
  'monitor.up': { label: 'Website monitor back up', build: async (p) => monitorData(p) },
  'monitor.expiring': {
    label: 'SSL certificate or domain expiring soon',
    build: async (p) => monitorData(p),
  },
  'booking.created': { label: 'New booking', build: async (p) => bookingData(p) },
  'booking.cancelled': { label: 'Booking cancelled', build: async (p) => bookingData(p) },
  'order.paid': { label: 'Order paid', build: async (p) => orderData(p) },
  'call.completed': { label: 'Call completed', build: async (p) => callData(p) },
};

async function bookingData(p) {
  const b = await db('bookings as b')
    .join('services as s', 's.id', 'b.service_id')
    .where('b.id', p.bookingId)
    .first('b.*', 's.name as service_name');
  if (!b) return null;
  return {
    booking: {
      id: b.public_id,
      service: b.service_name,
      status: b.status,
      startsAt: b.starts_at,
      endsAt: b.ends_at,
      price: { amount: Number(b.price), currency: b.currency },
      customer: { name: b.customer_name, phone: b.customer_phone, email: b.customer_email },
      channel: b.channel,
      notes: b.notes,
      cancelReason: b.cancel_reason,
    },
    contact: b.contact_id ? await contactData(b.contact_id) : null,
  };
}

async function orderData(p) {
  const o = await db('orders').where({ id: p.orderId }).first();
  if (!o) return null;
  const items = await db('order_items').where({ order_id: o.id });
  return {
    order: {
      id: o.public_id,
      number: o.number,
      status: o.status,
      paymentStatus: o.payment_status,
      total: { amount: Number(o.total), currency: o.currency },
      items: items.map((i) => ({
        name: i.name,
        quantity: i.qty,
        unitPrice: Number(i.unit_price),
      })),
      customer: { name: o.customer_name, phone: o.customer_phone, email: o.customer_email },
      fulfilment: o.fulfilment,
      address: o.address,
      paidAt: o.paid_at,
    },
    contact: o.contact_id ? await contactData(o.contact_id) : null,
  };
}

async function callData(p) {
  const c = await db('calls').where({ id: p.callId }).first();
  if (!c) return null;
  return {
    call: {
      id: c.public_id,
      direction: c.direction,
      from: c.from_number,
      to: c.to_number,
      outcome: c.outcome,
      afterHours: Boolean(c.after_hours),
      startedAt: c.started_at,
      endedAt: c.ended_at,
      durationSeconds: c.duration_s,
      summary: c.summary,
    },
    contact: c.contact_id ? await contactData(c.contact_id) : null,
  };
}

async function monitorData(p) {
  const m = await db('monitors').where({ id: p.monitorId }).first();
  if (!m) return null;
  const inc = p.incidentId ? await db('incidents').where({ id: p.incidentId }).first() : null;
  return {
    monitor: {
      id: m.public_id,
      name: m.name,
      type: m.type,
      url: m.url,
      state: m.state,
      lastError: m.last_error,
      lastStatus: m.last_status,
      responseMs: m.last_ms,
      expiresAt: m.expires_at,
    },
    incident: inc
      ? {
          id: inc.public_id,
          startedAt: inc.started_at,
          resolvedAt: inc.resolved_at,
          cause: inc.cause,
        }
      : null,
  };
}
/** Triggers that arrive with later modules (shown as coming soon). */
export const UPCOMING_EVENTS = [];

export function publicWebhook(w) {
  return {
    id: w.public_id,
    url: w.url,
    description: w.description,
    events: json(w.events) ?? [],
    enabled: Boolean(w.enabled),
    failureCount: w.failure_count,
    disabledAt: w.disabled_at,
    lastDeliveryAt: w.last_delivery_at,
    createdAt: w.created_at,
  };
}

export const newSecret = () => `whsec_${randomToken(24)}`;
export const signature = (secret, timestamp, body) =>
  `t=${timestamp},v1=${hmac(secret, `${timestamp}.${body}`)}`;

export async function createWebhook(repo, { url, description, events }) {
  const secret = newSecret();
  const id = newPublicId();
  await repo.insert('webhooks', {
    public_id: id,
    url,
    description: description ?? null,
    events: JSON.stringify(events),
    secret_enc: encrypt(secret),
  });
  return { webhook: await repo.findByPublicId('webhooks', id), secret };
}

/** Queue one delivery (also used for "Send test" and "Redeliver"). */
export async function queueDelivery(workspaceId, webhook, event, data) {
  const id = newPublicId();
  const payload = {
    id,
    event,
    createdAt: new Date().toISOString(),
    workspace: {
      id: (await db('workspaces').where({ id: workspaceId }).first('public_id')).public_id,
    },
    data,
  };
  const [rowId] = await db('webhook_deliveries').insert({
    public_id: id,
    workspace_id: workspaceId,
    webhook_id: webhook.id,
    event,
    payload: JSON.stringify(payload),
  });
  await enqueue(
    'webhook.deliver',
    { deliveryId: rowId },
    { workspaceId, maxAttempts: 6, queue: 'default' },
  );
  return id;
}

// Fan out every catalogued domain event to subscribed webhooks.
on('*', async (p, event) => {
  if (!WEBHOOK_EVENTS[event] || !p?.workspaceId) return;
  const hooks = (await db('webhooks').where({ workspace_id: p.workspaceId, enabled: true })).filter(
    (w) => (json(w.events) ?? []).includes(event),
  );
  if (!hooks.length) return;
  const data = await WEBHOOK_EVENTS[event].build(p);
  if (!data) return;
  for (const w of hooks) await queueDelivery(p.workspaceId, w, event, data);
});

registerJob('webhook.deliver', async ({ deliveryId }, job) => {
  const d = await db('webhook_deliveries').where({ id: deliveryId }).first();
  if (!d || d.status === 'succeeded') return;
  const w = await db('webhooks').where({ id: d.webhook_id }).first();
  if (!w || !w.enabled) {
    await db('webhook_deliveries')
      .where({ id: d.id })
      .update({ status: 'failed', response_body: 'Webhook disabled' });
    return;
  }
  const body = typeof d.payload === 'string' ? d.payload : JSON.stringify(d.payload);
  const ts = Math.floor(Date.now() / 1000);
  const started = Date.now();
  let status = null;
  let text;
  let ok = false;
  try {
    const res = await fetcher(w.url, {
      method: 'POST',
      timeoutMs: 10_000,
      maxBytes: 64 * 1024,
      maxRedirects: 0,
      headers: {
        'content-type': 'application/json',
        'user-agent': 'Webhooks/1.0',
        'x-webhook-id': d.public_id,
        'x-webhook-event': d.event,
        'x-webhook-timestamp': String(ts),
        'x-webhook-signature': signature(decrypt(w.secret_enc), ts, body),
      },
      body,
    });
    status = res.status;
    text = typeof res.text === 'function' ? res.text() : String(res.text ?? '');
    ok = status >= 200 && status < 300;
  } catch (err) {
    text = err.message;
  }
  const last = job.attempts >= job.max_attempts;
  await db('webhook_deliveries')
    .where({ id: d.id })
    .update({
      attempts: db.raw('attempts + 1'),
      response_status: status,
      response_body: String(text).slice(0, 1000),
      duration_ms: Date.now() - started,
      status: ok ? 'succeeded' : last ? 'failed' : 'pending',
    });
  await db('webhooks')
    .where({ id: w.id })
    .update({ last_delivery_at: new Date(), ...(ok ? { failure_count: 0 } : {}) });
  if (ok) return;
  if (last) {
    await db('webhooks').where({ id: w.id }).increment('failure_count', 1);
    const fresh = await db('webhooks').where({ id: w.id }).first('failure_count', 'url');
    if (fresh.failure_count >= DISABLE_AFTER) {
      await db('webhooks').where({ id: w.id }).update({ enabled: false, disabled_at: new Date() });
      const ws = await db('workspaces').where({ id: w.workspace_id }).first('public_id');
      await notifyWorkspace(w.workspace_id, ['owner', 'admin'], {
        type: 'webhook_disabled',
        title: 'A webhook was switched off after repeated failures',
        body: fresh.url,
        link: `/app/w/${ws.public_id}/integrations`,
      });
    }
    logger.info({ webhook: w.public_id, status }, 'webhook delivery failed permanently');
    return;
  }
  // Throwing schedules a retry with exponential backoff.
  throw new Error(`Webhook endpoint answered ${status ?? 'with a network error'}`);
});
