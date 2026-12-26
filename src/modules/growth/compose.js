/**
 * Writes the Growth Agent's emails: short, plain-text, one link, about the prospect's own business.
 * The AI writes them when the workspace has AI available; otherwise (Demo Mode, no key) well-tested
 * templates fill in. Every email ends with who is writing, why, and a one-click unsubscribe.
 */
import { env } from '../../config/env.js';
import { aiText } from '../toolkit/ai.js';
import { contentSpamScore } from '../email/sanitize.js';
import { categoryBy } from './catalog.js';
import { businessContext, pitchOf } from './business.js';
import { sayingOf } from './signals.js';
import { featuredTrack, isArtistText } from './music.js';

export const LINK = '{{link}}';

const json = (v) => (typeof v === 'string' ? JSON.parse(v) : (v ?? {}));
const manual = (p) => p.source === 'manual';
const who = (p) => (manual(p) && !json(p.signals).named ? 'you' : p.name);
// Contacts the user added are people (maybe without a business name): greet them, not a "team".
// A decision-maker the business published (D-165) is greeted by first name.
const firstName = (n) =>
  String(n ?? '')
    .replace(/^(mr|mrs|ms|miss|dr|engr|prof|chief|alhaji|alhaja|pastor|barr)\.?\s+/i, '')
    .split(/\s+/)[0];
/** "Ada at Bright Dental suggested I get in touch" for someone a colleague pointed us to (D-183). */
const referralLine = (p) => {
  const by = json(p.signals).referredBy;
  if (p.source !== 'referral' || !by) return null;
  return by === p.name
    ? `Your colleagues at ${p.name} suggested I get in touch with you`
    : `${by} at ${p.name} suggested I get in touch with you`;
};
const greet = (p) =>
  p.source === 'referral'
    ? 'Hello,'
    : manual(p)
      ? json(p.signals).named
        ? `Hi ${p.name},`
        : 'Hi there,'
      : p.contact_name
        ? `Hi ${firstName(p.contact_name)},`
        : `Hi ${p.name} team,`;
const evidenceOf = (p) => (Array.isArray(json(p.evidence)) ? json(p.evidence) : []);

/** The first line from what we actually saw (D-165), worded by evidence level; null when nothing. */
function evidenceLine(p) {
  const top = evidenceOf(p)[0];
  const said = top && sayingOf(top);
  if (!said) return null;
  if (top.key === 'tender' || top.key === 'request') return `I saw that ${said}`;
  if (top.kind === 'intent') return `I noticed ${said}`;
  return `I had a look at your website and noticed ${said}`;
}

const listNames = (names) =>
  names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0];

function observation(p, pitch = 'engagement') {
  const s = json(p.signals);
  const referred = referralLine(p);
  if (referred) return referred;
  const seen = evidenceLine(p);
  if (pitch !== 'engagement') {
    if (seen) return seen;
    if (manual(p) && !p.website)
      return `I wanted to reach out personally about something that could be useful for you`;
    return `I came across ${p.name}${p.city ? ` in ${p.city}` : ''} and thought what we do could be useful for a business like yours`;
  }
  if (manual(p) && !p.website)
    return `I wanted to reach out personally and ask how you currently handle customer enquiries`;
  const cat = categoryBy(p.category);
  const ai = s.aiVisibility;
  if (ai && !ai.mentioned && ai.names?.length)
    return `I asked an AI assistant "${ai.question}" and it suggested ${listNames(ai.names)}, but not ${p.name}. More customers search like this every month, and the businesses it names get the call`;
  if (seen) return seen;
  if (s.hasChat === false)
    return `I had a look at your website and noticed there's no quick way for customers to chat with you or get an answer outside opening hours`;
  if (s.hasBooking === false && ['clinic', 'salon', 'gym', 'hotel'].includes(p.category))
    return `I had a look at your website and noticed customers can't book online yet`;
  return `I came across ${p.name}${p.city ? ` in ${p.city}` : ''} and wanted to ask how you currently handle ${cat?.pitch ?? 'customer enquiries'}`;
}

// What a missed enquiry looks like for this kind of business: a concrete, honest picture (no numbers).
const MOMENT = {
  restaurant: 'a table for six on Friday night',
  hotel: 'a room for the weekend',
  salon: 'an appointment for Saturday morning',
  clinic: 'an appointment this week',
  gym: 'a membership',
  school: 'admission for their child',
  realestate: 'viewing an apartment',
  shop: 'an order they want delivered today',
  auto: 'getting their car serviced this week',
  pharmacy: 'whether a medicine is in stock',
  professional: 'a consultation',
  events: 'a date for their event',
};
const moment = (p) => MOMENT[p.category] ?? 'what you offer';

const firstSentence = (t) => (String(t).match(/^[\s\S]*?[.!?](\s|$)/)?.[0] ?? String(t)).trim();
const names = (facts) =>
  (facts?.productNames?.length ? facts.productNames : [])
    .concat((facts?.services ?? []).map((x) => x.replace(/\s*\([^)]*\)$/, '')))
    .slice(0, 3);
const highlights = (facts) => {
  const n = names(facts);
  return n.length ? `\n\nAvailable now: ${listNames(n)}.` : '';
};

/** Outreach about the business's own products and services (anything but customer messaging). */
function offerEmail(p, settings, step, facts) {
  const offer = settings.offer?.trim() || 'We would love to work with you.';
  const from = settings.senderName?.trim() || 'Our team';
  const bodies = {
    1: {
      subject: `An idea for ${who(p)}`,
      body: `${greet(p)}\n\n${observation(p, 'offer')}.\n\n${offer}${highlights(facts)}\n\nYou can see everything here: ${LINK}\n\nWould this be useful for ${who(p)}?\n${from}`,
    },
    2: {
      subject: `Re: An idea for ${who(p)}`,
      body: `${greet(p)}\n\nA quick follow-up in case my last note got buried. In short: ${firstSentence(offer)}\n\nIf it could save ${who(p)} time or money, the details are here: ${LINK}\n\nHappy to answer any question, just reply.\n${from}`,
    },
    3: {
      subject: `Re: An idea for ${who(p)}`,
      body: `${greet(p)}\n\nIf now isn't the right time, no problem. If you'd like a price for exactly what you need, or have a question, just reply and I'll get back to you.\n\nDetails: ${LINK}\n\n${from}`,
    },
    4: {
      subject: `Re: An idea for ${who(p)}`,
      body: `${greet(p)}\n\nI haven't heard back, so I'll assume the timing isn't right and won't write again.\n\nIf you need us later, everything is here: ${LINK}\n\nAll the best,\n${from}`,
    },
  };
  return bodies[step] ?? bodies[4];
}

