/**
 * Why a prospect might need what the subscriber sells (D-165), from what their own public pages show.
 *
 * Two kinds of signal:
 * - `need`: a gap we can see (no online booking, an outdated site, no student portal…);
 * - `intent`: they are acting on it (a tender or request for proposals, a job post for the role the
 *   service replaces or supports, a new branch).
 *
 * The evidence level is never stronger than what was seen:
 * - `confirmed`: they publicly asked for this kind of service (tender, RFP, "looking for a …");
 * - `strong`: an intent signal, or several relevant gaps;
 * - `potential`: one gap, or only the right kind of business.
 * Signals only count when the subscriber's ICP says they matter for what it sells.
 */

export const SIGNALS = {
  // ---- needs (what's missing)
  no_website: {
    kind: 'need',
    label: 'No working website',
    say: 'I couldn’t find a working website for you',
  },
  outdated_site: {
    kind: 'need',
    label: 'Website looks outdated',
    say: 'your website still shows © {year}',
  },
  no_https: {
    kind: 'need',
    label: 'Website not secure (no HTTPS)',
    say: 'your website doesn’t load securely (no padlock)',
  },
  not_mobile: {
    kind: 'need',
    label: 'Website not built for phones',
    say: 'your website isn’t set up for phone screens',
  },
  no_contact_form: {
    kind: 'need',
    label: 'No enquiry form on the website',
    say: 'there’s no enquiry form on your website',
  },
  site_coming_soon: {
    kind: 'need',
    label: 'Website says “coming soon”',
    say: 'your website still says it’s coming soon',
  },
  no_portal: {
    kind: 'need',
    label: 'No student or parent portal',
    say: 'I couldn’t see a student or parent portal on your website',
  },
  no_online_admission: {
    kind: 'need',
    label: 'No online admission',
    say: 'admission doesn’t seem to be available online yet',
  },
  no_app: {
    kind: 'need',
    label: 'No mobile app',
    say: 'I couldn’t find an app for your customers',
  },
  no_chat: {
    kind: 'need',
    label: 'No live chat or WhatsApp button',
    say: 'there’s no quick way to chat with you from your website',
  },
  no_whatsapp: {
    kind: 'need',
    label: 'No WhatsApp contact on the website',
    say: 'there’s no WhatsApp button on your website',
  },
  no_booking: {
    kind: 'need',
    label: 'No online booking',
    say: 'customers can’t book online on your website yet',
  },
  weak_social: {
    kind: 'need',
    label: 'No social media profiles linked',
    say: 'your website doesn’t link to any social media pages',
  },
  no_description: {
    kind: 'need',
    label: 'Website missing search description',
    say: 'your website has no description for Google to show',
  },
  // ---- intent (what they're doing about it)
  tender: {
    kind: 'intent',
    label: 'Published a tender or request for proposals',
    say: 'you published a request for {topic}',
  },
  request: {
    kind: 'intent',
    label: 'Publicly asked for this service',
    say: 'you’re looking for {topic}',
  },
  hiring: { kind: 'intent', label: 'Hiring for a related role', say: 'you’re hiring for {topic}' },
  hiring_support: {
    kind: 'intent',
    label: 'Hiring customer service or front desk staff',
    say: 'you’re hiring {topic}',
  },
  hiring_marketing: {
    kind: 'intent',
    label: 'Hiring marketing or social media staff',
    say: 'you’re hiring {topic}',
  },
  hiring_finance: {
    kind: 'intent',
    label: 'Hiring accounting staff',
    say: 'you’re hiring {topic}',
  },
  expansion: { kind: 'intent', label: 'Expanding (new branch or opening)', say: 'you’re {topic}' },
};

const BOOKABLE = [
  'clinic',
  'salon',
  'hotel',
  'gym',
  'health_pro',
  'restaurant',
  'auto',
  'professional',
];
const TENDER_RE =
  /\b(invitation (for|to) (tender|bid)|request for (proposals?|quotations?|bids?)|\brfp\b|\brfq\b|expression of interest|call for (proposals|bids)|tender (notice|for)|procurement notice)\b/i;
