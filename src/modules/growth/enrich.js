/**
 * Look at a prospect's own website (through the SSRF-safe web driver): the contact email it publishes,
 * its social profiles, and what's already there (a chat widget, online booking). Only public pages,
 * at most four requests per business: the home page, a contact page when the home page has no email or
 * phone, and (D-165) one team/about page for decision-makers and one careers or procurement page for
 * buying signals. Nothing behind a login, and nothing the site's robots.txt asks robots not to read.
 */
import { webDriver } from '../../adapters/web/index.js';
import { peopleOnPage, visibleLines } from './people.js';

const EMAIL_RE = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,24}/gi;
const CHAT_MARKERS =
  /tawk\.to|intercom|crisp\.chat|drift\.com|tidio|zendesk|livechatinc|hs-scripts|smartsupp|chatwoot|wa\.me\/|api\.whatsapp\.com\/send|freshchat|olark|data-chat-widget/i;
const BOOKING_MARKERS =
  /calendly\.com|acuityscheduling|booksy|fresha\.com|setmore|simplybook|\/book(ing)?\b/i;
const SOCIAL = {
  facebook: /https?:\/\/(?:www\.|m\.)?facebook\.com\/[A-Za-z0-9_.-]+/i,
  instagram: /https?:\/\/(?:www\.)?instagram\.com\/[A-Za-z0-9_.-]+/i,
  x: /https?:\/\/(?:www\.)?(?:twitter|x)\.com\/[A-Za-z0-9_]+/i,
  linkedin: /https?:\/\/(?:[a-z]{2,3}\.)?linkedin\.com\/(?:company|in)\/[A-Za-z0-9_-]+/i,
  tiktok: /https?:\/\/(?:www\.)?tiktok\.com\/@[A-Za-z0-9_.-]+/i,
  youtube: /https?:\/\/(?:www\.)?youtube\.com\/(?:@|channel\/|c\/)[A-Za-z0-9_-]+/i,
  whatsapp: /https?:\/\/(?:wa\.me|api\.whatsapp\.com\/send)[^\s"'<>]*/i,
};

export const hostOf = (url) => {
  try {
    return new URL(/^https?:\/\//i.test(url) ? url : `https://${url}`).hostname
      .toLowerCase()
      .replace(/^www\./, '');
  } catch {
    return null;
  }
};

const FREEMAIL = /^(gmail|yahoo|outlook|hotmail|live|icloud|aol|proton|protonmail|ymail)\./i;
const decode = (s) =>
  s.replace(/&#64;|&#x40;|\[at\]|\(at\)/gi, '@').replace(/&#46;|\[dot\]|\(dot\)/gi, '.');

/** Emails on the page, best first: the site's own domain, then free mail, never images or examples. */
export function pickEmails(html, siteHost) {
  const found = new Set();
  for (const m of decode(html).matchAll(EMAIL_RE)) {
    const e = m[0].toLowerCase().replace(/^mailto:/, '');
    if (/\.(png|jpe?g|gif|webp|svg)$/.test(e) || /example\.|sentry|wixpress|domain\.com/.test(e))
      continue;
    found.add(e);
  }
  const rank = (e) => {
    const d = e.split('@')[1];
    if (siteHost && (d === siteHost || d.endsWith(`.${siteHost}`) || siteHost.endsWith(d)))
      return 0;
    return FREEMAIL.test(d) ? 1 : 2;
  };
  // Another company's reporting, legal or recruitment address (e.g. an auditor's whistle-blowing line in
  // the footer) isn't the business: never write to those.
  const notTheBusiness = (e) => rank(e) === 2 && notBusinessEmail(e, siteHost);
  return [...found].filter((e) => !notTheBusiness(e)).sort((a, b) => rank(a) - rank(b));
}

// Phone numbers a site publishes: tel: links, WhatsApp click-to-chat links, then numbers in the text
// (international "+<code> …" or Nigerian local "0803 …"). Raw strings: the caller normalises them.
const TEL_RE = /href=["']tel:([^"']{6,40})["']/gi;
const WA_RE = /(?:wa\.me\/|api\.whatsapp\.com\/send\/?\?phone=)(\+?\d{8,15})/gi;
const TEXT_PHONE_RE =
  /(?<![\d+])(\+\d{1,3}[\s.-]?\(?\d{2,4}\)?(?:[\s.-]?\d{2,4}){2,4}|0[789][01]\d(?:[\s.-]?\d){7})(?!\d)/g;
const digitsOf = (s) => String(s).replace(/\D/g, '');

/** Phones on the page, best first (tel: links, then WhatsApp links, then text). At most five. */
export function pickPhones(html) {
  const text = String(html);
  const out = [];
  const seen = new Set();
  const add = (raw, kind) => {
    const clean = String(raw).replace(/%20/g, ' ').trim();
    const d = digitsOf(clean);
    if (d.length < 8 || d.length > 15 || /^(\d)\1+$/.test(d)) return;
    const key = d.slice(-9);
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ number: clean, kind });
  };
  for (const m of text.matchAll(TEL_RE)) add(decodeURIComponent(m[1]), 'phone');
  for (const m of text.matchAll(WA_RE)) add(`+${m[1].replace(/^\+/, '')}`, 'whatsapp');
  // Visible text only: drop scripts, styles and tags so ids and prices aren't read as numbers.
  const visible = text
    .replace(/<(script|style|noscript)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]+>/g, ' ');
  for (const m of visible.matchAll(TEXT_PHONE_RE)) add(m[1], 'phone');
  return out.slice(0, 5);
}

