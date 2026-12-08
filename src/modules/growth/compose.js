/**
 * Writes the Growth Agent's emails: short, plain-text, one link, about the prospect's own business.
 * The AI writes them when the workspace has AI available; otherwise (Demo Mode, no key) well-tested
 * templates fill in. Every email ends with who is writing, why, and a one-click unsubscribe.
 */
import { env } from '../../config/env.js';
import { aiText } from '../toolkit/ai.js';
import { contentSpamScore } from '../email/sanitize.js';
import { categoryBy } from './catalog.js';

export const LINK = '{{link}}';

const json = (v) => (typeof v === 'string' ? JSON.parse(v) : (v ?? {}));
const manual = (p) => p.source === 'manual';
const who = (p) => (manual(p) && !json(p.signals).named ? 'you' : p.name);
// Contacts the user added are people (maybe without a business name): greet them, not a "team".
const greet = (p) =>
  manual(p) ? (json(p.signals).named ? `Hi ${p.name},` : 'Hi there,') : `Hi ${p.name} team,`;

function observation(p) {
  const s = json(p.signals);
  if (manual(p) && !p.website)
    return `I wanted to reach out personally and ask how you currently handle customer enquiries`;
  const cat = categoryBy(p.category);
  if (s.hasChat === false)
    return `I had a look at your website and noticed there's no quick way for customers to chat with you or get an answer outside opening hours`;
  if (s.hasBooking === false && ['clinic', 'salon', 'gym', 'hotel'].includes(p.category))
    return `I had a look at your website and noticed customers can't book online yet`;
  return `I came across ${p.name}${p.city ? ` in ${p.city}` : ''} and wanted to ask how you currently handle ${cat?.pitch ?? 'customer enquiries'}`;
}

/** Template emails, used without AI and as the fallback when AI output is unusable. */
export function templateEmail(p, settings, step) {
  const offer =
    settings.offer?.trim() || 'We help businesses answer every customer enquiry quickly.';
  const from = settings.senderName?.trim() || 'Our team';
  const cat = categoryBy(p.category);
  const bodies = {
    1: {
      subject: `Quick question for ${who(p)}`,
      body: `${greet(p)}\n\n${observation(p)}.\n\n${offer}\n\nWould it be useful for ${who(p)}? You can see how it works here: ${LINK}\n\nBest regards,\n${from}`,
    },
    2: {
      subject: `Re: Quick question for ${who(p)}`,
      body: `${greet(p)}\n\nJust following up on my note from a few days ago. Most ${cat?.label.toLowerCase() ?? 'businesses'} we speak to lose enquiries about ${cat?.pitch ?? 'their services'} simply because nobody is free to reply in time.\n\nHappy to show you in five minutes how we fix that: ${LINK}\n\n${from}`,
    },
    3: {
      subject: `Re: Quick question for ${who(p)}`,
      body: `${greet(p)}\n\nOne idea you could use either way: reply to every new enquiry within five minutes, even with a short "we'll get back to you today". Customers who get a fast answer are far more likely to buy.\n\nIf you'd like that to happen automatically, here's how: ${LINK}\n\n${from}`,
    },
    4: {
      subject: `Re: Quick question for ${who(p)}`,
      body: `${greet(p)}\n\nI haven't heard back, so I'll assume the timing isn't right and won't write again.\n\nIf things change, everything is here: ${LINK}\n\nAll the best,\n${from}`,
    },
  };
  return bodies[step] ?? bodies[4];
}

const SYSTEM = `You write short, honest B2B emails for a small business owner reaching out to another business.
Rules: plain text, no markdown, 60-120 words, warm and specific, one clear question, no hype, no exclamation marks,
never use the phrases "click here", "act now", "100% free", "guaranteed". Mention one real detail about the
recipient's business. Include the placeholder {{link}} exactly once where the reader can learn more.
Do not add a signature, an unsubscribe line or a postal address (they are added after you).
Answer only with JSON: {"subject": "...", "body": "..."}. Subject: under 60 characters, lower-key, no emojis.`;

function prompt(p, settings, step, previous) {
  const s = json(p.signals);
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
    s.title ? `Their website title: ${s.title}` : '',
    s.description ? `Their website says: ${s.description}` : '',
    `Their site has a chat widget: ${s.hasChat ? 'yes' : 'no'}. Online booking: ${s.hasBooking ? 'yes' : 'no'}.`,
    p.fit_reason ? `Why they might need us: ${p.fit_reason}` : '',
    previous ? `Previous email subject: ${previous.subject}` : '',
    `Sign off as: ${settings.senderName || 'the team'} (just the first name line, no signature block).`,
  ]
    .filter(Boolean)
    .join('\n');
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
export async function writeEmail(ws, p, settings, step, previous = null) {
  let out = null;
  if (env.DEMO_MODE !== 'on') {
    const text = await aiText(ws, {
      system: SYSTEM,
      prompt: prompt(p, settings, step, previous),
      maxTokens: 500,
    }).catch(() => null);
    out = text ? parse(text) : null;
  }
  if (out) {
    if (!out.body.includes(LINK)) out.body += `\n\nMore here: ${LINK}`;
    if (step > 1 && previous && !/^re:/i.test(out.subject)) out.subject = `Re: ${previous.subject}`;
    if (contentSpamScore({ subject: out.subject, text: out.body }) < 3)
      return { ...out, aiWritten: true };
  }
  return { ...templateEmail(p, settings, step), aiWritten: false };
}

/** Final text: tracked link, signature, why they got it, unsubscribe. */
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
