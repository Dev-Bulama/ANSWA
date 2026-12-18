/**
 * Lead score and temperature (D-165). Six factors, each 0–1, weighted (admin setting
 * `growth.scoreWeights`, default below, normalised to 100):
 *
 *   relevance 25  the kind of business buys what we sell (ICP industries, agent categories)
 *   need      25  gaps we saw that the service fixes (signals.js `need`)
 *   intent    20  they're acting on it: tender/request (1), hiring or expanding (0.7)
 *   access    15  can we reach a decision-maker: named buyer with published email (1), named buyer (0.6),
 *                 the business's own address (0.4), phone only (0.2)
 *   fit       10  real, reachable business in the places we target
 *   contact    5  email checked: verified (1), unverified (0.6), invalid (0)
 *
 * Temperature never comes from a good contact record alone: `hot` needs confirmed demand or an intent
 * signal and a high score; `warm` needs some evidence of need; a relevant business with no signal is
 * `cold`; below the minimum it's `unqualified`.
 */
export const DEFAULT_WEIGHTS = {
  relevance: 25,
  need: 25,
  intent: 20,
  access: 15,
  fit: 10,
  contact: 5,
};
export const FACTORS = Object.keys(DEFAULT_WEIGHTS);

const clamp = (n) => Math.max(0, Math.min(1, n));

/** Weights from settings: unknown keys dropped, negatives zeroed, total scaled to 100. */
export function weightsOf(custom) {
  const w = { ...DEFAULT_WEIGHTS };
  for (const k of FACTORS)
    if (Number.isFinite(Number(custom?.[k]))) w[k] = Math.max(0, Number(custom[k]));
  const total = FACTORS.reduce((t, k) => t + w[k], 0) || 1;
  return Object.fromEntries(FACTORS.map((k) => [k, (w[k] * 100) / total]));
}

/**
 * @param {object} a
 * @param {object} a.prospect   growth_prospects row (category, website, email, phone)
 * @param {object} a.icp        from icp.js
 * @param {string[]} a.categories the agent's chosen categories
 * @param {{list: object[], level: string}} a.evidence from detectSignals
 * @param {object|null} a.contact bestContact() result
 * @param {string|null} a.emailStatus verified | unverified | invalid
 * @param {boolean} a.reachable
 */
export function leadScore({
  prospect,
  icp,
  categories = [],
  evidence,
  contact,
  emailStatus,
  reachable,
  weights,
  minScore = 40,
  manual = false,
}) {
  const w = weightsOf(weights);
  const list = evidence?.list ?? [];
  const needs = list.filter((s) => s.kind === 'need').length;
  const f = {
    relevance: categories.includes(prospect.category)
      ? 1
      : (icp?.industries ?? []).includes(prospect.category)
        ? 0.8
        : manual
          ? 0.8
          : 0.3,
    need: clamp(needs === 0 ? (evidence?.level === 'confirmed' ? 1 : 0) : 0.45 + 0.2 * needs),
    intent: list.some((s) => s.key === 'tender' || s.key === 'request')
      ? 1
      : list.some((s) => s.kind === 'intent')
        ? 0.7
        : 0,
    access: contact?.email ? 1 : contact ? 0.6 : prospect.email ? 0.4 : prospect.phone ? 0.2 : 0,
    fit: (prospect.website ? (reachable === false ? 0.5 : 1) : 0.6) * (manual ? 1 : 1),
    contact: emailStatus === 'verified' ? 1 : emailStatus === 'unverified' ? 0.6 : 0,
  };
  const breakdown = Object.fromEntries(FACTORS.map((k) => [k, Math.round(f[k] * w[k])]));
  const score = Math.min(
    100,
    FACTORS.reduce((t, k) => t + breakdown[k], 0),
  );
  const level = evidence?.level ?? 'none';
  let temperature;
  if (score < minScore) temperature = 'unqualified';
  else if (score >= 70 && (level === 'confirmed' || f.intent >= 0.7)) temperature = 'hot';
  else if (score >= 55 && (level === 'strong' || level === 'confirmed' || needs >= 1))
    temperature = 'warm';
  else temperature = 'cold';
  return { score, temperature, breakdown, factors: f, level };
}

/** One line for the list ("No online booking; Hiring a receptionist"). */
export function reasonOf(evidence, icp, prospect) {
  const list = evidence?.list ?? [];
  if (list.length)
    return list
      .slice(0, 3)
      .map((s) => s.label)
      .join('; ');
  if ((icp?.industries ?? []).includes(prospect.category))
    return 'The kind of business that buys what you sell (no buying signal seen yet)';
  return 'Matches your ideal customer (no buying signal seen yet)';
}

/** "may need a portal for parents and students" etc.: the identified need, never stated as fact. */
export function needOf(evidence, icp) {
  const top = icp?.problems?.[0];
  if (!evidence?.list?.length) return top ? `Possible need: ${top}` : null;
  const lead = evidence.list[0];
  return `${evidence.level === 'confirmed' ? 'Asked for' : 'Likely need'}: ${top ?? lead.label.toLowerCase()} (${lead.label.toLowerCase()})`.slice(
    0,
    300,
  );
}
