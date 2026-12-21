/**
 * Ready-made automations (D-182): settings per recipe, event listeners that queue runs, periodic
 * scans (win-back, unanswered quotes), and job `automations.tick` that performs the due runs.
 *
 * Customer messages go to the channel the customer last wrote on (a WhatsApp conversation needs an
 * open 24-hour window or an approved template), then SMS, then email. Every send goes through
 * `canContact()` (DNC, STOP, marketing consent, quiet hours). Runs are de-duplicated per recipe
 * with `dedupe_key`, and each recipe re-checks that the message still makes sense before sending.
 */
import { db } from '../../db/knex.js';
import { on } from '../../lib/events.js';
import { logger } from '../../lib/logger.js';
import { newPublicId } from '../../lib/ids.js';
import { AppError } from '../../lib/errors.js';
import { registerJob } from '../../jobs/registry.js';
import { RECIPES, RECIPE_KEYS, settingsFor } from './recipes.js';
import { personalize } from '../campaigns/personalize.js';
import { canContact } from '../receptionist/compliance.js';
import { availableActions } from '../content/bio.js';

const json = (v, d = null) => (typeof v === 'string' ? JSON.parse(v) : (v ?? d));
const HOUR = 3600_000;
const DAY = 24 * HOUR;
const META_CHANNELS = ['messenger', 'instagram'];

// ---------------- settings ----------------

export function serializeAutomation(key, row, stats = {}) {
  const r = RECIPES[key];
  return {
    key,
    group: r.group,
    title: r.title,
    blurb: r.blurb,
    purpose: r.purpose,
    fields: r.fields,
    vars: r.vars,
    enabled: Boolean(row?.enabled),
    settings: settingsFor(key, json(row?.settings)),
    stats: {
      done: Number(stats.done ?? 0),
      skipped: Number(stats.skipped ?? 0),
      waiting: Number(stats.waiting ?? 0),
      failed: Number(stats.failed ?? 0),
    },
  };
}

/** What a recipe needs before it can do anything useful (shown on the card). */
async function readiness(ws) {
  const [products, services, channels, quotes] = await Promise.all([
    db('products')
      .where({ workspace_id: ws.id, status: 'active' })
      .whereNull('deleted_at')
      .first('id'),
    db('services').where({ workspace_id: ws.id, status: 'active' }).first('id'),
    db('channels')
      .where({ workspace_id: ws.id, status: 'active' })
      .whereNot('type', 'web')
      .first('id'),
    db('sales_documents').where({ workspace_id: ws.id, kind: 'quote' }).first('id'),
  ]);
  const needs = {};
  const noChannel = channels ? null : 'Connect WhatsApp, SMS or another chat channel first.';
  for (const key of ['thank_you', 'reorder', 'win_back', 'rebook', 'no_show', 'quote_nudge'])
    if (noChannel) needs[key] = noChannel;
  if (!products) {
    needs.reorder = 'Add products to your shop first.';
    needs.win_back = 'Add products to your shop first.';
  }
  if (!services) {
    needs.rebook = 'Add a bookable service first.';
    needs.no_show = 'Add a bookable service first.';
  }
  if (!quotes && !needs.quote_nudge) needs.quote_nudge = 'Send your first quote to use this.';
  return needs;
}

/** Things that already run automatically elsewhere, with where to switch them. */
async function builtIns(ws) {
  const { reviewSettings } = await import('../reviews/service.js');
  const { commerceSettings, bookingSettings } = await import('../commerce/settings.js');
  const { invoicingSettings } = await import('../invoicing/service.js');
  const { receptionistSettings } = await import('../receptionist/settings.js');
  const rv = reviewSettings(ws);
  const cs = commerceSettings(ws);
  const bs = bookingSettings(ws);
  return [
    {
      key: 'reviews',
      title: 'Ask for a review after an order or booking',
      enabled: Boolean(rv.enabled !== false && (rv.afterOrder || rv.afterBooking)),
      path: 'reviews/settings',
    },
    {
      key: 'checkout',
      title: 'Follow up unfinished checkouts',
      enabled: Boolean(cs.enabled && cs.followUp?.enabled),
      path: 'orders/settings',
    },
    {
      key: 'booking_reminders',
      title: 'Remind clients before their appointment',
      enabled: Boolean(bs.reminders?.h24 || bs.reminders?.h2),
      path: 'bookings/settings',
    },
    {
      key: 'invoice_reminders',
      title: 'Remind customers about unpaid invoices',
      enabled: invoicingSettings(ws).reminders,
      path: 'orders/documents',
    },
    {
      key: 'text_back',
      title: 'Text back when you miss a call',
      enabled: Boolean(receptionistSettings(ws).missedCallTextBack?.enabled),
      path: 'receptionist/settings',
    },
  ];
}

