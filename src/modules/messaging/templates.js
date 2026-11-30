/**
 * WhatsApp message templates: draft → submit to the provider → approval
 * status synced back (polling job + manual sync). Demo channels are reviewed
 * by a background job so the whole flow can be tried without Meta.
 */
import { z } from 'zod';
import { db } from '../../db/knex.js';
import { AppError, notFound } from '../../lib/errors.js';
import { newPublicId } from '../../lib/ids.js';
import { logger } from '../../lib/logger.js';
import { enqueue } from '../../jobs/queue.js';
import { registerJob } from '../../jobs/registry.js';
import { emitToWorkspace } from '../../realtime/io.js';
import { channelDriver } from '../../adapters/channels/index.js';
import { addMessage } from '../widget/service.js';
import { assertCanSend } from './outbound.js';

const json = (v) => (typeof v === 'string' ? JSON.parse(v) : (v ?? null));
const PLACEHOLDER = /\{\{(\d+)\}\}/g;

const button = z.discriminatedUnion('type', [
  z.object({ type: z.literal('QUICK_REPLY'), text: z.string().trim().min(1).max(25) }),
  z.object({
    type: z.literal('URL'),
    text: z.string().trim().min(1).max(25),
    url: z.url().max(2000),
  }),
  z.object({
    type: z.literal('PHONE_NUMBER'),
    text: z.string().trim().min(1).max(25),
    phone: z
      .string()
      .trim()
      .regex(/^\+?[0-9 ]{6,20}$/),
  }),
]);

export const templateSchema = z.object({
  name: z
    .string()
    .trim()
    .regex(/^[a-z0-9_]{1,512}$/, 'Use lowercase letters, numbers and underscores'),
  language: z
    .string()
    .trim()
    .regex(/^[a-z]{2,3}(_[A-Z]{2})?$/)
    .default('en'),
  category: z.enum(['MARKETING', 'UTILITY', 'AUTHENTICATION']),
  header: z.string().trim().max(60).nullish(),
  body: z.string().trim().min(1).max(1024),
  footer: z.string().trim().max(60).nullish(),
  buttons: z.array(button).max(10).default([]),
  examples: z.array(z.string().trim().min(1).max(200)).max(20).default([]),
});

/** Placeholders must be {{1}}…{{n}} with no gaps, and each needs an example value. */
export function checkTemplate(t) {
  const nums = [...t.body.matchAll(PLACEHOLDER)].map((m) => Number(m[1]));
  const unique = [...new Set(nums)].sort((a, b) => a - b);
  if (unique.some((n, i) => n !== i + 1))
    throw new AppError('TEMPLATE_INVALID', 'Number variables in order: {{1}}, {{2}}, {{3}}…', 422);
  if (t.examples.length < unique.length)
    throw new AppError(
      'TEMPLATE_INVALID',
      `Add an example for each of the ${unique.length} variables.`,
      422,
    );
  if (/^\s*\{\{\d+\}\}|\{\{\d+\}\}\s*$/.test(t.body))
    throw new AppError('TEMPLATE_INVALID', 'The message can’t start or end with a variable.', 422);
  if (t.header && PLACEHOLDER.test(t.header))
    throw new AppError('TEMPLATE_INVALID', 'Headers can’t contain variables here.', 422);
  return unique.length;
}

/** Provider (Graph API) components from our editor shape. */
export function metaComponents(c, examples = []) {
  const out = [];
  if (c.header) out.push({ type: 'HEADER', format: 'TEXT', text: c.header });
  const n = [...new Set([...c.body.matchAll(PLACEHOLDER)].map((m) => m[1]))].length;
  out.push({
    type: 'BODY',
    text: c.body,
    ...(n ? { example: { body_text: [examples.slice(0, n)] } } : {}),
  });
  if (c.footer) out.push({ type: 'FOOTER', text: c.footer });
  if (c.buttons?.length)
    out.push({
      type: 'BUTTONS',
      buttons: c.buttons.map((b) =>
        b.type === 'URL'
          ? { type: 'URL', text: b.text, url: b.url }
          : b.type === 'PHONE_NUMBER'
            ? { type: 'PHONE_NUMBER', text: b.text, phone_number: b.phone }
            : { type: 'QUICK_REPLY', text: b.text },
      ),
    });
  return out;
}

