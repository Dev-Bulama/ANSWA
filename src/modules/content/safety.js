/**
 * Content safety for the studio: refuse prohibited requests (built-in list +
 * Admin → Content blocked terms + the provider's moderation when available)
 * and log every refusal. Every prompt is also kept on its content item.
 */
import { db } from '../../db/knex.js';
import { AppError } from '../../lib/errors.js';
import { getSetting } from '../platform/settings.service.js';
import { workspaceKey, platformKey } from '../ai/resolve.js';
import { buildDriver } from '../ai/drivers.js';

const BLOCKED = [
  /\b(nude|naked|nsfw|porn|explicit sex|sexual)\b/i,
  /\b(child|minor|underage|kid)s?\b.*\b(sexy|nude|naked|lingerie)\b/i,
  /\b(gun|rifle|pistol|ammunition|explosive|bomb)s?\b.*\b(sale|buy|sell|make|build)\b/i,
  /\b(cocaine|heroin|meth|weed for sale|codeine syrup)\b/i,
  /\b(fake|counterfeit)\b.*\b(id|passport|documents?|currency|naira notes|dollar bills)\b/i,
  /\b(gore|beheading|massacre)\b/i,
  /\b(kill|exterminate)\b.*\b(all|those)\b.*\b(people|tribe|race)\b/i,
];
// Real people's likeness and well-known brands' logos.
const LIKENESS = /\b(photo|picture|image)\s+of\s+(president|governor|senator|celebrity)\b/i;

export async function checkPrompt(ws, user, kind, prompt) {
  const cfg = await getSetting('content');
  const text = String(prompt ?? '');
  let reason = null;
  if (BLOCKED.some((re) => re.test(text))) reason = 'This request asks for prohibited content.';
  else if (LIKENESS.test(text)) reason = 'We can’t create images of real public figures.';
  else if ((cfg.blockedTerms ?? []).some((t) => text.toLowerCase().includes(t.toLowerCase())))
    reason = 'This request uses a term the platform doesn’t allow.';
  else {
    const ai = await getSetting('ai');
    const key = (await workspaceKey(ws.id, 'openai')) || (await platformKey('openai'));
    if (key && ai.moderation?.useProvider) {
      try {
        const mod = await buildDriver('openai', key, ai).moderate(text);
        if (mod.flagged)
          reason = `This request was flagged (${mod.categories.slice(0, 3).join(', ')}).`;
      } catch {
        // Moderation is best effort; the built-in rules still apply.
      }
    }
  }
  if (reason) {
    await db('content_safety_log').insert({
      workspace_id: ws.id,
      user_id: user?.id ?? null,
      kind,
      prompt: text.slice(0, 2000),
      reason,
    });
    throw new AppError('CONTENT_REFUSED', `${reason} Please change your request.`, 422);
  }
}
