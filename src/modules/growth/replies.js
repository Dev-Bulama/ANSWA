/**
 * What a prospect's reply means (D-183). Rules first (fast, predictable); when they only see an ordinary
 * reply and AI is available, the model is asked as well, so "we're sorted for now, try us after Easter"
 * is understood as "later" and not answered with a sales pitch.
 *
 * Intents: unsubscribe | not_interested | later (with a number of days) | referral (another address of
 * theirs) | interested (anything else: a question, a yes, a price request).
 */
import { env } from '../../config/env.js';
import { aiText } from '../toolkit/ai.js';
import { stripQuoted } from '../email/sanitize.js';

// Lines where the quoted original or our own footer starts (some mail apps quote without ">").
const QUOTE_START = [
  /^_{5,}\s*$/,
  /^-{2,}\s*(original message|forwarded message)?\s*-*$/i,
  /^—\s*$/,
  /^(from|sent|to|subject|date):\s/i,
  /^on .{4,200}(wrote|a écrit):?\s*$/i,
  /^sent from my /i,
  /you're getting this because/i,
  /unsubscribe in one click/i,
  /^>/,
];

/** Only the words they wrote: no quoted email, no signature separator, none of our footer. */
export function theirWords(text) {
  const lines = stripQuoted(text).split(/\r?\n/);
  const cut = lines.findIndex((l, i) => i > 0 && QUOTE_START.some((re) => re.test(l.trim())));
  return (cut > 0 ? lines.slice(0, cut) : lines).join('\n').trim().slice(0, 2000);
}

const UNSUBSCRIBE =
  /\b(unsubscribe|remove (me|us|my (email|address))|take (me|us) off|opt(ed)? out|stop (emailing|e-?mailing|sending|contacting|writing)|do not (email|contact|write)|don'?t (email|contact|write to) (me|us))\b/i;
const NOT_INTERESTED =
  /\b(not interested|no,? thanks?|no,? thank you|not for us|not a (good )?fit|we('re| are) (all )?(good|fine|sorted|covered|okay|ok)|(don'?t|do not) (need|want) (it|this|that|your|any)|already (have|use|using|work with|got) (a|an|one|our|someone|somebody)|we('ll| will) pass|pass on this)\b/i;
const LATER =
  /\b(not (right )?now|maybe later|later this year|(next|in a few|in two|in three|in \d+|in a couple of) (week|weeks|month|months|quarter|year)|after (the )?(holidays?|christmas|new year|easter|ramadan|sallah|festive season)|(reach|check|circle|get) (back|in)( with (me|us))? (in|next|after|later)|busy (now|at the moment|right now|this (week|month)))\b/i;
const REFERRAL =
  /\b(contact|reach( out to)?|e-?mail|speak (to|with)|talk to|write to|copied|cc'?d?|forward(ed|ing)?|in charge|handles?|responsible for|the right person|better person|look(s|ing)? after)\b/i;
const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const ONE_EMAIL = /^[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}$/i;

/** How long "later" means, in days (45 when they didn't say). */
export function laterDays(text) {
  const t = String(text).toLowerCase();
  const n = t.match(/\bin (\d+|a few|a couple of|two|three|four|six) (week|month)s?\b/);
  if (n) {
    const count =
      { 'a few': 3, 'a couple of': 2, two: 2, three: 3, four: 4, six: 6 }[n[1]] ?? Number(n[1]);
    return Math.min(365, Math.max(7, count * (n[2] === 'week' ? 7 : 30)));
  }
  if (/next week/.test(t)) return 7;
  if (/next month/.test(t)) return 30;
  if (/next quarter/.test(t)) return 90;
  if (/next year|later this year/.test(t)) return 180;
  if (/after (the )?(holidays?|christmas|new year|festive season)/.test(t)) return 30;
  return 45;
}

/**
 * Rules only. `from` is the address that replied (a referral is another address).
 * @returns {{ intent: string, days?: number, email?: string }}
 */
export function classifyReplyRules(text, from = null) {
  const said = String(text ?? '').trim();
  if (!said) return { intent: 'interested' };
  if (UNSUBSCRIBE.test(said)) return { intent: 'unsubscribe' };
  const other = (said.match(EMAIL) ?? [])
    .map((e) => e.toLowerCase())
    .find((e) => e !== String(from ?? '').toLowerCase());
  if (other && REFERRAL.test(said)) return { intent: 'referral', email: other };
  // "Not interested right now, try next year" is a later, not a no.
  const later = LATER.test(said);
  if (later && /\b(next|in \d+|in a few|in two|in three|after)\b/i.test(said))
    return { intent: 'later', days: laterDays(said) };
  if (NOT_INTERESTED.test(said)) return { intent: 'not_interested' };
  if (later) return { intent: 'later', days: laterDays(said) };
  return { intent: 'interested' };
}

const SYSTEM = `You read one reply to a sales email and say what the person means.
Answer only with JSON: {"intent": "...", "days": number|null, "email": string|null}
intent is one of:
- "interested": they asked a question, want details or a price, said yes, or anything else that invites an answer
- "not_interested": a clear no (we're fine, we already have one, not for us)
- "later": not now but maybe later (days = how many days until it makes sense to write again, 7-365)
- "referral": they point to another person or email address to contact (email = that address)
- "unsubscribe": they ask to stop receiving emails
When unsure, answer "interested".`;

/** Rules, then AI for replies the rules read as ordinary. Never throws. */
export async function classifyReply(ws, text, from = null) {
  const rules = classifyReplyRules(text, from);
  if (rules.intent !== 'interested' || env.DEMO_MODE === 'on' || !String(text ?? '').trim())
    return rules;
  try {
    const out = await aiText(ws, {
      system: SYSTEM,
      prompt: `Reply:\n${String(text).slice(0, 1500)}`,
      maxTokens: 80,
    });
    const m = String(out ?? '').match(/\{[\s\S]*\}/);
    const o = m ? JSON.parse(m[0]) : null;
    if (o?.intent === 'not_interested' || o?.intent === 'unsubscribe')
      // A model's "unsubscribe" stops the follow-ups but doesn't block the address: only their own words do.
      return { intent: 'not_interested', by: 'ai' };
    if (o?.intent === 'later')
      return {
        intent: 'later',
        days: Math.min(365, Math.max(7, Number(o.days) || laterDays(text))),
        by: 'ai',
      };
    if (o?.intent === 'referral' && typeof o.email === 'string' && ONE_EMAIL.test(o.email.trim())) {
      const email = o.email.toLowerCase().trim();
      // Only an address they actually wrote.
      if (String(text).toLowerCase().includes(email) && email !== String(from).toLowerCase())
        return { intent: 'referral', email, by: 'ai' };
    }
  } catch {
    // keep the rules' answer
  }
  return rules;
}