export function renderTemplate(c, vars = []) {
  const body = c.body.replace(PLACEHOLDER, (_, i) => vars[Number(i) - 1] ?? `{{${i}}}`);
  return [c.header ? `*${c.header}*` : null, body, c.footer ? `_${c.footer}_` : null]
    .filter(Boolean)
    .join('\n\n');
}

export function serializeTemplate(t, channel) {
  const c = json(t.components);
  return {
    id: t.public_id,
    channelId: channel?.public_id,
    name: t.name,
    language: t.language,
    category: t.category,
    status: t.status,
    header: c.header ?? null,
    body: c.body,
    footer: c.footer ?? null,
    buttons: c.buttons ?? [],
    examples: json(t.examples) ?? [],
    variables: [...new Set([...c.body.matchAll(PLACEHOLDER)].map((m) => m[1]))].length,
    rejectionReason: t.rejection_reason,
    submittedAt: t.submitted_at,
    updatedAt: t.updated_at,
  };
}

export async function getTemplate(repo, publicId) {
  const t = await repo.table('wa_templates').where({ public_id: publicId }).first();
  if (!t) throw notFound('Template');
  return t;
}

export async function saveTemplate(repo, channel, input, existing = null) {
  if (channel.type !== 'whatsapp')
    throw new AppError('NOT_WHATSAPP', 'Templates are a WhatsApp feature.', 422);
  checkTemplate(input);
  if (existing && !['draft', 'rejected'].includes(existing.status))
    throw new AppError(
      'TEMPLATE_LOCKED',
      'Submitted templates can’t be edited. Duplicate it under a new name instead.',
      409,
    );
  const row = {
    name: input.name,
    language: input.language,
    category: input.category,
    components: JSON.stringify({
      header: input.header || null,
      body: input.body,
      footer: input.footer || null,
      buttons: input.buttons,
    }),
    examples: JSON.stringify(input.examples),
    status: 'draft',
    rejection_reason: null,
  };
  try {
    if (existing) {
      await repo.table('wa_templates').where({ id: existing.id }).update(row);
      return repo.table('wa_templates').where({ id: existing.id }).first();
    }
    const publicId = newPublicId();
    await repo.insert('wa_templates', { ...row, public_id: publicId, channel_id: channel.id });
    return repo.table('wa_templates').where({ public_id: publicId }).first();
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY')
      throw new AppError(
        'TEMPLATE_EXISTS',
        'A template with that name and language already exists.',
        409,
      );
    throw err;
  }
}

export async function submitTemplate(repo, channel, t) {
  if (!['draft', 'rejected'].includes(t.status))
    throw new AppError('TEMPLATE_LOCKED', 'This template was already submitted.', 409);
  const driver = await channelDriver(channel);
  if (!driver.createTemplate)
    throw new AppError(
      'UNSUPPORTED',
      'Create templates for this provider in its own console, then sync.',
      422,
    );
  const c = json(t.components);
  let res;
  try {
    res = await driver.createTemplate({
      name: t.name,
      language: t.language,
      category: t.category,
      components: metaComponents(c, json(t.examples)),
    });
  } catch (err) {
    throw new AppError(
      'TEMPLATE_SUBMIT_FAILED',
      `WhatsApp didn’t accept the template: ${err.message}`,
      422,
    );
  }
  const status = ['approved', 'rejected', 'pending'].includes(res.status) ? res.status : 'pending';
  await repo.table('wa_templates').where({ id: t.id }).update({
    status,
    external_id: res.externalId,
    submitted_at: new Date(),
    rejection_reason: null,
  });
  if (driver.isMock)
    await enqueue(
      'messaging.template.review',
      { templateId: t.id },
      { workspaceId: channel.workspace_id, runAt: new Date(Date.now() + 5000) },
    );
  return repo.table('wa_templates').where({ id: t.id }).first();
}