/**
 * Template emails, used without AI and as the fallback when AI output is unusable. `pitch` is
 * 'engagement' (we sell customer messaging) or 'offer' (anything else, D-152); `facts` from businessContext.
 */
export function templateEmail(p, settings, step, { pitch, facts } = {}) {
  if ((pitch ?? pitchOf(settings)) !== 'engagement') return offerEmail(p, settings, step, facts);
  const offer =
    settings.offer?.trim() || 'We help businesses answer every customer enquiry quickly.';
  const from = settings.senderName?.trim() || 'Our team';
  const cat = categoryBy(p.category);
  const bodies = {
    1: {
      subject: `An idea for ${who(p)}`,
      body: `${greet(p)}\n\n${observation(p)}.\n\nPicture this: it's 9pm and someone messages ${who(p)} about ${moment(p)}. Instead of waiting until morning (and going somewhere else), they get a helpful answer straight away, and you wake up to a new customer.\n\n${offer}\n\nIt only takes a few minutes to see it working for ${who(p)}: ${LINK}\n\nWorth a look?\n${from}`,
    },
    2: {
      subject: `Re: An idea for ${who(p)}`,
      body: `${greet(p)}\n\nA quick follow-up. The ${cat?.label.toLowerCase() ?? 'businesses'} that answer first usually win the customer, and most enquiries about ${cat?.pitch ?? 'their services'} arrive when nobody is free to reply.\n\nThat's the gap we close for you, so those customers stay with ${who(p)}. You can try it on your own business in a few minutes: ${LINK}\n\n${from}`,
    },
    3: {
      subject: `Re: An idea for ${who(p)}`,
      body: `${greet(p)}\n\nOne idea you can use either way: answer every new enquiry within five minutes, even with a short "we'll get back to you today". People who get a fast answer are far more likely to buy.\n\nIf you'd like that done for you, day and night, it's here: ${LINK}\n\n${from}`,
    },
    4: {
      subject: `Re: An idea for ${who(p)}`,
      body: `${greet(p)}\n\nI haven't heard back, so I'll assume the timing isn't right and won't write again.\n\nIf you'd like to try it later, everything is here: ${LINK}\n\nAll the best,\n${from}`,
    },
  };
  return bodies[step] ?? bodies[4];
}

const SYSTEM_ENGAGEMENT = `You write short, honest B2B emails for a small business owner reaching out to another business.
Goal: the reader should feel "this is an opportunity I can't afford to miss, let me try it".
How: open with one real detail about their business, then paint one concrete moment where they win a
customer they would otherwise lose (a late-night enquiry, a busy weekend, a question nobody answered),
show what changes for them, and end with a low-effort next step ("see it working for you in a few
minutes"). Speak about their customers and their revenue, not about our features.
Rules: plain text, no markdown, 60-120 words, warm, confident and specific, one clear question, no
invented numbers, statistics, customers or deadlines, no exclamation marks, never use the phrases
"click here", "act now", "100% free", "guaranteed". Mention a free trial only if "What we offer" says so.
Include the placeholder {{link}} exactly once where the reader can try it or learn more.
Do not add a signature, an unsubscribe line or a postal address (they are added after you).
Answer only with JSON: {"subject": "...", "body": "..."}. Subject: under 60 characters, curious and
specific to them (e.g. their name and the opportunity), no emojis, not salesy.`;

// D-152: for every business that sells something other than customer messaging.
const SYSTEM_OFFER = `You write short, honest B2B emails for a small business owner reaching out to another business
that could buy from them.
Goal: the reader should see a real, specific reason this helps their business and want to take a look.
How: open with one real detail about their business, connect it to what we sell using only the facts given
(what we offer, our products and services, knowledge base excerpts), show one concrete way it helps a business
like theirs (saves money, time or hassle, or helps them serve their own customers), and end with a low-effort
next step. Write only about what we actually sell: never mention chatbots, live chat, AI assistants, websites,
missed enquiries or answering customers unless that is what we sell.
Rules: plain text, no markdown, 60-120 words, warm, confident and specific, one clear question, no
invented numbers, prices, statistics, customers or deadlines (quote prices only from the facts given), no
exclamation marks, never use the phrases "click here", "act now", "100% free", "guaranteed".
Name at least one of our actual products or services, using the name given in the facts. If the recipient
publicly asked for something (see "What we saw"), open by referring to their request and say exactly which of
our products or services answers it. Never offer anything that is not in the facts.
Include the placeholder {{link}} exactly once where the reader can see the offer or order.
Do not add a signature, an unsubscribe line or a postal address (they are added after you).
Answer only with JSON: {"subject": "...", "body": "..."}. Subject: under 60 characters, curious and
specific to them, no emojis, not salesy.`;

// D-172: an artist, band, DJ, minister or producer looking for bookings.
const SYSTEM_ARTIST = `You write short, warm booking emails for a music artist (or their manager) to an organisation that
hosts music: a church, an event venue or planner, a concert or festival organiser, a conference, a hotel or lounge.
Goal: the reader plays the preview and thinks of a date to book the artist.
How: open with one real detail about them (their programmes, events or venue), suggest one specific occasion where
the artist fits (a crusade, convention, praise night, wedding, gala, concert, conference opening, live night),
describe the sound in a few vivid words using only the facts given, and invite them to listen to the short preview.
Write as the artist or their team. For a church use respectful church language (ministration, programme); for
events, business language (performance, guests, atmosphere).
Rules: plain text, no markdown, 60-110 words, one clear question about a date or their next event, no invented
awards, streams, numbers, venues or famous names, no exclamation marks, never use "click here" or "guaranteed".
Include the placeholder {{link}} exactly once, right after inviting them to listen (it opens the preview).
Do not add a signature, an unsubscribe line or a postal address (they are added after you).
Answer only with JSON: {"subject": "...", "body": "..."}. Subject: under 60 characters, specific to them, no emojis.`;