export async function listAutomations(ws) {
  const rows = await db('automations').where({ workspace_id: ws.id });
  const counts = await db('automation_runs')
    .where({ workspace_id: ws.id })
    .groupBy('automation_id', 'status')
    .select('automation_id', 'status')
    .count({ n: '*' });
  const byId = {};
  for (const c of counts) (byId[c.automation_id] ??= {})[c.status] = Number(c.n);
  const needs = await readiness(ws);
  return {
    automations: RECIPE_KEYS.map((k) => {
      const row = rows.find((r) => r.recipe === k);
      return { ...serializeAutomation(k, row, row ? byId[row.id] : {}), needs: needs[k] ?? null };
    }),
    builtIns: await builtIns(ws),
    currency: ws.currency || 'NGN',
    templates: (
      await db('wa_templates')
        .where({ workspace_id: ws.id, status: 'approved' })
        .orderBy('name')
        .select('public_id', 'name', 'language')
    ).map((t) => ({ id: t.public_id, name: t.name, language: t.language })),
  };
}

function recipeOf(key) {
  if (!RECIPES[key]) throw new AppError('NOT_FOUND', 'Unknown automation', 404);
  return RECIPES[key];
}

export async function saveAutomation(ws, key, { enabled, settings }) {
  const r = recipeOf(key);
  const row = await db('automations').where({ workspace_id: ws.id, recipe: key }).first();
  const merged = { ...settingsFor(key, json(row?.settings)), ...(settings ?? {}) };
  const parsed = r.schema.safeParse(merged);
  if (!parsed.success)
    throw new AppError('VALIDATION', 'Check the settings', 422, {
      details: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    });
  if (parsed.data.templateId) {
    const t = await db('wa_templates')
      .where({ workspace_id: ws.id, public_id: parsed.data.templateId })
      .first('id');
    if (!t) throw new AppError('NOT_FOUND', 'That WhatsApp template wasn’t found', 404);
  }
  const patch = {
    settings: JSON.stringify(parsed.data),
    ...(enabled === undefined ? {} : { enabled }),
  };
  if (row) await db('automations').where({ id: row.id }).update(patch);
  else
    await db('automations').insert({
      public_id: newPublicId(),
      workspace_id: ws.id,
      recipe: key,
      enabled: Boolean(enabled),
      ...patch,
    });
  // Switching off drops what was still waiting, so nothing surprising goes out later.
  if (enabled === false && row)
    await db('automation_runs')
      .where({ automation_id: row.id, status: 'waiting' })
      .update({ status: 'skipped', reason: 'Automation switched off', done_at: new Date() });
  return (await listAutomations(ws)).automations.find((a) => a.key === key);
}

export async function listRuns(ws, key, { limit = 50 } = {}) {
  recipeOf(key);
  const row = await db('automations').where({ workspace_id: ws.id, recipe: key }).first('id');
  if (!row) return [];
  const runs = await db('automation_runs')
    .leftJoin('contacts', 'contacts.id', 'automation_runs.contact_id')
    .where('automation_runs.automation_id', row.id)
    .orderBy('automation_runs.id', 'desc')
    .limit(limit)
    .select(
      'automation_runs.status',
      'automation_runs.run_at',
      'automation_runs.done_at',
      'automation_runs.channel',
      'automation_runs.reason',
      'contacts.public_id as contactId',
      'contacts.name as contactName',
      'contacts.phone_e164 as contactPhone',
    );
  return runs.map((r) => ({
    status: r.status,
    runAt: r.run_at,
    doneAt: r.done_at,
    channel: r.channel,
    reason: r.reason,
    contact: r.contactId
      ? { id: r.contactId, name: r.contactName || r.contactPhone || 'Customer' }
      : null,
  }));
}

// ---------------- queueing ----------------

async function activeAutomation(workspaceId, key) {
  if (!workspaceId) return null;
  return db('automations').where({ workspace_id: workspaceId, recipe: key, enabled: true }).first();
}