/** Pull approval statuses from the provider. Returns the number of templates updated. */
export async function syncTemplates(channel) {
  const driver = await channelDriver(channel);
  const remote = driver.templateStatuses ? await driver.templateStatuses() : null;
  if (!remote) return 0;
  let n = 0;
  const STATUSES = ['pending', 'approved', 'rejected', 'paused', 'disabled'];
  for (const r of remote) {
    const status = STATUSES.includes(r.status)
      ? r.status
      : r.status === 'in_appeal'
        ? 'pending'
        : null;
    const local = await db('wa_templates')
      .where({ channel_id: channel.id, name: r.name, language: r.language })
      .first();
    if (local) {
      if (status && (local.status !== status || local.rejection_reason !== r.reason)) {
        await db('wa_templates')
          .where({ id: local.id })
          .update({
            status,
            rejection_reason: r.reason ?? null,
            external_id: r.externalId ?? local.external_id,
          });
        n++;
      }
    } else if (status) {
      // Created in the provider's console: import it read-only (body unknown → placeholder).
      await db('wa_templates').insert({
        public_id: newPublicId(),
        workspace_id: channel.workspace_id,
        channel_id: channel.id,
        name: r.name,
        language: r.language,
        category: ['MARKETING', 'UTILITY', 'AUTHENTICATION'].includes(r.category)
          ? r.category
          : 'UTILITY',
        status,
        components: JSON.stringify({
          body: r.body ?? '(Created outside this dashboard)',
          buttons: [],
        }),
        examples: JSON.stringify([]),
        external_id: r.externalId ?? null,
      });
      n++;
    }
  }
  if (n)
    emitToWorkspace(channel.workspace_id, 'templates.updated', { channelId: channel.public_id });
  return n;
}

/** Send an approved template into a conversation (works outside the 24-hour window). */
export async function sendTemplate(conv, t, variables, userId) {
  if (t.status !== 'approved')
    throw new AppError('TEMPLATE_NOT_APPROVED', 'Only approved templates can be sent.', 422);
  const c = json(t.components);
  const n = [...new Set([...c.body.matchAll(PLACEHOLDER)].map((m) => m[1]))].length;
  if (variables.length < n)
    throw new AppError('TEMPLATE_VARIABLES', `Fill in all ${n} variables.`, 422);
  await assertCanSend(conv, { template: true });
  const channel = await db('channels').where({ id: conv.channel_id }).first();
  const vars = variables.slice(0, n).map((v) => String(v));
  return addMessage(conv, {
    direction: 'out',
    sender: 'agent',
    senderUserId: userId,
    body: renderTemplate(c, vars),
    payload: {
      template: {
        name: t.name,
        language: t.language,
        components: n
          ? [{ type: 'body', parameters: vars.map((text) => ({ type: 'text', text })) }]
          : [],
        // Twilio sends WhatsApp templates by Content SID.
        // Gupshup sends templates by its own template id.
        ...(channel.provider === 'gupshup' ? { gupshupId: t.external_id } : {}),
        ...(channel.provider === 'twilio'
          ? {
              contentSid: t.external_id,
              variables: Object.fromEntries(vars.map((v, i) => [String(i + 1), v])),
            }
          : {}),
      },
      templateId: t.public_id,
    },
  });
}

// Demo review: approve, unless the copy is obviously promotional for a UTILITY template.
registerJob('messaging.template.review', async ({ templateId }) => {
  const t = await db('wa_templates').where({ id: templateId }).first();
  if (!t || t.status !== 'pending') return;
  const c = json(t.components);
  const promo = t.category === 'UTILITY' && /\b(sale|discount|% off|promo|offer)\b/i.test(c.body);
  await db('wa_templates')
    .where({ id: t.id })
    .update(
      promo
        ? {
            status: 'rejected',
            rejection_reason:
              'INCORRECT_CATEGORY: promotional content must use the Marketing category',
          }
        : { status: 'approved', rejection_reason: null },
    );
  const ch = await db('channels').where({ id: t.channel_id }).first('public_id');
  emitToWorkspace(t.workspace_id, 'templates.updated', { channelId: ch?.public_id });
});

// Recurring: pick up approvals for real channels with pending templates.
registerJob('messaging.template.sync', async () => {
  const rows = await db('wa_templates').where({ status: 'pending' }).distinct('channel_id');
  for (const { channel_id: id } of rows) {
    const ch = await db('channels').where({ id }).whereNot({ status: 'disconnected' }).first();
    if (!ch) continue;
    await syncTemplates(ch).catch((err) =>
      logger.warn({ err: err.message, channel: ch.public_id }, 'template sync failed'),
    );
  }
});