const NOT_SALES =
  /tip-?offs?|whistle|ethics|complian|legal|privacy|gdpr|dpo|abuse|fraud|report|careers?|jobs?|recruit|hr$|press|media|investor|webmaster/i;

export function readPage(html, siteHost) {
  const text = String(html);
  const socials = {};
  for (const [k, re] of Object.entries(SOCIAL)) {
    const m = text.match(re);
    if (m) socials[k] = m[0];
  }
  const title = text.match(/<title[^>]*>([^<]{1,200})<\/title>/i)?.[1]?.trim() ?? null;
  const description =
    text.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']{1,300})/i)?.[1] ?? null;
  const contactLink =
    text.match(/href=["']([^"']*(?:contact|get-in-touch|reach-us)[^"']*)["']/i)?.[1] ?? null;
  const link = (re) =>
    text.match(new RegExp(`href=["']([^"'#]*(?:${re})[^"'#]*)["']`, 'i'))?.[1] ?? null;
  // D-165: page facts for buying signals (the year in the footer, phone-ready, a form, app links).
  const years = [
    ...text.matchAll(/(?:©|&copy;|copyright)\s*(?:\d{4}\s*[-–]\s*)?((?:19|20)\d{2})/gi),
  ].map((m) => Number(m[1]));
  return {
    facts: {
      copyrightYear: years.length ? Math.max(...years) : null,
      viewport: /<meta[^>]+name=["']?viewport\b/i.test(text),
      hasForm: /<form\b/i.test(text),
      appLinks: /play\.google\.com\/store\/apps|apps\.apple\.com\//i.test(text),
      portal: /\b(portal|student login|parent login|result checker|e-?learning|moodle)\b/i.test(
        text,
      ),
      generator:
        text.match(/<meta[^>]+name=["']generator["'][^>]+content=["']([^"']{1,80})/i)?.[1] ?? null,
    },
    links: {
      people: link('team|about|leadership|management|our-people|staff|who-we-are|founder'),
      careers: link('career|jobs|vacanc|recruit|tender|procurement|opportunit'),
    },
    emails: pickEmails(text, siteHost),
    phones: pickPhones(text),
    socials,
    signals: {
      hasChat: CHAT_MARKERS.test(text),
      hasBooking: BOOKING_MARKERS.test(text),
      title,
      description,
    },
    contactLink,
  };
}

/** The `*` group's Disallow/Allow rules of a robots.txt (same reading as the SEO audit's). */
export function robotsRules(text) {
  const rules = [];
  let applies = false;
  let sawAgent = false;
  for (const raw of String(text ?? '').split(/\r?\n/)) {
    const m = raw
      .replace(/#.*/, '')
      .trim()
      .match(/^([A-Za-z-]+)\s*:\s*(.*)$/);
    if (!m) continue;
    const key = m[1].toLowerCase();
    if (key === 'user-agent') {
      if (!sawAgent) applies = false;
      sawAgent = true;
      if (m[2].trim() === '*') applies = true;
    } else {
      sawAgent = false;
      if (applies && (key === 'disallow' || key === 'allow'))
        rules.push({ allow: key === 'allow', path: m[2].trim() });
    }
  }
  return rules;
}

export function robotsAllow(rules, path) {
  let best = null;
  for (const r of rules)
    if (r.path && path.startsWith(r.path.replace(/\*.*$/, '').replace(/\$$/, '')))
      if (!best || r.path.length > best.path.length) best = r;
  return !best || best.allow;
}

/** Fetch and read a site. Never throws: an unreachable site returns { reachable: false }. */
export async function enrichSite(website, { userAgent } = {}) {
  const base = /^https?:\/\//i.test(website) ? website : `https://${website}`;
  const host = hostOf(base);
  const get = async (url) => {
    const res = await webDriver().fetch(url, {
      headers: { 'user-agent': userAgent ?? 'Mozilla/5.0', accept: 'text/html' },
      timeoutMs: 12_000,
      maxBytes: 1_500_000,
    });
    return res.status >= 200 && res.status < 400 ? res.text() : null;
  };
  let rules = [];
  const allowed = (url) => robotsAllow(rules, new URL(url).pathname);
  try {
    // robots.txt first: pages it asks robots not to read are skipped (only the listing's data is used).
    const robots = await get(new URL('/robots.txt', base).href).catch(() => null);
    rules = robots && !/<html/i.test(robots) ? robotsRules(robots) : [];
    if (!allowed(base))
      return {
        reachable: true,
        host,
        robotsBlocked: true,
        emails: [],
        phones: [],
        socials: {},
        people: [],
      };
    const html = await get(base);
    if (!html) return { reachable: false, host };
    const page = readPage(html, host);
    page.text = visibleLines(html).join('\n').slice(0, 20_000);
    page.people = peopleOnPage(html);
    page.facts.https = !/^http:/i.test(base);
    let hasForm = page.facts.hasForm;
    if ((!page.emails.length || !page.phones.length) && page.contactLink) {
      const next = new URL(page.contactLink, base);
      if (hostOf(next.href) === host && allowed(next.href)) {
        const more = await get(next.href).catch(() => null);
        if (more) {
          const p2 = readPage(more, host);
          if (!page.emails.length) page.emails = p2.emails;
          if (!page.phones.length) page.phones = p2.phones;
          page.socials = { ...p2.socials, ...page.socials };
          hasForm = hasForm || p2.facts.hasForm;
          page.people.push(...peopleOnPage(more));
        }
      }
    }
    page.facts.hasForm = hasForm;
    // One team/about page (decision-makers) and one careers/procurement page (buying signals).
    const extra = async (href) => {
      if (!href) return null;
      const u = new URL(href, base);
      if (hostOf(u.href) !== host || u.href === base || !allowed(u.href)) return null;
      return get(u.href).catch(() => null);
    };
    const team = await extra(page.links.people);
    if (team) {
      page.people.push(...peopleOnPage(team));
      page.emails = [...new Set([...page.emails, ...readPage(team, host).emails])];
    }
    const jobs =
      page.links.careers && page.links.careers !== page.links.people
        ? await extra(page.links.careers)
        : null;
    page.careersText = jobs ? visibleLines(jobs).join('\n').slice(0, 12_000) : '';
    const seen = new Set();
    page.people = page.people.filter((x) => !seen.has(x.name) && seen.add(x.name)).slice(0, 12);
    return { reachable: true, host, ...page };
  } catch {
    return { reachable: false, host };
  }
}

/** An address on another company's domain used for reporting, legal or hiring: not the business. */
export function notBusinessEmail(email, siteHost) {
  const [local, d] = String(email).toLowerCase().split('@');
  if (!d || FREEMAIL.test(d)) return false;
  if (siteHost && (d === siteHost || d.endsWith(`.${siteHost}`) || siteHost.endsWith(d)))
    return false;
  return NOT_SALES.test(local);
}
