/**
 * Decision-makers a business publishes about itself (D-165): names and job titles on its own home,
 * about, team or contact pages, and schema.org Person data. Only what the business published:
 * - an email is linked to a person only when the site shows it (in their Person data, or an address on
 *   the site whose name part matches theirs); we never guess "firstname@company" patterns;
 * - no private pages, logins or social networks are read (LinkedIn's terms forbid scraping; the company
 *   page link the site shows is kept as a reference).
 */

const ROLE_RE =
  /\b(chief executive officer|ceo|managing director|\bmd\b|co-?founder|founder|owner|proprietor|proprietress|principal|vice principal|head ?teacher|head(master|mistress)|school administrator|administrator|registrar|bursar|director of [a-z]+|director|general manager|operations manager|practice manager|front desk manager|customer service manager|it manager|ict manager|head of ict|it director|cto|chief technology officer|chief operating officer|coo|marketing manager|head of marketing|brand manager|procurement (officer|manager)|purchasing manager|hr manager|human resources manager|head of [a-z]+|finance manager|chairman|chairperson|president|partner)\b/i;
const HONORIFIC = /^(mr|mrs|ms|miss|dr|engr|prof|chief|alhaji|alhaja|pastor|barr|sir|hon)\.?\s+/i;
const NOT_NAME = new Set(
  'our the contact about team home services service read more meet us we you your company limited ltd plc school hotel clinic group nigeria lagos abuja ghana kenya welcome management board staff leadership executive office head director manager mission vision values privacy policy terms click call email phone address location monday friday saturday sunday'.split(
    ' ',
  ),
);
const NAME_RE = /^((?:[A-Z][a-zA-Z'’-]{1,20})(?:\s+[A-Z]\.)?(?:\s+[A-Z][a-zA-Z'’-]{1,20}){1,2})$/;

function cleanName(raw) {
  const n = String(raw ?? '')
    .replace(HONORIFIC, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!NAME_RE.test(n)) return null;
  if (n.split(' ').some((w) => NOT_NAME.has(w.toLowerCase().replace(/[.'’]/g, '')))) return null;
  return n;
}

const cleanRole = (r) =>
  String(r ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);

/** Lines of visible text (block tags become line breaks). */
export function visibleLines(html) {
  return String(html ?? '')
    .replace(/<(script|style|noscript|svg)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(
      /<(br|\/p|\/div|\/li|\/h[1-6]|\/td|\/tr|\/section|\/article|\/span|\/a|\/strong|\/b)\b[^>]*>/gi,
      '\n',
    )
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&#39;|&rsquo;/g, '’')
    .split(/\n+/)
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
}

function jsonLdPeople(html) {
  const out = [];
  for (const m of String(html).matchAll(
    /<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi,
  )) {
    let data;
    try {
      data = JSON.parse(m[1]);
    } catch {
      continue;
    }
    const walk = (x) => {
      if (!x || typeof x !== 'object') return;
      if (Array.isArray(x)) return x.forEach(walk);
      const type = [].concat(x['@type'] ?? []);
      if (type.includes('Person') && x.name)
        out.push({
          name: cleanName(x.name),
          title: cleanRole(x.jobTitle),
          email: x.email
            ? String(x.email)
                .replace(/^mailto:/i, '')
                .toLowerCase()
            : null,
          how: 'schema',
        });
      for (const k of ['@graph', 'founder', 'employee', 'member', 'author', 'contactPoint'])
        walk(x[k]);
    };
    walk(data);
  }
  return out.filter((p) => p.name);
}

/** People on one page: [{ name, title, email?, how }]. */
export function peopleOnPage(html) {
  const found = jsonLdPeople(html);
  const lines = visibleLines(html);
  const seen = new Set(found.map((p) => p.name));
  const add = (name, title, how) => {
    const n = cleanName(name);
    const t = cleanRole(title);
    if (!n || !t || !ROLE_RE.test(t) || seen.has(n)) return;
    seen.add(n);
    found.push({ name: n, title: t, email: null, how });
  };
  for (let i = 0; i < lines.length && found.length < 12; i++) {
    const line = lines[i];
    if (line.length > 120) continue;
    // "Ada Obi, Managing Director" / "Ada Obi - Principal" / "Ada Obi | CEO"
    let m = /^(.{3,50}?)\s*[,–—|-]\s*(.{2,70})$/.exec(line);
    if (m && ROLE_RE.test(m[2])) {
      add(m[1], m[2], 'text');
      continue;
    }
    // "Principal: Mrs Ada Obi"
    m = /^(.{2,60}?)\s*:\s*(.{3,50})$/.exec(line);
    if (m && ROLE_RE.test(m[1])) {
      add(m[2], m[1], 'text');
      continue;
    }
    // Team cards: a name line followed by a title line.
    const next = lines[i + 1];
    if (next && next.length <= 70 && ROLE_RE.test(next) && cleanName(line)) add(line, next, 'text');
  }
  return found;
}

/** Link a published email to a person whose name it contains (e.g. "ada.obi@", "aobi@"). */
export function emailFor(person, emails = []) {
  if (person.email) return person.email;
  const parts = person.name
    .toLowerCase()
    .split(/\s+/)
    .filter((x) => x.length >= 3);
  if (!parts.length) return null;
  const [first, last] = [parts[0], parts.at(-1)];
  return (
    emails.find((e) => {
      const local = e.split('@')[0].replace(/[^a-z]/g, '');
      return (
        local.includes(first) || (last && local.includes(last)) || local === `${first[0]}${last}`
      );
    }) ?? null
  );
}

/** How well a title matches the roles the ICP says decide (higher is better, 0 = not a buyer). */
export function roleRank(title, roles = []) {
  const t = String(title ?? '').toLowerCase();
  for (const [i, r] of roles.entries()) if (t.includes(String(r).toLowerCase())) return 100 - i;
  if (/ceo|chief executive|managing director|founder|owner|proprietor|principal/.test(t)) return 50;
  return ROLE_RE.test(t) ? 10 : 0;
}

/** The best person to write to, with their published email when there is one; null when nobody fits. */
export function bestContact(people, { roles = [], emails = [] } = {}) {
  const ranked = (people ?? [])
    .map((p) => ({ ...p, email: emailFor(p, emails), rank: roleRank(p.title, roles) }))
    .filter((p) => p.rank > 0)
    .sort((a, b) => b.rank - a.rank || Number(Boolean(b.email)) - Number(Boolean(a.email)));
  return ranked[0] ?? null;
}