/** Queue one run; a second run with the same dedupe key is ignored. */
export async function queueRun(a, { contactId, refType = null, refId = null, dedupe, runAt }) {
  const [id] = await db('automation_runs')
    .insert({
      workspace_id: a.workspace_id,
      automation_id: a.id,
      contact_id: contactId ?? null,
      ref_type: refType,
      ref_id: refId,
      dedupe_key: String(dedupe).slice(0, 120),
      status: 'waiting',
      run_at: runAt ?? new Date(),
    })
    .onConflict(['automation_id', 'dedupe_key'])
    .ignore();
  return Boolean(id);
}

const later = (ms) => new Date(Date.now() + ms);

async function onOrderPaid({ workspaceId, orderId, contactId }) {
  if (!contactId) return;
  const ty = await activeAutomation(workspaceId, 'thank_you');
  if (ty) {
    const s = settingsFor('thank_you', json(ty.settings));
    await queueRun(ty, {
      contactId,
      refType: 'order',
      refId: orderId,
      dedupe: `order:${orderId}`,
      runAt: later(s.delayHours * HOUR),
    });
  }
  const ro = await activeAutomation(workspaceId, 'reorder');
  if (ro) {
    const s = settingsFor('reorder', json(ro.settings));
    await queueRun(ro, {
      contactId,
      refType: 'order',
      refId: orderId,
      dedupe: `order:${orderId}`,
      runAt: later(s.days * DAY),
    });
  }
  const vip = await activeAutomation(workspaceId, 'vip_tag');
  if (vip) {
    const s = settingsFor('vip_tag', json(vip.settings));
    const spent = await totalSpent(workspaceId, contactId);
    // Amounts are typed in major units; orders are stored in minor units.
    if (spent >= Math.round(s.amount * 100))
      await queueRun(vip, {
        contactId,
        refType: 'order',
        refId: orderId,
        dedupe: `vip:${contactId}`,
      });
  }
}

async function totalSpent(workspaceId, contactId) {
  const r = await db('orders')
    .where({ workspace_id: workspaceId, contact_id: contactId, payment_status: 'paid' })
    .sum({ s: 'total' })
    .first();
  return Number(r?.s ?? 0);
}

async function onBooking(key, { workspaceId, bookingId, contactId }) {
  if (!contactId) return;
  const a = await activeAutomation(workspaceId, key);
  if (!a) return;
  const s = settingsFor(key, json(a.settings));
  await queueRun(a, {
    contactId,
    refType: 'booking',
    refId: bookingId,
    dedupe: `booking:${bookingId}`,
    runAt: later(key === 'rebook' ? s.days * DAY : s.delayHours * HOUR),
  });
}

async function onLead({ workspaceId, contactId }) {
  if (!contactId) return;
  const a = await activeAutomation(workspaceId, 'lead_task');
  if (!a) return;
  // One task per lead per day, however many forms they fill in.
  const day = new Date().toISOString().slice(0, 10);
  await queueRun(a, { contactId, dedupe: `lead:${contactId}:${day}` });
}

on('order.paid', (p) => onOrderPaid(p));
on('booking.completed', (p) => onBooking('rebook', p));
on('booking.no_show', (p) => onBooking('no_show', p));
on('lead.received', (p) => onLead(p));

// ---------------- scans ----------------

const SCAN_EVERY = HOUR;
const SCAN_BATCH = 200;

/** Win-back: customers whose last paid order is older than `days`; once per last order. */
async function scanWinBack(a) {
  const s = settingsFor('win_back', json(a.settings));
  const cutoff = new Date(Date.now() - s.days * DAY);
  const rows = await db('orders')
    .where({ workspace_id: a.workspace_id, payment_status: 'paid' })
    .whereNotNull('contact_id')
    .groupBy('contact_id')
    .havingRaw('MAX(paid_at) < ?', [cutoff])
    .select('contact_id')
    .max({ last: 'id' })
    .limit(SCAN_BATCH);
  let n = 0;
  for (const r of rows)
    if (
      await queueRun(a, {
        contactId: r.contact_id,
        refType: 'order',
        refId: r.last,
        dedupe: `wb:${r.contact_id}:${r.last}`,
      })
    )
      n += 1;
  return n;
}