const STOP = new Set(
  'the and for with our your you are that this from have has will can all any more most into about their them they what when where which who how its not but only also just very per each other some such than then there these those been being were was get gets got make makes made like a an of to in on at by or is it be as we us'.split(
    ' ',
  ),
);
const wordsOf = (t) =>
  String(t ?? '')
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 3 && !STOP.has(w));

/**
 * D-171: an AI email must talk about what this business actually sells. True when the body names one of
 * its products or services, or shares at least two of the offer's own words. Nothing to check against
 * (no offer, products or services written yet): accepted.
 */
export function groundedIn(body, settings, facts = {}) {
  const text = ` ${String(body ?? '').toLowerCase()} `;
  const names = [...(facts.productNames ?? []), ...(facts.services ?? [])]
    .map((n) =>
      String(n)
        .replace(/\s*\([^)]*\)$/, '')
        .toLowerCase()
        .trim(),
    )
    .filter((n) => n.length > 2);
  if (names.some((n) => text.includes(n))) return true;
  const offer = [...new Set(wordsOf(`${settings?.offer ?? ''} ${settings?.service ?? ''}`))];
  if (!offer.length && !names.length) return true;
  const nameWords = [...new Set(names.flatMap(wordsOf))];
  const hits = [...offer, ...nameWords].filter((w) => text.includes(w));
  return new Set(hits).size >= Math.min(2, offer.length + nameWords.length);
}

function prompt(p, settings, step, previous, biz = {}) {
  const s = json(p.signals);
  const engagement = biz.pitch === 'engagement';
  return [
    `Email ${step} of ${settings.steps}${step > 1 ? ' (a follow-up in the same thread; keep it shorter and do not repeat the first email)' : ''}.`,
    step === settings.steps
      ? 'This is the last email: say politely that you will not write again.'
      : '',
    `What we offer: ${settings.offer}`,
    settings.idealCustomer ? `Who we help: ${settings.idealCustomer}` : '',
    `Recipient: ${p.name} (${categoryBy(p.category)?.label ?? p.category ?? 'business'})${p.city ? `, ${p.city}` : ''}.`,
    manual(p)
      ? 'The sender added this contact themselves (someone they know or met): write warmly and personally, not as a cold email to a stranger, and do not invent details about them.'
      : '',
    referralLine(p)
      ? `${referralLine(p)}: open with that (it is true), and write to this person directly.`
      : '',
    s.title ? `Their website title: ${s.title}` : '',
    s.description ? `Their website says: ${s.description}` : '',
    biz.text ?? '',
    engagement
      ? `Their site has a chat widget: ${s.hasChat ? 'yes' : 'no'}. Online booking: ${s.hasBooking ? 'yes' : 'no'}.`
      : '',
    engagement && s.aiVisibility && step === 1
      ? s.aiVisibility.mentioned
        ? `We asked an AI assistant "${s.aiVisibility.question}" and it did name them. You may mention that, briefly.`
        : `We asked an AI assistant "${s.aiVisibility.question}" and it suggested ${listNames(s.aiVisibility.names)}, not them. Open with this real finding (quote the question), then show how answering every enquiry fast helps them win the customers who do find them.`
      : '',
    p.fit_reason && engagement ? `Why they might need us: ${p.fit_reason}` : '',
    ...evidencePrompt(p, settings),
    previous ? `Previous email subject: ${previous.subject}` : '',
    `Sign off as: ${settings.senderName || 'the team'} (just the first name line, no signature block).`,
  ]
    .filter(Boolean)
    .join('\n');
}

/**
 * D-165: who we write to, what we saw and how sure we are. The model may state what was seen; a need
 * that is only likely must be asked about, never asserted.
 */
function evidencePrompt(p, settings) {
  const ev = evidenceOf(p);
  const level = p.evidence_level ?? 'none';
  const role = String(p.contact_title ?? '').toLowerCase();
  const angle = /ict|it |it$|cto|technolog/.test(role)
    ? 'They are technical: focus on reliability, setup effort and how it fits what they already use.'
    : /procure|purchas/.test(role)
      ? 'They buy for the organisation: be clear about scope, what is included and how to get a quote.'
      : /operat|admin|registrar|bursar|front desk|practice/.test(role)
        ? 'They run day-to-day operations: focus on time saved and fewer manual tasks.'
        : /market|brand/.test(role)
          ? 'They run marketing: focus on reaching and keeping more customers.'
          : role
            ? 'They lead the organisation: focus on growth, revenue and what it means for their customers.'
            : '';
  return [
    settings.service ? `The service to promote in this email: ${settings.service}` : '',
    p.contact_name
      ? `Write to ${p.contact_name}${p.contact_title ? `, ${p.contact_title}` : ''} (named on their own website). Greet them by first name.`
      : '',
    angle,
    ev.length
      ? `What we saw on their public pages (true; you may mention it):\n${ev
          .slice(0, 4)
          .map((x) => `- ${x.label}: ${x.evidence}`)
          .join('\n')}`
      : '',
    level === 'confirmed'
      ? 'They publicly asked for this kind of service: you may refer to their request directly.'
      : 'Only state what was seen. Any need beyond that is a possibility: ask about it, never claim they have the problem.',
  ].filter(Boolean);
}

/**
 * D-183: an AI email we'd be embarrassed to send is never sent. Rejects template gaps ("[First Name]",
 * "{company}"), addresses and links the model made up (only {{link}} is ours), and run-on emails.
 * Returns the problem, or null when the email is fine.
 */
export function aiEmailProblem({ subject = '', body = '' }, { maxWords = 220 } = {}) {
  const text = String(body).split(LINK).join(' ');
  if (/\[[^\]\n]{2,40}\]/.test(text) || /\[[^\]\n]{2,40}\]/.test(subject)) return 'placeholder';
  if (
    /\{\{?\s*[a-z_ ]{2,30}\s*\}?\}/i.test(text) ||
    /<(first ?name|name|company|business)>/i.test(text)
  )
    return 'placeholder';
  if (/https?:\/\/|\bwww\./i.test(text)) return 'link';
  if (/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i.test(text)) return 'address';
  if (text.split(/\s+/).filter(Boolean).length > maxWords) return 'too long';
  if (String(subject).length > 90) return 'subject too long';
  return null;
}

