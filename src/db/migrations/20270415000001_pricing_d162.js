/**
 * D-162: prices and allowances that leave a healthy margin at full use. Only values still equal to the
 * old defaults change, so anything the admin edited in Admin → Plans stays as it is. New keys
 * (`sms_messages`) are added where missing.
 */
const json = (v) => (typeof v === 'string' ? JSON.parse(v) : (v ?? {}));

// [old, new] per plan: NGN monthly/yearly prices (kobo) and limits.
const CHANGES = {
  free: { limits: { sms_messages: [undefined, 0] } },
  starter: {
    limits: {
      ai_messages: [2000, 1500],
      image_credits: [50, 40],
      sms_messages: [undefined, 50],
    },
  },
  growth: {
    NGN: { monthly: [3500000, 3900000], yearly: [35000000, 39000000] },
    limits: {
      ai_messages: [10000, 5000],
      image_credits: [200, 150],
      sms_messages: [undefined, 200],
    },
  },
  pro: {
    NGN: { monthly: [7500000, 8500000], yearly: [75000000, 85000000] },
    limits: { image_credits: [1000, 400], sms_messages: [undefined, 500] },
  },
  agency: {
    NGN: { monthly: [15000000, 16500000], yearly: [150000000, 165000000] },
    limits: {
      voice_minutes_ng: [1000, 800],
      image_credits: [3000, 1200],
      sms_messages: [undefined, 1500],
    },
  },
};

export async function up(knex) {
  const plans = await knex('plans').whereIn('code', Object.keys(CHANGES));
  for (const p of plans) {
    const c = CHANGES[p.code];
    const prices = json(p.prices);
    const limits = json(p.limits);
    let changed = false;
    for (const [interval, [from, to]] of Object.entries(c.NGN ?? {})) {
      if (prices.NGN && Number(prices.NGN[interval]) === from) {
        prices.NGN[interval] = to;
        changed = true;
      }
    }
    for (const [key, [from, to]] of Object.entries(c.limits ?? {})) {
      const now = limits[key];
      if (from === undefined ? now === undefined : Number(now) === from) {
        limits[key] = to;
        changed = true;
      }
    }
    if (changed)
      await knex('plans')
        .where({ id: p.id })
        .update({ prices: JSON.stringify(prices), limits: JSON.stringify(limits) });
  }
}

export async function down() {
  // Prices are admin data from here on: nothing to undo.
}
