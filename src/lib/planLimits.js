/** Plan-limit enforcement at the point of need (friendly 402 with an upgrade CTA). */
import { AppError } from './errors.js';
import { effectiveLimits, LIMIT_LABELS } from '../modules/billing/limits.js';

/** The workspace's limits: plan + recurring add-ons + this month's credits (D-072). */
export async function planLimits(workspace) {
  const { code, name, limits } = await effectiveLimits(workspace);
  return { code, name, limits };
}

export function limitError(name, key, max, current) {
  const [one, many] = LIMIT_LABELS[key] ?? [key, key];
  return new AppError(
    'PLAN_LIMIT',
    `Your ${name} plan includes ${Number(max).toLocaleString('en')} ${max === 1 ? one : many}. Upgrade or add more to keep going.`,
    402,
    { cta: ['upgrade'], details: { limit: key, max, current } },
  );
}

/** Throw PLAN_LIMIT if adding `adding` more would exceed the workspace's `key` limit. */
export async function assertWithinLimit(workspace, key, current, adding = 1) {
  const { name, limits } = await planLimits(workspace);
  const max = limits[key];
  if (max == null) return;
  if (current + adding > max) throw limitError(name, key, max, current);
}
