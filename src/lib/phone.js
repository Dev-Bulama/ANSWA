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
  IN: '91',
  PK: '92',
  BD: '880',
  PH: '63',
  SG: '65',
  MY: '60',
  ID: '62',
  AE: '971',
  SA: '966',
  QA: '974',
  EG: '20',
  MA: '212',
  UG: '256',
  TZ: '255',
  RW: '250',
  ET: '251',
  ZM: '260',
  ZW: '263',
  BW: '267',
  MW: '265',
  CM: '237',
  SN: '221',
  CI: '225',
  BJ: '229',
  TG: '228',
  SL: '232',
  LR: '231',
  GM: '220',
  DE: '49',
  FR: '33',
  NL: '31',
  ES: '34',
  IT: '39',
  PT: '351',
  BE: '32',
  SE: '46',
  NO: '47',
  DK: '45',
  CH: '41',
  PL: '48',
  TR: '90',
  BR: '55',
  MX: '52',
  CO: '57',
  AR: '54',
  CL: '56',
  PE: '51',
  JM: '1',
  TT: '1',
  BB: '1',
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
