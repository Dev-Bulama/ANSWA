/** Plan-limit enforcement at the point of need (friendly 402 with an upgrade CTA). */
import { db } from '../db/knex.js';
import { AppError } from './errors.js';

const LABELS = {
  bots: 'AI assistants',
  kb_pages: 'knowledge pages',
  kb_files: 'uploaded files',
  seats: 'team seats',
};

export async function planLimits(workspace) {
  const plan = await db('plans').where({ id: workspace.plan_id }).first('code', 'name', 'limits');
  const limits = typeof plan?.limits === 'string' ? JSON.parse(plan.limits) : (plan?.limits ?? {});
  return { code: plan?.code, name: plan?.name, limits };
}

/** Throw PLAN_LIMIT if adding `adding` more would exceed the plan's `key` limit. */
export async function assertWithinLimit(workspace, key, current, adding = 1) {
  const { name, limits } = await planLimits(workspace);
  const max = limits[key];
  if (max == null) return;
  if (current + adding > max) {
    throw new AppError(
      'PLAN_LIMIT',
      `Your ${name} plan includes ${Number(max).toLocaleString('en')} ${LABELS[key] ?? key}. Upgrade to add more.`,
      402,
      {
        cta: ['upgrade'],
        details: { limit: key, max, current },
      },
    );
  }
}