/** Quotes sent `days` ago (within the last two weeks of that) and still unanswered. */
async function scanQuotes(a) {
  const s = settingsFor('quote_nudge', json(a.settings));
  const upto = new Date(Date.now() - s.days * DAY);
  const from = new Date(upto.getTime() - 14 * DAY);
  const docs = await db('sales_documents')
    .where({ workspace_id: a.workspace_id, kind: 'quote' })
    .whereIn('status', ['sent', 'viewed'])
    .whereBetween('sent_at', [from, upto])
    .whereNotNull('contact_id')
    .limit(SCAN_BATCH)
    .select('id', 'contact_id');
  let n = 0;
  for (const d of docs)
    if (
      await queueRun(a, {
        contactId: d.contact_id,
        refType: 'document',
        refId: d.id,
        dedupe: `quote:${d.id}`,
      })
    )
      n += 1;
  return n;
}

const SCANS = { win_back: scanWinBack, quote_nudge: scanQuotes };

export async function runScans(now = new Date()) {
  const due = await db('automations')
    .where({ enabled: true })
    .whereIn('recipe', Object.keys(SCANS))
    .where((q) =>
      q.whereNull('last_scan_at').orWhere('last_scan_at', '<', new Date(now - SCAN_EVERY)),
    );
  for (const a of due) {
    await db('automations').where({ id: a.id }).update({ last_scan_at: now });
    try {
      await SCANS[a.recipe](a);
    } catch (err) {
      logger.warn({ err: err.message, automation: a.id }, 'automation scan failed');
    }
  }
}

// ---------------- running ----------------

/** Recipe-specific facts for the message, or `{ skip }` when it no longer makes sense. */
async function contextFor(key, run, ws, contact) {
  const links = await availableActions(ws);
  const base = { shop_link: links.shop ?? '', booking_link: links.booking ?? '', link: '' };
  if (['thank_you', 'reorder'].includes(key)) {
    const order = await db('orders').where({ id: run.ref_id }).first();
    if (!order || order.payment_status !== 'paid') return { skip: 'Order no longer paid' };
    if (key === 'reorder') {
      const newer = await db('orders')
        .where({ workspace_id: ws.id, contact_id: contact.id, payment_status: 'paid' })
        .where('id', '>', order.id)
        .first('id');
      if (newer) return { skip: 'They ordered again' };
      if (!links.shop) return { skip: 'Your shop has no active products' };
    }
    const item = await db('order_items').where({ order_id: order.id }).orderBy('id').first('name');
    return {
      ...base,
      link: key === 'reorder' ? base.shop_link : (links.shop ?? ''),
      product: item?.name ?? 'order',
    };
  }
  if (key === 'win_back') {
    const newer = await db('orders')
      .where({ workspace_id: ws.id, contact_id: contact.id, payment_status: 'paid' })
      .where('id', '>', run.ref_id)
      .first('id');
    if (newer) return { skip: 'They bought again' };
    const s = settingsFor(key, json(run.settings));
    return { ...base, link: base.shop_link, coupon: s.coupon };
  }
  if (['rebook', 'no_show'].includes(key)) {
    const b = await db('bookings').where({ id: run.ref_id }).first();
    if (!b) return { skip: 'Booking deleted' };
    if (key === 'no_show' && b.status !== 'no_show')
      return { skip: 'Booking is no longer a no-show' };
    const again = await db('bookings')
      .where({ workspace_id: ws.id, contact_id: contact.id })
      .whereNot('status', 'cancelled')
      .where('id', '>', b.id)
      .first('id');
    if (again) return { skip: 'They already booked again' };
    if (!links.booking) return { skip: 'You have no bookable services' };
    const svc = await db('services').where({ id: b.service_id }).first('name');
    return { ...base, link: base.booking_link, service: svc?.name ?? 'appointment' };
  }
  if (key === 'quote_nudge') {
    const d = await db('sales_documents').where({ id: run.ref_id }).first();
    if (!d || !['sent', 'viewed'].includes(d.status)) return { skip: 'Quote already answered' };
    const { docNumber, docUrl } = await import('../invoicing/service.js');
    return { ...base, link: docUrl(d), quote_number: docNumber(d), quote_link: docUrl(d) };
  }
  return base;
}

/** Campaign placeholders first, then this recipe's own ({{shop_link}}, {{product}}, …). */
export function fillVars(text, contact, ws, vars) {
  return personalize(text, contact, ws).replace(/\{\{\s*(\w+)\s*\}\}/g, (all, k) =>
    k in vars ? String(vars[k] ?? '') : all,
  );
}

