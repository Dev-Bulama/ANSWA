/**
 * D-130: Nigerian lines get their own monthly minute allowance (they cost ~₦50/min on Voicebip).
 * Plans with phone lines and no value yet get a sensible default; the admin can change or clear it
 * (empty = Nigerian lines share the plan's voice minutes) in Admin → Plans.
 */
const DEFAULTS = { growth: 150, pro: 400, agency: 1000 };
const json = (v) => (typeof v === 'string' ? JSON.parse(v) : (v ?? {}));

export async function up(knex) {
  const plans = await knex('plans').select('id', 'code', 'limits');
  for (const p of plans) {
    const limits = json(p.limits);
    if (limits.voice_minutes_ng !== undefined || !Number(limits.phone_numbers)) continue;
    const minutes = Number(limits.voice_minutes) || 0;
    const ng = DEFAULTS[p.code] ?? Math.round(minutes * 0.4);
    await knex('plans')
      .where({ id: p.id })
      .update({
        limits: JSON.stringify({ ...limits, voice_minutes_ng: Math.min(ng, minutes || ng) }),
      });
  }
}

export async function down() {
  // Limits are admin data from here on: nothing to undo.
}
