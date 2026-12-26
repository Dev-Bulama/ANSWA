/**
 * The business's own Growth Agent emails (D-206, Pro plan and up): a template per step, used as written
 * ("template") or as the AI's guide ("guide"). The agent only uses a template after someone previewed it on
 * real prospects and approved it; any edit needs a new review, and until then no first emails go out.
 */
import crypto from 'node:crypto';
import { z } from 'zod';
import { db } from '../../db/knex.js';
import { AppError } from '../../lib/errors.js';
import { effectiveLimits } from '../billing/limits.js';
import { TEMPLATE_VARS, writeEmail } from './compose.js';

export const MODES = ['ai', 'template', 'guide'];
const MAX_STEPS = 4;

const stepSchema = z.object({
  subject: z.string().trim().max(200).default(''),
  body: z.string().trim().max(5000).default(''),
});
export const templatesSchema = z.object({
  mode: z.enum(MODES),
  steps: z.partialRecord(z.enum(['1', '2', '3', '4']), stepSchema).default({}),
});
export const previewSchema = z.object({
  mode: z.enum(MODES).optional(),
  steps: z.partialRecord(z.enum(['1', '2', '3', '4']), stepSchema).optional(),
  prospectId: z.string().max(26).optional(),
});

const json = (v) => (typeof v === 'string' ? JSON.parse(v) : (v ?? {}));
const EMPTY = { mode: 'ai', steps: {}, reviewedSig: null, reviewedAt: null, reviewedBy: null };

const clean = (steps = {}) =>
  Object.fromEntries(
    Object.entries(steps)
      .filter(([k, v]) => Number(k) >= 1 && Number(k) <= MAX_STEPS && v?.body?.trim())
      .map(([k, v]) => [k, { subject: v.subject?.trim() ?? '', body: v.body.trim() }]),
  );
export const signature = (t) =>
  crypto
    .createHash('sha256')
    .update(JSON.stringify({ mode: t.mode, steps: clean(t.steps) }))
    .digest('hex');

/** Is the feature in this workspace's plan? Limit `email_templates`: 0/missing = no, >0 or empty = yes. */
export async function templatesAllowed(ws) {
  const { name, limits } = await effectiveLimits(ws);
  const v = limits.email_templates;
  return { allowed: v === null || Number(v) > 0, plan: name };
}

