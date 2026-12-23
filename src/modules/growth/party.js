/**
 * Individuals and businesses (D-176). Every prospect is one or the other: a person who asked for what
 * we sell in a public post, a freelancer/sole trader known by their own name, or someone the owner
 * added by name is an individual; listings with a trading name are businesses.
 */
export const PARTIES = ['business', 'individual'];
export const AUDIENCES = ['both', 'individuals', 'businesses'];

// Categories where many listings are one person working under their own name.
export const SOLO_CATEGORIES = new Set(['health_pro', 'creative', 'tutor', 'trades', 'tailor']);

const ORG =
  /\b(ltd|limited|plc|inc|llc|llp|company|co\b|corp|enterprises?|ventures|global|group|holdings|services|solutions|consult(ing|ants)?|church|chapel|ministr(y|ies)|mosque|parish|school|academy|college|university|institute|hospital|clinic|pharmacy|hotel|suites|lodge|restaurant|kitchen|eatery|lounge|bar|cafe|store|stores|shop|mart|supermarket|boutique|salon|spa|foundation|association|society|agency|studios?|international|industries|logistics|motors|autos?|properties|realty|homes|estates?|travels?|tours|events|media|tech|technologies|systems|network|hub|centre|center|nigeria|nig)\b/i;
const TITLE =
  /^(mr|mrs|ms|miss|dr|pastor|rev|reverend|barr|barrister|engr|prof|chief|alhaji|alhaja|mallam|hon|sir|madam|aunty|uncle)\.?\s+/i;

/** "Ngozi Okafor", "Dr. Tunde Bakare", "Pastor Daniel Ade": a person's name, not a trading name. */
export function looksLikePerson(name) {
  const raw = String(name ?? '').trim();
  if (!raw || raw.length > 60 || ORG.test(raw) || /[\d@&/|]/.test(raw)) return false;
  const words = raw.replace(TITLE, '').split(/\s+/).filter(Boolean);
  if (words.length < 2 || words.length > 4) return false;
  return words.every((w) => /^[A-Z][a-zA-Z'’.-]{1,}$/.test(w));
}

/** A short trading name with no organisation word in it: how one person names their own trade. */
export function soloName(name) {
  const raw = String(name ?? '').trim();
  if (!raw || raw.length > 60 || ORG.test(raw) || /[@&/|]/.test(raw)) return false;
  const words = raw.replace(TITLE, '').split(/\s+/).filter(Boolean);
  return words.length >= 1 && words.length <= 4;
}

/**
 * Which one a new prospect is. Public posts are people unless they name an organisation; added or
 * imported names that read as a person are people; listings are people only in solo trades under a
 * personal name.
 */
export function partyOf({ source, category, name, party } = {}) {
  if (PARTIES.includes(party)) return party;
  const n = String(name ?? '');
  if (source === 'social') return ORG.test(n) ? 'business' : 'individual';
  if (source === 'manual' || source === 'import')
    return looksLikePerson(n) ? 'individual' : 'business';
  // Solo trades (D-191): a tutor, photographer or tailor trading as "Kemi Bakes" or "Tolu Makeovers" is one
  // person too; only a name that reads as an organisation ("… Ltd", "… Studios", "… Academy") is a business.
  if (SOLO_CATEGORIES.has(category) && soloName(n)) return 'individual';
  return 'business';
}

/** Does this prospect fit who the owner wants to reach? */
export function wanted(audience, party) {
  if (audience === 'individuals') return party === 'individual';
  if (audience === 'businesses') return party !== 'individual';
  return true;
}
