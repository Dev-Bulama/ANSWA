/**
 * Phone numbers → E.164 for de-duplication. Handles the formats our customers
 * type: "+234 803 555 0100", "0803 555 0100" (NG local), "(214) 555-0190" (US).
 */
const DIAL = {
  NG: '234',
  US: '1',
  GH: '233',
  KE: '254',
  ZA: '27',
  GB: '44',
  CA: '1',
  AU: '61',
  NZ: '64',
  IE: '353',
};

/** @returns {string|null} E.164 (e.g. +2348035550100) or null if it doesn't look like a phone number. */
export function normalizePhone(raw, country = 'NG') {
  if (raw == null) return null;
  const s = String(raw).trim();
  if (!s) return null;
  const plus = s.startsWith('+') || s.startsWith('00');
  let digits = s.replace(/\D/g, '');
  if (s.startsWith('00')) digits = digits.slice(2);
  if (!plus) {
    const cc = DIAL[country] ?? '';
    if (cc === '1' && digits.length === 10) digits = `1${digits}`;
    else if (cc === '1' && digits.length === 11 && digits.startsWith('1')) {
      /* already has the country code */
    } else if (digits.startsWith('0') && cc) digits = cc + digits.slice(1);
    else if (cc && !digits.startsWith(cc)) digits = cc + digits;
  }
  if (digits.length < 8 || digits.length > 15) return null;
  return `+${digits}`;
}