async function lastInbound(convId) {
  return db('messages')
    .where({ conversation_id: convId, direction: 'in' })
    .orderBy('id', 'desc')
    .first('created_at');
}

/**
 * Send to the customer on the best channel we may use. Returns `{ channel }`, `{ defer }`
 * (quiet hours) or `{ skip }` with the reasons every channel was ruled out.
 */
export async function sendToCustomer(ws, contact, { text, subject, purpose, template, vars }) {
  const { deliver } = await import('../campaigns/deliver.js');
  const reasons = [];
  const tries = [];
  const conv = await db('conversations')
    .join('channels', 'channels.id', 'conversations.channel_id')
    .where({ 'conversations.contact_id': contact.id, 'channels.status': 'active' })
    .whereNot('channels.type', 'web')
    .orderBy('conversations.last_message_at', 'desc')
    .first('conversations.*', 'channels.type as channelType');
  if (conv) tries.push({ kind: 'conv', type: conv.channelType, conv });
  const sms = await db('channels')
    .where({ workspace_id: ws.id, type: 'sms', status: 'active' })
    .first();
  if (sms && conv?.channelType !== 'sms') tries.push({ kind: 'sms', type: 'sms', channel: sms });
  if (contact.email) tries.push({ kind: 'email', type: 'email' });
  if (!tries.length) return { skip: 'No chat, phone number or email to reach them' };

  for (const t of tries) {
    let phone = null;
    if (t.type !== 'email') {
      const link = await db('contact_channels')
        .where({ contact_id: contact.id, type: t.type })
        .orderBy('id', 'desc')
        .first('address');
      phone = link?.address ?? contact.phone_e164 ?? null;
      if (t.kind === 'sms' && !contact.phone_e164 && !link) {
        reasons.push('No phone number for SMS');
        continue;
      }
    }
    const gate = await canContact(ws, {
      phone: /^\+?\d{6,}$/.test(phone ?? '') ? phone : null,
      email: t.type === 'email' ? contact.email : null,
      contactId: contact.id,
      channel: t.type,
      purpose: purpose === 'marketing' ? 'marketing' : 'transactional',
    });
    if (!gate.ok) {
      if (gate.notBefore) return { defer: gate.notBefore };
      reasons.push(`${t.type}: ${gate.reason}`);
      continue;
    }
    try {
      if (t.kind === 'conv') {
        if (t.type === 'whatsapp') {
          const open = t.conv.window_expires_at && new Date(t.conv.window_expires_at) > new Date();
          if (!open) {
            if (!template) {
              reasons.push('WhatsApp: 24-hour window closed and no template chosen');
              continue;
            }
            const channel = await db('channels').where({ id: t.conv.channel_id }).first();
            await deliver({
              ws,
              channel,
              type: 'whatsapp',
              contact,
              template,
              templateVars: [
                String(contact.name ?? '').split(/\s+/)[0] || 'there',
                ws.name,
                vars.link || vars.shop_link || vars.booking_link || ws.name,
                vars.product || vars.service || vars.quote_number || '',
                vars.coupon || '',
              ],
              payload: { automation: true },
            });
            return { channel: 'whatsapp' };
          }
        } else if (META_CHANNELS.includes(t.type)) {
          const last = await lastInbound(t.conv.id);
          if (!last || Date.now() - new Date(last.created_at).getTime() > DAY) {
            reasons.push(`${t.type}: they haven’t written in the last 24 hours`);
            continue;
          }
        }
        const { addMessage } = await import('../widget/service.js');
        await addMessage(t.conv, {
          direction: 'out',
          sender: 'system',
          body: text,
          payload: { automation: true },
        });
        return { channel: t.type };
      }
      if (t.kind === 'sms') {
        await deliver({ ws, channel: t.channel, type: 'sms', contact, body: text });
        return { channel: 'sms' };
      }
      await deliver({ ws, channel: null, type: 'email', contact, body: text, subject });
      return { channel: 'email' };
    } catch (err) {
      reasons.push(`${t.type}: ${err.message}`);
    }
  }
  return { skip: reasons.join('; ').slice(0, 250) || 'No way to reach them' };
}

async function ownerOf(workspaceId) {
  return db('workspace_members')
    .where({ workspace_id: workspaceId, role: 'owner' })
    .orderBy('id')
    .first('user_id');
}

