/** Money helpers: amounts are integer minor units + ISO currency (ARCHITECTURE §3). */
const LOCALE = {
  NGN: 'en-NG',
  USD: 'en-US',
  GHS: 'en-GH',
  KES: 'en-KE',
  ZAR: 'en-ZA',
  GBP: 'en-GB',
  EUR: 'en-IE',
};

export function formatMoney(minor, currency = 'NGN') {
  const n = Number(minor ?? 0) / 100;
  try {
    return new Intl.NumberFormat(LOCALE[currency] ?? 'en', {
      style: 'currency',
      currency,
      minimumFractionDigits: n % 1 === 0 ? 0 : 2,
      maximumFractionDigits: 2,
    }).format(n);
  } catch {
    return `${currency} ${n.toFixed(2)}`;
  }
}

/** Parse "₦2,500", "2500.50", "$19.99" → minor units (null when it isn't a number). */
export function parseMoney(v) {
  if (v == null || v === '') return null;
  if (typeof v === 'number') return Math.round(v * 100);
  if (!/\d/.test(String(v))) return null;
  const s = String(v)
    .replace(/[^\d.,-]/g, '')
    .replace(/,(?=\d{3}(\D|$))/g, '')
    .replace(',', '.');
  const n = Number(s);
  return Number.isFinite(n) ? Math.round(n * 100) : null;
}