function parse(text) {
  try {
    const m = String(text).match(/\{[\s\S]*\}/);
    const o = m ? JSON.parse(m[0]) : null;
    if (!o?.subject || !o?.body) return null;
    return { subject: String(o.subject).slice(0, 120), body: String(o.body).slice(0, 4000) };
  } catch {
    return null;
  }
}

/** { subject, body, aiWritten } for this step. The body still contains {{link}}; see render(). */
/** What the business sells (facts + knowledge) for this prospect; never fails the send. */
async function bizFor(ws, settings, query) {
  try {
    return await businessContext(ws, settings, query);
  } catch {
    return { pitch: pitchOf(settings), text: '', facts: {} };
  }
}

/** The artist's featured song (D-172), when this workspace is an artist with a preview uploaded. */
async function artistTrack(ws, settings) {
  if (!isArtistText(ws.industry, settings?.offer, settings?.service)) return null;
  return featuredTrack(ws.id).catch(() => null);
}

/** D-172: the booking email for an artist, without AI. */
/**
 * "I’m Grace Melody: gospel artist and worship leader." A short offer joins the name; a longer one
 * follows as its own sentence; without an offer the genre says what they do.
 */
export function artistIntro(name, genre, offer) {
  const who = name || 'a performing artist';
  const about = String(offer ?? '')
    .trim()
    .replace(/[.!]+$/, '');
  if (about && about.length <= 80 && !/[.!?]/.test(about))
    return `I’m ${who}: ${about.charAt(0).toLowerCase()}${about.slice(1)}.`;
  if (about) return `I’m ${who}. ${about}.`;
  const g = String(genre ?? '').trim();
  return `I’m ${who}${g ? `, ${/^[aeiou]/i.test(g) ? 'an' : 'a'} ${g} artist` : ''}.`;
}

