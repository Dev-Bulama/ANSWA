/**
 * Platform (system) email: queue a templated email; the `mail.send` job renders
 * it with the current branding and sends through the configured EmailSender.
 */
import { db } from '../../db/knex.js';
import { enqueue } from '../../jobs/queue.js';
import { registerJob } from '../../jobs/registry.js';
import { resolveEmailSender } from '../../adapters/email/index.js';
import { getSetting } from '../platform/settings.service.js';
import { interpolate, layout, button, htmlToText } from './render.js';
import { DEFAULT_TEMPLATES } from './templates.js';
import { env } from '../../config/env.js';
import { PermanentJobError } from '../../jobs/queue.js';

/** Queue a templated email. */
export function sendTemplate(template, to, vars = {}, { workspaceId = null, delayMs = 0 } = {}) {
  return enqueue(
    'mail.send',
    { template, to, vars },
    { queue: 'email', workspaceId, delayMs, maxAttempts: 6 },
  );
}

/** Render a template (DB version, falling back to the built-in default). */
export async function renderTemplate(key, vars = {}) {
  const row =
    (await db('email_templates').where({ key }).first()) ??
    DEFAULT_TEMPLATES.find((t) => t.key === key);
  if (!row) throw new PermanentJobError(`Unknown email template ${key}`);
  const brand = await getSetting('branding');
  const brandLabel = brand.name || new URL(env.APP_URL).hostname;
  const all = { brand: brandLabel, ...vars };
  if (vars.buttonUrl) {
    all.button = button(vars.buttonUrl, vars.buttonLabel || 'Continue', brand.primaryColor);
  }
  const bodyHtml = interpolate(row.body_html, all);
  const subject = interpolate(row.subject, all, { html: false });
  const html = layout({ bodyHtml, brand: { ...brand, name: brandLabel }, preheader: subject });
  const text = row.body_text
    ? interpolate(row.body_text, all, { html: false })
    : htmlToText(bodyHtml);
  return { subject, html, text };
}

async function fromAddress() {
  const [cfg, brand] = await Promise.all([getSetting('email'), getSetting('branding')]);
  const name = cfg.fromName || brand.name || '';
  return {
    from: name ? `${name} <${cfg.fromEmail}>` : cfg.fromEmail,
    replyTo: cfg.replyTo || brand.supportEmail || undefined,
  };
}

/** Send immediately (used by the job and by "send test email"). */
export async function deliver({ template, to, vars, workspaceId = null, driverOverride }) {
  const { subject, html, text } = await renderTemplate(template, vars);
  const sender = await resolveEmailSender({ driver: driverOverride });
  const { from, replyTo } = await fromAddress();
  try {
    const { id } = await sender.send({ from, to, subject, html, text, replyTo });
    await db('email_logs').insert({
      workspace_id: workspaceId,
      template,
      to_email: String(to).slice(0, 191),
      subject: subject.slice(0, 255),
      driver: sender.name,
      status: 'sent',
      provider_id: id ?? null,
      preview_html: sender.isMock ? html : null,
    });
    return { id, driver: sender.name, isMock: sender.isMock };
  } catch (err) {
    await db('email_logs').insert({
      workspace_id: workspaceId,
      template,
      to_email: String(to).slice(0, 191),
      subject: subject.slice(0, 255),
      driver: sender.name,
      status: 'failed',
      error: String(err.message).slice(0, 2000),
    });
    throw err;
  }
}

registerJob('mail.send', async (payload, job) => {
  await deliver({ ...payload, workspaceId: job.workspace_id });
});