async function runInternal(key, a, run, ws, contact) {
  const s = settingsFor(key, json(a.settings));
  const who = contact.name || contact.phone_e164 || contact.email || 'A customer';
  if (key === 'vip_tag') {
    await db('tags')
      .insert({ public_id: newPublicId(), workspace_id: ws.id, name: s.tag })
      .onConflict(['workspace_id', 'name'])
      .ignore();
    const tag = await db('tags').where({ workspace_id: ws.id, name: s.tag }).first();
    await db('contact_tags')
      .insert({ workspace_id: ws.id, contact_id: contact.id, tag_id: tag.id })
      .onConflict(['contact_id', 'tag_id'])
      .ignore();
    const { notifyWorkspace } = await import('../notifications/service.js');
    await notifyWorkspace(ws.id, ['owner', 'admin'], {
      type: 'automation',
      title: `${who} is now tagged ${s.tag}`,
      body: 'Their total spend passed the amount you set in Automations.',
      link: `/app/w/${ws.public_id}/contacts/${contact.public_id}`,
    });
    return { channel: 'tag' };
  }
  if (key === 'lead_task') {
    const owner = await ownerOf(ws.id);
    const due = new Date(Date.now() + s.dueHours * HOUR);
    await db('tasks').insert({
      public_id: newPublicId(),
      workspace_id: ws.id,
      title: `Call ${who}`.slice(0, 200),
      notes: 'New lead from a form, ad or page (Automations).',
      due_at: due,
      remind_at: due,
      assignee_id: owner?.user_id ?? null,
      created_by: owner?.user_id ?? null,
      contact_id: contact.id,
    });
    return { channel: 'task' };
  }
  return { skip: 'Nothing to do' };
}

async function finish(run, patch) {
  await db('automation_runs')
    .where({ id: run.id })
    .update({ done_at: patch.status === 'waiting' ? null : new Date(), ...patch });
}

/** Perform one due run. */
export async function performRun(run) {
  const a = await db('automations').where({ id: run.automation_id }).first();
  if (!a?.enabled) return finish(run, { status: 'skipped', reason: 'Automation switched off' });
  const r = RECIPES[a.recipe];
  if (!r) return finish(run, { status: 'skipped', reason: 'Unknown automation' });
  const ws = await db('workspaces').where({ id: a.workspace_id }).first();
  const contact = run.contact_id
    ? await db('contacts').where({ id: run.contact_id }).whereNull('deleted_at').first()
    : null;
  if (!contact) return finish(run, { status: 'skipped', reason: 'Contact deleted' });

  if (r.purpose === 'internal') {
    const out = await runInternal(a.recipe, a, run, ws, contact);
    return out.skip
      ? finish(run, { status: 'skipped', reason: out.skip })
      : finish(run, { status: 'done', channel: out.channel });
  }

  const s = settingsFor(a.recipe, json(a.settings));
  const vars = await contextFor(a.recipe, { ...run, settings: a.settings }, ws, contact);
  if (vars.skip) return finish(run, { status: 'skipped', reason: vars.skip });
  const text = fillVars(s.message, contact, ws, vars).trim();
  const template = s.templateId
    ? await db('wa_templates')
        .where({ workspace_id: ws.id, public_id: s.templateId, status: 'approved' })
        .first()
    : null;
  const out = await sendToCustomer(ws, contact, {
    text,
    subject: `A message from ${ws.name}`,
    purpose: r.purpose,
    template,
    vars,
  });
  if (out.defer) return finish(run, { status: 'waiting', run_at: out.defer });
  if (out.skip) return finish(run, { status: 'skipped', reason: out.skip });
  return finish(run, { status: 'done', channel: out.channel });
}

export async function runDue(now = new Date(), limit = 200) {
  const due = await db('automation_runs')
    .where({ status: 'waiting' })
    .where('run_at', '<=', now)
    .orderBy('run_at')
    .limit(limit);
  for (const run of due) {
    // Claim it first, so two workers never send the same message.
    const claimed = await db('automation_runs')
      .where({ id: run.id, status: 'waiting' })
      .update({ status: 'failed', reason: 'Running…' });
    if (!claimed) continue;
    try {
      await performRun(run);
    } catch (err) {
      logger.warn({ err: err.message, run: run.id }, 'automation run failed');
      await finish(run, { status: 'failed', reason: String(err.message).slice(0, 250) });
    }
  }
  return due.length;
}

registerJob('automations.tick', async () => {
  await runScans();
  await runDue();
});