export function artistTemplate(p, settings, step, track) {
  // "Pastor Daniel Ade" → "Pastor Daniel"; "Ngozi Obi" → "Ngozi".
  const parts = String(p.contact_name ?? '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  const titled =
    /^(pastor|rev(erend)?\.?|bishop|apostle|evangelist|prophet|dr\.?|mr\.?|mrs\.?|ms\.?|chief)$/i;
  const first = parts.length
    ? titled.test(parts[0]) && parts[1]
      ? `${parts[0]} ${parts[1]}`
      : parts[0]
    : null;
  const hi = first ? `Hi ${first},` : 'Hello,';
  const church = p.category === 'church';
  const song = track ? `“${track.title}”` : 'my music';
  const sign = settings.senderName || track?.artist || '';
  const occasion = church
    ? 'your next programme, convention or praise night'
    : 'your next event, concert or conference';
  const bodies = {
    1: `${hi}\n\n${artistIntro(track?.artist || sign, track?.genre, settings.offer)}\n\nI’d love to ${church ? 'minister' : 'perform'} at ${occasion}. Here is a short preview of ${song}: ${LINK}\n\nDo you have a date coming up where live music would fit?\n\n${sign}`,
    2: `${hi}\n\nFollowing up on my note: if you’re planning ${occasion}, I’d be glad to bring live music to it. The preview of ${song} is here: ${LINK}\n\nShould I send my availability?\n\n${sign}`,
    3: `${hi}\n\nOne more from me. Many organisers plan their line-up a few weeks ahead, so I wanted to share ${song} again in case it suits ${occasion}: ${LINK}\n\n${sign}`,
    4: `${hi}\n\nI won’t write again. If you ever need ${church ? 'a minister of music' : 'a performer'} for an occasion, just reply here.\n\n${sign}`,
  };
  const subjects = {
    1: church ? `Music ministration for ${p.name}` : `Live music for ${p.name}`,
    2: 'Re: a short preview for you',
    3: 'Re: a short preview for you',
    4: 'Re: one last note',
  };
  return { subject: subjects[step] ?? subjects[4], body: (bodies[step] ?? bodies[4]).trim() };
}

// ---------------------------------------------------------------- the business's own templates (D-206)

/** Words a business can put in its own email template; each is filled in per prospect. */
export const TEMPLATE_VARS = {
  greeting: 'Hi Ada, / Hi Bright Dental team,',
  first_name: "The contact's first name (or the business name)",
  business: 'The business you are writing to',
  city: 'Their city',
  category: 'What kind of business they are',
  my_business: 'Your business name',
  sender: 'Your sender name',
  link: 'Your tracked link (added at the end if you leave it out)',
};

export function templateVars(p, settings, ws = {}) {
  const cat = categoryBy(p.category)?.label ?? p.category ?? '';
  return {
    greeting: greet(p),
    first_name: (p.contact_name && firstName(p.contact_name)) || who(p),
    business: who(p) === 'you' ? 'your business' : p.name,
    city: p.city ?? '',
    category: cat ? cat.toLowerCase() : 'business',
    my_business: ws.name ?? '',
    sender: settings.senderName?.trim() || 'Our team',
    link: LINK,
  };
}

/** A template with its {words} filled in for one prospect; the tracked link is always there. */
export function fillTemplate(tpl, p, settings, ws = {}) {
  const vars = templateVars(p, settings, ws);
  const fill = (text) =>
    String(text ?? '')
      .replace(/\{\{\s*link\s*\}\}/gi, '{link}')
      .replace(/\{\s*([a-z_]+)\s*\}/gi, (m, k) => vars[k.toLowerCase()] ?? m)
      .replace(/[ \t]+\n/g, '\n')
      .trim();
  const subject = fill(tpl.subject).replace(/\s+/g, ' ').replace(LINK, '').trim();
  let body = fill(tpl.body);
  if (!body.includes(LINK)) body += `\n\nMore here: ${LINK}`;
  return { subject, body };
}

export async function writeEmail(ws, p, settings, step, previous = null) {
  // D-206: the business's own reviewed template for this step, used as written or as the AI's guide.
  const own = settings.ownTemplates?.steps?.[step];
  const mode = own?.body?.trim() ? settings.ownTemplates.mode : null;
  const filled = mode ? fillTemplate(own, p, settings, ws) : null;
  if (mode === 'template') return { ...filled, aiWritten: false, fromTemplate: true };
  let out = null;
  const biz = await bizFor(ws, settings, categoryBy(p.category)?.label ?? p.category ?? '');
  const track = await artistTrack(ws, settings);
  if (env.DEMO_MODE !== 'on') {
    const text = await aiText(ws, {
      system: track ? SYSTEM_ARTIST : biz.pitch === 'engagement' ? SYSTEM_ENGAGEMENT : SYSTEM_OFFER,
      prompt: [
        prompt(p, settings, step, previous, biz),
        mode === 'guide'
          ? `The sender wrote their own email for this step. Keep its offer, facts, tone and structure, and personalise it for this recipient (do not add claims it doesn't make). Their email, already filled in:\nSubject: ${filled.subject}\n${filled.body}`
          : '',
        track
          ? `The song they will hear: “${track.title}”${track.artist ? ` by ${track.artist}` : ''}${track.genre ? ` (${track.genre})` : ''}.${track.description ? ` About it: ${track.description}` : ''}`
          : '',
      ]
        .filter(Boolean)
        .join('\n'),
      maxTokens: 500,
    }).catch(() => null);
    out = text ? parse(text) : null;
  }
  if (mode === 'guide') {
    if (
      out &&
      !aiEmailProblem(out) &&
      contentSpamScore({ subject: out.subject, text: out.body }) < 3
    ) {
      if (!out.body.includes(LINK)) out.body += `\n\nMore here: ${LINK}`;
      return { ...out, aiWritten: true, fromTemplate: true };
    }
    return { ...filled, aiWritten: false, fromTemplate: true };
  }
  if (out) {
    if (!out.body.includes(LINK)) out.body += `\n\n${track ? 'Listen here' : 'More here'}: ${LINK}`;
    if (step > 1 && previous && !/^re:/i.test(out.subject)) out.subject = `Re: ${previous.subject}`;
    const onOffer =
      track || biz.pitch === 'engagement' || groundedIn(out.body, settings, biz.facts);
    if (
      onOffer &&
      !aiEmailProblem(out) &&
      contentSpamScore({ subject: out.subject, text: out.body }) < 3
    )
      return { ...out, aiWritten: true };
  }
  if (track) return { ...artistTemplate(p, settings, step, track), aiWritten: false };
  return { ...templateEmail(p, settings, step, biz), aiWritten: false };
}

// ---------------------------------------------------------------- after a click or reply (D-108)

/**
 * One theme per follow-up after someone showed interest, aimed at the purchase. Honest persuasion only:
 * what they get, how fast they can start, price, objections, a direct question. Never invented numbers,
 * customers or deadlines.
 */
export const NURTURE_THEMES = [
  {
    key: 'welcome',
    brief:
      'Thank them for taking a look. Explain in plain words what they get and that they can be set up and live the same day. Give the 3 steps to start today.',
  },
  {
    key: 'how',
    brief:
      'Show how it works for a business like theirs, step by step, from the first customer message to the sale or booking.',
  },
  {
    key: 'value',
    brief:
      'Paint the day-one result: what changes for them tomorrow morning (enquiries answered at night, leads captured, follow-ups sent). Tie it to their kind of business.',
  },
  {
    key: 'price',
    brief:
      'Talk about price and value: which plan fits them and what it costs compared with losing one customer. Mention the special offer if there is one.',
  },
  {
    key: 'time',
    brief:
      'Answer the "I have no time to set it up" objection: setup is guided and takes minutes; offer to help them get live.',
  },
  {
    key: 'question',
    brief:
      'Ask one direct, friendly question about what is stopping them from starting, and invite a one-line reply.',
  },
  {
    key: 'proof',
    brief:
      'Give a short checklist they can use to judge any tool like this, and show how ours meets it. No invented testimonials or statistics.',
  },
  {
    key: 'offer',
    brief:
      'Make a clear, simple offer to start now (the special offer if there is one, otherwise the free start or trial). Say exactly what to do next.',
  },
  {
    key: 'objections',
    brief:
      'Answer two common worries for their kind of business (will it sound robotic, what if it gets something wrong) honestly and briefly.',
  },
  {
    key: 'case',
    brief:
      'Walk through one realistic example conversation a customer of theirs might have, and the result. Make clear it is an example.',
  },
  {
    key: 'reminder',
    brief:
      'A short, warm reminder that the link is still there and what they would get by starting this week.',
  },
  {
    key: 'last',
    brief:
      'The last note of the series: summarise why it is worth it in two lines and say you will only check in occasionally from now on.',
  },
];

const MONTHLY = {
  key: 'monthly',
  brief:
    'A short monthly check-in: one new idea or improvement they could use, and the link. No pressure.',
};
const SIGNED_UP = [
  {
    key: 'setup',
    brief: 'They signed up: welcome them and give the 3 quickest steps to go live today.',
  },
  {
    key: 'plan',
    brief:
      'They signed up but have not chosen a paid plan yet: explain which plan fits them, what it unlocks and how to upgrade in a minute.',
  },
];

/** D-152: the same themes for a business selling its own products or services (not customer messaging). */
const OFFER_BRIEFS = {
  welcome:
    'Thank them for taking a look. Explain in plain words what they get from us (only the facts given) and the simple steps to order or start today.',
  how: 'Show how buying from us or using our service works for a business like theirs, step by step, using only the facts given.',
  value:
    'Show what changes for them once they use what we sell (time, money or hassle saved, or a better service for their own customers), tied to their kind of business. Only real facts.',
  price:
    'Talk about price and value using only the prices given (if none, offer to send a quote for exactly what they need). Mention the special offer if there is one.',
  time: 'Answer the "I am busy" objection: getting started is quick, and we can help them with the first order or setup.',
  proof:
    'Say briefly what makes us a good choice, only from the facts given (products, service, support). No invented testimonials or statistics.',
  objections:
    'Answer two common worries a business buying this kind of product or service would have, honestly and briefly, using only the facts given.',
  case: 'Walk through one realistic example of how a business like theirs would use what we sell. Make clear it is an example.',
  last: 'The last note of the series: summarise in two lines why what we sell is worth it for them and say you will only check in occasionally from now on.',
  monthly:
    'A short monthly check-in: one useful idea related to what we sell, or something new from the facts given, and the link. No pressure.',
};
const briefFor = (theme, pitch) =>
  pitch === 'engagement' ? theme.brief : (OFFER_BRIEFS[theme.key] ?? theme.brief);

export function nurtureTheme(p, n, total, sent = []) {
  if (p.status === 'signed_up') {
    const next = SIGNED_UP.find((t) => !sent.includes(t.key));
    if (next) return next;
  }
  if (n > total) return MONTHLY;
  if (n === total) return NURTURE_THEMES[NURTURE_THEMES.length - 1];
  return NURTURE_THEMES[(n - 1) % (NURTURE_THEMES.length - 1)];
}

const NURTURE_SYSTEM_ENGAGEMENT = `You write short, persuasive but honest sales follow-up emails for a small business owner.
The reader already showed interest (they clicked the link or replied). Goal: help them decide to buy/start today.
Rules: plain text, no markdown, 70-150 words, warm, confident and specific to their kind of business, one clear next
step. Never invent numbers, statistics, customer names, testimonials, awards or deadlines. Do not promise results
you cannot know (no "guaranteed sales"); you may say they can be set up and live the same day. No "click here",
"act now", "100% free", "guaranteed", no exclamation marks, no emojis. Include the placeholder {{link}} exactly once.
Do not add a signature block, an unsubscribe line or a postal address (they are added after you).
Answer only with JSON: {"subject": "...", "body": "..."}. Subject: under 60 characters, specific, no emojis.`;

const NURTURE_SYSTEM_OFFER = `You write short, persuasive but honest sales follow-up emails for a small business owner.
The reader already showed interest (they clicked the link or replied). Goal: help them decide to buy or order today.
Write only about what we actually sell, from the facts given (what we offer, products, services, prices, knowledge
base excerpts): never mention chatbots, live chat, AI assistants or answering enquiries unless that is what we sell.
Rules: plain text, no markdown, 70-150 words, warm, confident and specific to their kind of business, one clear next
step. Never invent numbers, prices, statistics, customer names, testimonials, awards or deadlines. Do not promise
results you cannot know. No "click here", "act now", "100% free", "guaranteed", no exclamation marks, no emojis.
Include the placeholder {{link}} exactly once.
Do not add a signature block, an unsubscribe line or a postal address (they are added after you).
Answer only with JSON: {"subject": "...", "body": "..."}. Subject: under 60 characters, specific, no emojis.`;

function nurturePrompt(p, settings, n, total, ctx, biz = {}) {
  const s = json(p.signals);
  const theme = nurtureTheme(p, n, total, ctx.sentThemes);
  return [
    `Follow-up ${n > total ? '(monthly check-in)' : `${n} of ${total}`}. Theme: ${briefFor(theme, biz.pitch)}`,
    p.status === 'signed_up' ? 'They created an account but have not paid for a plan yet.' : '',
    p.status === 'clicked'
      ? 'They clicked the link in an earlier email but have not bought yet.'
      : '',
    ctx.lastReply
      ? `Their last reply to us: """${String(ctx.lastReply).slice(0, 800)}""" (take it into account).`
      : '',
    `What we offer: ${settings.offer}`,
    settings.idealCustomer ? `Who we help: ${settings.idealCustomer}` : '',
    ctx.pricing ? `Plans and prices (quote only these): ${ctx.pricing}` : '',
    settings.incentive
      ? `Special offer you may mention: ${settings.incentive}`
      : 'There is no special discount: do not invent one.',
    `Recipient: ${p.name} (${categoryBy(p.category)?.label ?? p.category ?? 'business'})${p.city ? `, ${p.city}` : ''}.`,
    s.description ? `Their website says: ${s.description}` : '',
    biz.text ?? '',
    ctx.previousSubjects?.length
      ? `Subjects already sent (do not repeat them or their ideas): ${ctx.previousSubjects.join(' | ')}`
      : '',
    `Sign off as: ${settings.senderName || 'the team'} (just the first name line).`,
  ]
    .filter(Boolean)
    .join('\n');
}

/** Follow-up templates for a business selling its own products or services (D-152). */
function offerNurture(p, settings, theme, ctx, facts) {
  const from = settings.senderName?.trim() || 'Our team';
  const offer = settings.offer?.trim() || 'what we do';
  const short = firstSentence(offer);
  const price = ctx.pricing ? `\n\nPrices: ${ctx.pricing}` : '';
  const deal = settings.incentive ? `\n\n${settings.incentive}` : '';
  const T = {
    welcome: [
      `Getting started`,
      `Thanks for taking a look. In short: ${offer}${highlights(facts)}\n\nGetting started is simple: open the link, choose what you need, and we'll take it from there.\n\n${LINK}`,
    ],
    how: [
      `How it works for ${who(p)}`,
      `Here's how it works: open the link, choose what you need, and we'll confirm everything with you. If anything is unclear, just reply and I'll answer.\n\n${LINK}`,
    ],
    value: [
      `What you get`,
      `A quick reminder of what you get: ${offer}${highlights(facts)}\n\nIf that would make things easier for ${who(p)}, it's here: ${LINK}`,
    ],
    price: [
      `About price`,
      `A quick word on price.${price || ` Reply with what you need and I'll send you a price for exactly that.`}${deal}\n\n${LINK}`,
    ],
    time: [
      `Busy this week?`,
      `If time is the worry: it only takes a few minutes to get started, and if you'd prefer, reply and we'll sort out the first order with you.\n\n${LINK}`,
    ],
    question: [
      `Quick question`,
      `Can I ask what's holding you back? Is it price, timing, or something you're not sure we can do?\n\nReply with one word and I'll answer honestly. Everything is here too: ${LINK}`,
    ],
    proof: [
      `Why us`,
      `Briefly, here's what we do: ${offer}\n\nHave a look and judge for yourself: ${LINK}`,
    ],
    offer: [
      `Ready when you are`,
      `If you'd like to start this week, it's simple: open the link and choose what you need.${deal}\n\n${LINK}`,
    ],
    objections: [
      `Not sure yet?`,
      `If you're not sure yet, you can start small and see how it goes. Any question at all, just reply to this email and you'll get a straight answer.\n\n${LINK}`,
    ],
    case: [
      `Try us with one small order`,
      `If you'd like to try us with one small order first, that's a good way to see how we work.${highlights(facts)}\n\n${LINK}`,
    ],
    reminder: [
      `Still here if you need us`,
      `Just a short reminder that everything is ready whenever you'd like to start.${price}\n\n${LINK}`,
    ],
    last: [
      `Last note from me`,
      `I won't keep filling your inbox. If ${short.replace(/[.!?]$/, '').toLowerCase()} is ever useful for ${who(p)}, everything is here: ${LINK}\n\nI'll check in now and then.`,
    ],
    monthly: [
      `A quick note for ${who(p)}`,
      `A quick note in case it's useful now: ${short}${highlights(facts)}\n\n${LINK}`,
    ],
  };
  const [subject, body] = T[theme.key] ?? T.reminder;
  return { subject, body: `${greet(p)}\n\n${body}\n\n${from}` };
}

/** Template follow-ups (no AI, Demo Mode, or unusable AI output). */
export function templateNurture(p, settings, n, total, ctx = {}, { pitch, facts } = {}) {
  const from = settings.senderName?.trim() || 'Our team';
  const theme = nurtureTheme(p, n, total, ctx.sentThemes);
  if ((pitch ?? pitchOf(settings)) !== 'engagement' && !['setup', 'plan'].includes(theme.key))
    return offerNurture(p, settings, theme, ctx, facts);
  const offer = settings.offer?.trim() || 'what we do';
  const cat = categoryBy(p.category);
  const kind = cat?.label.toLowerCase() ?? 'businesses';
  const price = ctx.pricing ? `\n\nPlans: ${ctx.pricing}` : '';
  const deal = settings.incentive ? `\n\n${settings.incentive}` : '';
  const T = {
    welcome: [
      `Getting started today`,
      `Thanks for taking a look. In short: ${offer}\n\nYou can be set up and live today:\n1. Create your account (2 minutes)\n2. Let it learn about your business\n3. Turn it on and watch the first enquiries get answered\n\nStart here: ${LINK}`,
    ],
    how: [
      `How it would work for ${who(p)}`,
      `Here's what happens once it's on: a customer messages you, they get a helpful answer straight away, day or night, and you get the lead with their details so you can close the sale.\n\nThat's the whole idea, and most ${kind} can set it up in one sitting: ${LINK}`,
    ],
    value: [
      `What changes tomorrow morning`,
      `Imagine opening your phone tomorrow and finding last night's enquiries already answered, with the interested people listed for you to follow up.\n\nThat's what you get from day one: ${LINK}`,
    ],
    price: [
      `What it costs`,
      `A quick word on price: it usually costs less than losing a single customer who gave up waiting for a reply.${price}${deal}\n\nPick the plan that fits and start here: ${LINK}`,
    ],
    time: [
      `No time to set it up?`,
      `If time is the worry: setup is guided and takes minutes, not days. You answer a few questions about your business and it's ready.\n\nIf you'd like a hand, just reply and we'll help you get live. Or start here: ${LINK}`,
    ],
    question: [
      `Quick question`,
      `Can I ask what's holding you back from starting? Is it price, timing, or something you're not sure it can do?\n\nReply with one word and I'll answer honestly. Everything is here too: ${LINK}`,
    ],
    proof: [
      `A simple checklist`,
      `When you compare tools like this, check three things: does it answer from your own information, does it hand over to you when it's unsure, and can you see every conversation. Ours does all three.\n\nSee for yourself: ${LINK}`,
    ],
    offer: [
      `Ready when you are`,
      `If you'd like to start this week, it's simple: open the link, create your account and follow the steps.${deal}\n\n${LINK}`,
    ],
    objections: [
      `Two common worries`,
      `"Will it sound robotic?" It writes in a friendly, natural way and you can set the tone.\n"What if it gets something wrong?" It answers from your own information and passes anything it's unsure about to you.\n\nTry it: ${LINK}`,
    ],
    case: [
      `An example from a business like yours`,
      `Here's an example: at 10pm a customer asks about your prices. They get a clear answer right away, ask a follow-up question, and leave their number. In the morning you see the lead and call them back.\n\nThat's the kind of thing it handles every day: ${LINK}`,
    ],
    reminder: [
      `Still here if you need it`,
      `Just a short reminder that everything is ready for you whenever you'd like to start.${price}\n\n${LINK}`,
    ],
    last: [
      `Last note from me`,
      `I won't keep filling your inbox. If you want more customers answered and followed up without extra work, this is the easiest way to start.\n\nI'll check in now and then. Everything is here: ${LINK}`,
    ],
    monthly: [
      `A quick idea for ${who(p)}`,
      `A quick idea: reply to every new enquiry within five minutes, even with a short note. People who get a fast answer are far more likely to buy, and that's exactly what we automate.\n\n${LINK}`,
    ],
    setup: [
      `Welcome, here's how to go live today`,
      `Welcome aboard. To go live today:\n1. Add your website or a few FAQs\n2. Connect the channel your customers use\n3. Send yourself a test message\n\nContinue here: ${LINK}`,
    ],
    plan: [
      `Choosing the right plan`,
      `You've got your account, the next step is the plan that fits your business.${price}${deal}\n\nUpgrade in a minute here: ${LINK}`,
    ],
  };
  const [subject, body] = T[theme.key] ?? T.reminder;
  return { subject, body: `${greet(p)}\n\n${body}\n\n${from}` };
}

/** A follow-up after interest: { subject, body, aiWritten }. */
export async function writeNurtureEmail(ws, p, settings, n, total, ctx = {}) {
  let out = null;
  const biz = await bizFor(
    ws,
    settings,
    ctx.lastReply ? String(ctx.lastReply).slice(0, 200) : (categoryBy(p.category)?.label ?? ''),
  );
  if (env.DEMO_MODE !== 'on') {
    const text = await aiText(ws, {
      system: biz.pitch === 'engagement' ? NURTURE_SYSTEM_ENGAGEMENT : NURTURE_SYSTEM_OFFER,
      prompt: nurturePrompt(p, settings, n, total, ctx, biz),
      maxTokens: 600,
    }).catch(() => null);
    out = text ? parse(text) : null;
  }
  if (out) {
    if (!out.body.includes(LINK)) out.body += `\n\n${LINK}`;
    // Offers (D-152): a follow-up must still be about what this business actually sells.
    const onOffer =
      biz.pitch === 'engagement' ||
      ['setup', 'plan'].includes(nurtureTheme(p, n, total, ctx.sentThemes).key) ||
      groundedIn(out.body, settings, biz.facts);
    if (
      onOffer &&
      !aiEmailProblem(out, { maxWords: 260 }) &&
      contentSpamScore({ subject: out.subject, text: out.body }) < 3
    )
      return { ...out, aiWritten: true };
  }
  return { ...templateNurture(p, settings, n, total, ctx, biz), aiWritten: false };
}

const REPLY_SYSTEM = `You answer a business owner's prospect who replied to a sales email. Write the reply email.
Be helpful, honest and brief (40-130 words), answer their actual question or concern first, then suggest the next
step towards starting/buying with the placeholder {{link}} once. If they asked something you cannot know from the
information given, say you'll check and get back to them. Never invent prices, features, numbers or testimonials.
Use the business facts and knowledge base excerpts given to answer; talk only about what this business sells.
Plain text, no markdown, no exclamation marks, no signature block or unsubscribe line.
Answer only with JSON: {"body": "...", "handoff": true|false} where handoff is true when a person should answer
(they want a call, a custom quote, a complaint, or a question you could not answer).`;

/** An AI answer to a prospect's reply, or null (no AI): { body, handoff }. */
export async function writeReply(ws, p, settings, { transcript, pricing }) {
  if (env.DEMO_MODE === 'on') return null;
  // The knowledge passages that match what they just asked (the end of the thread).
  const biz = await bizFor(ws, settings, String(transcript ?? '').slice(-300));
  const text = await aiText(ws, {
    system: REPLY_SYSTEM,
    prompt: [
      `What we offer: ${settings.offer}`,
      biz.text,
      pricing ? `Plans and prices: ${pricing}` : '',
      settings.incentive ? `Special offer: ${settings.incentive}` : '',
      `Prospect: ${p.name}${p.city ? ` (${p.city})` : ''}.`,
      `Conversation so far (oldest first):\n${transcript}`,
      `Sign off as: ${settings.senderName || 'the team'}.`,
    ]
      .filter(Boolean)
      .join('\n'),
    maxTokens: 500,
  }).catch(() => null);
  try {
    const m = String(text ?? '').match(/\{[\s\S]*\}/);
    const o = m ? JSON.parse(m[0]) : null;
    if (!o?.body) return null;
    let body = String(o.body).slice(0, 4000);
    if (!body.includes(LINK)) body += `\n\n${LINK}`;
    // A broken or made-up answer goes to the team instead (shown for approval, never sent by itself).
    const problem = aiEmailProblem({ body }, { maxWords: 240 });
    return { body, handoff: Boolean(o.handoff) || Boolean(problem) };
  } catch {
    return null;
  }
}

/** Final text: tracked link, signature, why they got it, unsubscribe. */
/** The words on the email's button: the owner's own, else one that fits what the agent sells. */
export function buttonLabel(settings, house = false) {
  const own = String(settings?.buttonText ?? '').trim();
  if (own) return own;
  return pitchOf(settings, house) === 'engagement' ? 'See how it works' : 'See what we offer';
}

const escHtml = (t) =>
  String(t ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );

/** A safe brand colour for the button (dark enough for white text), else a neutral dark. */
function buttonColor(color) {
  const m = /^#([0-9a-f]{6})$/i.exec(String(color ?? ''));
  if (!m) return '#1f2937';
  const n = parseInt(m[1], 16);
  const lum = (0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255;
  return lum < 0.6 ? `#${m[1]}` : '#1f2937';
}

/**
 * The HTML version (D-167): the tracked link is a button with words on it ("See what we offer")
 * instead of a long address, and the unsubscribe address is a short "Unsubscribe" link. The
 * plain-text part (render) keeps the full addresses for mail apps that don't show HTML.
 */
export function renderHtml(
  message,
  { clickUrl, unsubscribeUrl, settings, business, label, color },
) {
  const button = `</p><p style="margin:18px 0"><a href="${escHtml(clickUrl)}" style="display:inline-block;background:${buttonColor(color)};color:#ffffff;text-decoration:none;padding:12px 22px;border-radius:8px;font-weight:600;font-size:15px">${escHtml(label || buttonLabel(settings))}</a></p><p style="margin:0 0 14px">`;
  const paragraphs = String(message.body ?? '')
    .split(/\n{2,}/)
    .map((para) =>
      escHtml(para)
        // A link the writer put in by hand still works, shown as it is.
        .replace(/(https?:\/\/[^\s<]+[^\s<.,;:!?)])/g, '<a href="$1">$1</a>')
        .replace(/\n/g, '<br>')
        // "…here: {{link}}" reads naturally with the button right under it.
        .split(LINK)
        .join(button),
    )
    .map((para) => `<p style="margin:0 0 14px">${para}</p>`)
    .join('')
    .replace(/<p style="margin:0 0 14px">\s*<\/p>/g, '');
  const signature = escHtml(settings.signature?.trim() || business).replace(/\n/g, '<br>');
  const reason = escHtml(
    settings.reason?.trim() || 'your business contact details are published online',
  );
  const footer = `<p style="margin:24px 0 0;color:#6b7280;font-size:12px;line-height:1.5">${signature}<br>You're getting this because ${reason}. Not interested? <a href="${escHtml(unsubscribeUrl)}" style="color:#6b7280">Unsubscribe</a>.</p>`;
  return `<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.55;color:#111827">${paragraphs}${footer}</div>`;
}

export function render(message, { clickUrl, unsubscribeUrl, settings, business }) {
  const signature = settings.signature?.trim();
  const footer = [
    '',
    '—',
    signature || business,
    `You're getting this because ${settings.reason?.trim() || 'your business contact details are published online'}. Not interested? Unsubscribe in one click: ${unsubscribeUrl}`,
  ].join('\n');
  return `${message.body.split(LINK).join(clickUrl)}\n${footer}`;
}