const REQUEST_RE =
  /\b(we are|we're|currently)\s+(looking|searching|seeking)\s+for\s+(an?\s+)?([a-z ,/&-]{4,60})/i;
const HIRING_RE =
  /\b(we(?:'re| are) hiring|vacanc(y|ies)|job (opening|opportunit)|now recruiting|join our team|careers?\b.{0,40}\bopen|position[s]? available|apply now)\b/i;
const EXPANSION_RE =
  /\b(new branch|now open(ed)?|opening soon|grand opening|we(?:'re| are) expanding|second (branch|location)|newly opened|coming soon to)\b/i;
const COMING_SOON_RE =
  /\b(coming soon|under construction|site is being (updated|built)|launching soon)\b/i;
const PORTAL_RE =
  /\b(portal|student login|parent login|staff login|result checker|check result|e-?learning|\blms\b|moodle|google classroom)\b/i;
const ADMISSION_RE =
  /\b(apply online|online (admission|application|registration)|admission portal|enrol(l)? online)\b/i;
const APP_RE = /play\.google\.com\/store\/apps|apps\.apple\.com\//i;
const ROLE_WORDS = {
  hiring_support:
    /\b(receptionist|front ?desk|customer (service|care|support)|call cent(er|re)|telesales)\b/i,
  hiring_marketing:
    /\b(social media|digital marketing|marketing (officer|executive|manager)|content creator|brand manager)\b/i,
  hiring_finance: /\b(accountant|bookkeeper|accounts? officer|payroll|auditor)\b/i,
};

const clip = (s, n = 160) =>
  String(s ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, n);
/** The sentence around a match, for evidence. */
function around(text, re) {
  const m = re.exec(text);
  if (!m) return null;
  const start = Math.max(0, text.lastIndexOf('.', m.index) + 1, m.index - 120);
  return clip(text.slice(start, m.index + m[0].length + 100));
}

const keywordRe = (icp) => {
  const words = [...(icp.keywords ?? []), ...(icp.services ?? [])]
    .map((w) => String(w).toLowerCase().trim())
    .filter((w) => w.length >= 3)
    .map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return words.length ? new RegExp(`\\b(${words.join('|')})`, 'i') : null;
};

/**
 * Signals for one prospect. `site` is what enrichSite read (null when the listing came pre-read);
 * returns { list: [{ key, kind, label, evidence, url, topic? }], level }.
 */
export function detectSignals({ site = null, prospect, icp, now = new Date() }) {
  const wanted = new Set(icp?.signals ?? []);
  const stored =
    typeof prospect.signals === 'string' ? JSON.parse(prospect.signals) : (prospect.signals ?? {});
  const list = [];
  const add = (key, evidence, extra = {}, force = false) => {
    if ((!force && !wanted.has(key)) || list.some((x) => x.key === key)) return;
    list.push({
      key,
      kind: SIGNALS[key].kind,
      label: SIGNALS[key].label,
      evidence: clip(evidence, 220),
      url: extra.url ?? prospect.website ?? null,
      ...extra,
    });
  };
  const facts = site?.facts ?? stored.facts ?? {};
  const reachable = site ? site.reachable : stored.reachable;
  const text = String(site?.text ?? '');
  const careers = String(site?.careersText ?? '');
  const all = `${text}\n${careers}`;
  const kw = keywordRe(icp ?? {});

  if (!prospect.website) add('no_website', 'No website listed for the business');
  else if (reachable === false)
    add('no_website', `${prospect.website} didn’t load when we checked`);

  if (reachable !== false && (site || stored.enriched)) {
    if (facts.copyrightYear && facts.copyrightYear <= now.getUTCFullYear() - 3)
      add('outdated_site', `Footer says © ${facts.copyrightYear}`, { year: facts.copyrightYear });
    if (facts.https === false) add('no_https', 'The website loads without HTTPS');
    if (facts.viewport === false) add('not_mobile', 'No mobile viewport set on the home page');
    if (site && facts.hasForm === false)
      add('no_contact_form', 'No form on the home or contact page');
    if (COMING_SOON_RE.test(text)) add('site_coming_soon', around(text, COMING_SOON_RE));
    if (site && ['school', 'tutor'].includes(prospect.category)) {
      if (!PORTAL_RE.test(all) && !facts.portal)
        add('no_portal', 'No portal or login link on the website');
      if (!ADMISSION_RE.test(text))
        add('no_online_admission', 'No online admission or application link');
    }
    if (site && facts.appLinks === false && !APP_RE.test(text))
      add('no_app', 'No App Store or Google Play link');
    const hasChat = site ? site.signals?.hasChat : stored.hasChat;
    if (hasChat === false) add('no_chat', 'No live chat widget or WhatsApp link on the website');
    const socials = site ? site.socials : stored.socials;
    if (site && !socials?.whatsapp && hasChat === false)
      add('no_whatsapp', 'No WhatsApp link on the website');
    const hasBooking = site ? site.signals?.hasBooking : stored.hasBooking;
    if (hasBooking === false && BOOKABLE.includes(prospect.category))
      add('no_booking', 'No online booking link on the website');
    if (site && Object.keys(socials ?? {}).length === 0)
      add('weak_social', 'No social media links on the website');
    if (site && !site.signals?.description)
      add('no_description', 'The home page has no meta description');
  }

  // Intent: what they published. A tender or request only counts when it's about what we sell.
  const tender = around(all, TENDER_RE);
  if (tender && kw?.test(tender)) add('tender', tender, { topic: kw.exec(tender)[1] });
  const req = REQUEST_RE.exec(all);
  if (req && kw?.test(req[0])) add('request', clip(req[0]), { topic: clip(req[4], 60) });
  if (careers || HIRING_RE.test(text)) {
    const jobs = careers || around(text, HIRING_RE) || '';
    for (const [key, re] of Object.entries(ROLE_WORDS)) {
      const m = re.exec(jobs);
      if (m) add(key, around(jobs, re), { topic: m[0].toLowerCase() });
    }
    const k = kw?.exec(jobs);
    if (k) add('hiring', around(jobs, kw), { topic: k[1].toLowerCase() });
  }
  const grow = around(text, EXPANSION_RE);
  if (grow) add('expansion', grow, { topic: EXPANSION_RE.exec(grow)[0].toLowerCase() });

  // Signals found by an intent search or a buyer post (the result itself, D-165/D-171). They were already
  // checked against what we sell when found, so they count whatever the ICP's signal list says.
  for (const s of stored.intent ?? [])
    if (SIGNALS[s.key]) add(s.key, s.evidence, { url: s.url, topic: s.topic }, true);

  // Strongest first: a published request, then other intent, then gaps.
  const weight = (x) =>
    x.key === 'tender' || x.key === 'request' ? 0 : x.kind === 'intent' ? 1 : 2;
  list.sort((x, y) => weight(x) - weight(y));
  return { list, level: evidenceLevel(list) };
}

/** confirmed | strong | potential | none (see the header). */
export function evidenceLevel(list) {
  if (list.some((s) => s.key === 'tender' || s.key === 'request')) return 'confirmed';
  if (list.some((s) => s.kind === 'intent')) return 'strong';
  const needs = list.filter((s) => s.kind === 'need').length;
  if (needs >= 2) return 'strong';
  return needs ? 'potential' : 'none';
}

/** A short, true phrase for an email ("customers can't book online on your website yet"). */
export function sayingOf(signal) {
  const s = SIGNALS[signal.key];
  if (!s) return null;
  return s.say.replace('{year}', signal.year ?? '').replace('{topic}', signal.topic ?? 'this');
}

const SEEKING_RE =
  /\b(looking for|seeking|in need of|needs? an?|wants? an?|invites? (proposals|bids|quotations))\b/i;

/**
 * An intent search result (a page found by searching "<service phrase> <place>") as a signal, or null
 * when it doesn't show intent about what we sell. The evidence is the result's own words and link.
 */
export function intentFromResult(result, icp) {
  const text = `${result.title ?? ''}. ${result.description ?? ''}`;
  const kw = keywordRe(icp ?? {});
  const about = kw?.exec(text)?.[1] ?? null;
  const base = { evidence: clip(text, 220), url: result.url, topic: about ?? 'this' };
  if (TENDER_RE.test(text) && about) return { key: 'tender', ...base };
  for (const [key, re] of Object.entries(ROLE_WORDS)) {
    const m = re.exec(text);
    if (
      m &&
      HIRING_RE.test(`${text} apply now`) &&
      /\b(hiring|vacanc|job|recruit|position|wanted)\b/i.test(text)
    )
      return { key, ...base, topic: m[0].toLowerCase() };
  }
  if (about && /\b(hiring|vacanc|job opening|recruit|position)\b/i.test(text))
    return { key: 'hiring', ...base };
  if (about && SEEKING_RE.test(text)) return { key: 'request', ...base };
  return null;
}