export function featureError(plan) {
  return new AppError(
    'PLAN_FEATURE',
    `Your own email templates are part of the Pro plan and up${plan ? ` (you're on ${plan})` : ''}. Upgrade to write and review the emails the agent sends.`,
    402,
    { cta: ['upgrade'], details: { limit: 'email_templates' } },
  );
}

/**
 * What the agent should do with the templates in these settings.
 * `use` is set only when allowed, switched on and approved as they are now.
 */
export function stateOf(settings, allowed) {
  const t = { ...EMPTY, ...(settings.templates ?? {}) };
  const steps = clean(t.steps);
  const on = allowed && t.mode !== 'ai' && Object.keys(steps).length > 0;
  const reviewed = Boolean(t.reviewedSig) && t.reviewedSig === signature(t);
  return {
    mode: t.mode,
    steps,
    on,
    reviewed,
    needsReview: on && !reviewed,
    reviewedAt: t.reviewedAt,
    use: on && reviewed ? { mode: t.mode, steps } : null,
  };
}

/** For the agent: the approved templates to write with (or null), and whether outreach must wait. */
export async function agentTemplates(ws, settings) {
  if (!settings.templates || settings.templates.mode === 'ai') return { use: null, hold: false };
  const { allowed } = await templatesAllowed(ws);
  const st = stateOf(settings, allowed);
  return { use: st.use, hold: st.needsReview };
}

async function agentOf(ws) {
  const { getAgent } = await import('./service.js');
  return getAgent(ws);
}

async function writeSettings(agent, templates) {
  const s = json(agent.settings);
  await db('growth_agents')
    .where({ id: agent.id })
    .update({ settings: JSON.stringify({ ...s, templates }) });
}

export async function getTemplates(ws) {
  const agent = await agentOf(ws);
  const { allowed, plan } = await templatesAllowed(ws);
  const st = stateOf(json(agent.settings), allowed);
  return {
    allowed,
    plan,
    mode: st.mode,
    steps: st.steps,
    reviewed: st.reviewed,
    needsReview: st.needsReview,
    reviewedAt: st.reviewedAt,
    variables: TEMPLATE_VARS,
  };
}

/** Save templates; any change needs a new review before the agent uses them. */
export async function saveTemplates(ws, input) {
  const { allowed, plan } = await templatesAllowed(ws);
  if (!allowed && input.mode !== 'ai') throw featureError(plan);
  const agent = await agentOf(ws);
  const before = { ...EMPTY, ...(json(agent.settings).templates ?? {}) };
  const next = { ...before, mode: input.mode, steps: clean(input.steps) };
  if (next.mode !== 'ai' && !Object.keys(next.steps).length)
    throw new AppError('VALIDATION_FAILED', 'Write at least the first email', 422, {
      details: { fields: { 'steps.1.body': 'Write the first email' } },
    });
  if (signature(next) !== before.reviewedSig)
    Object.assign(next, { reviewedSig: null, reviewedAt: null, reviewedBy: null });
  await writeSettings(agent, next);
  return getTemplates(ws);
}

const SAMPLE = {
  id: 0,
  name: 'Bright Dental Clinic',
  category: 'dentist',
  city: 'Lagos',
  contact_name: 'Ada Okafor',
  source: 'discovery',
  signals: '{}',
  evidence: '[]',
};

/** The emails exactly as the agent would write them for one prospect (a real one when there is one). */
export async function previewTemplates(ws, input = {}) {
  const { allowed, plan } = await templatesAllowed(ws);
  if (!allowed) throw featureError(plan);
  const { settingsOf } = await import('./service.js');
  const agent = await agentOf(ws);
  const s = settingsOf(agent);
  const saved = stateOf(s, true);
  const mode = input.mode ?? saved.mode;
  const steps = input.steps ? clean(input.steps) : saved.steps;
  const q = db('growth_prospects').where({ agent_id: agent.id });
  const prospect = input.prospectId
    ? await q.clone().where({ public_id: input.prospectId }).first()
    : await q
        .clone()
        .whereIn('status', ['qualified', 'contacting'])
        .orderByRaw('contact_name is null')
        .orderBy('fit_score', 'desc')
        .first();
  const p = prospect ?? SAMPLE;
  const settings = { ...s, ownTemplates: mode === 'ai' ? null : { mode, steps } };
  const link = s.link || 'https://example.com';
  const emails = [];
  let previous = null;
  const total = Math.min(s.steps, MAX_STEPS);
  for (let step = 1; step <= total; step += 1) {
    const mail = await writeEmail(ws, p, settings, step, previous);
    const subject =
      step > 1 && previous ? `Re: ${previous.subject.replace(/^re:\s*/i, '')}` : mail.subject;
    emails.push({
      step,
      subject,
      body: mail.body.replaceAll('{{link}}', link),
      fromTemplate: Boolean(mail.fromTemplate),
      aiWritten: Boolean(mail.aiWritten),
    });
    previous = { subject };
  }
  return {
    prospect: { id: prospect?.public_id ?? null, name: p.name, city: p.city, sample: !prospect },
    emails,
  };
}

/** "Looks good": the agent may now use the saved templates exactly as they are. */
export async function approveTemplates(ws, userId) {
  const { allowed, plan } = await templatesAllowed(ws);
  if (!allowed) throw featureError(plan);
  const agent = await agentOf(ws);
  const t = { ...EMPTY, ...(json(agent.settings).templates ?? {}) };
  if (t.mode === 'ai' || !Object.keys(clean(t.steps)).length)
    throw new AppError('VALIDATION_FAILED', 'Save a template first', 422);
  await writeSettings(agent, {
    ...t,
    reviewedSig: signature(t),
    reviewedAt: new Date().toISOString(),
    reviewedBy: userId ?? null,
  });
  return getTemplates(ws);
}
