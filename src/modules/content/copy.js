/**
 * Copy generator: captions, hashtags, ad copy, product descriptions, promo
 * messages and blog drafts in the business's tone, in English, Nigerian Pidgin,
 * Yoruba, Hausa, Igbo, French or Spanish. Uses the workspace's chat model;
 * Demo Mode writes from simple templates so the studio is usable without a key.
 */
import { db } from '../../db/knex.js';
import { AppError } from '../../lib/errors.js';
import { newPublicId } from '../../lib/ids.js';
import { getSetting } from '../platform/settings.service.js';
import { resolveChat } from '../ai/resolve.js';
import { recordUsage, chatCostMicros } from '../ai/metering.js';
import { brandKit } from './brandkit.js';
import { checkPrompt } from './safety.js';

export const LANGUAGES = {
  en: 'English',
  pcm: 'Nigerian Pidgin',
  yo: 'Yoruba',
  ha: 'Hausa',
  ig: 'Igbo',
  fr: 'French',
  es: 'Spanish',
};
export const COPY_KINDS = {
  caption: {
    label: 'Social caption',
    brief: 'a social media caption (2–4 short lines, 1–2 emojis, a call to action)',
  },
  hashtags: {
    label: 'Hashtags',
    brief: '12 relevant hashtags, mixing broad and local/niche ones, on one line',
  },
  ad_copy: {
    label: 'Ad copy',
    brief:
      'ad copy with a headline (max 40 characters), primary text (max 125 characters) and a call to action',
  },
  product_description: {
    label: 'Product description',
    brief: 'a product description: one punchy sentence, then 3 short benefit bullets',
  },
  promo_message: {
    label: 'Promo message (SMS/WhatsApp)',
    brief:
      'a promotional SMS/WhatsApp message under 300 characters with a clear offer and call to action',
  },
  blog_draft: {
    label: 'Blog post draft',
    brief:
      'a blog post draft with a title, a short intro, 3 sections with subheadings, and a closing call to action (about 400 words, markdown)',
  },
};

// Demo Mode phrase banks (short, natural, per language).
const BANK = {
  en: {
    hi: 'New at',
    cta: 'Order now',
    send: 'Send us a message',
    today: 'today',
    love: 'You’ll love it',
  },
  pcm: {
    hi: 'Wetin dey sup for',
    cta: 'Order sharp sharp',
    send: 'Holla us for DM',
    today: 'today today',
    love: 'E go sweet you well well',
  },
  yo: {
    hi: 'Tuntun ni',
    cta: 'Ra bayi',
    send: 'Kan si wa',
    today: 'loni',
    love: 'Iwọ yoo fẹran rẹ',
  },
  ha: {
    hi: 'Sabon abu a',
    cta: 'Yi oda yanzu',
    send: 'Aiko mana da saƙo',
    today: 'yau',
    love: 'Za ku so shi',
  },
  ig: {
    hi: 'Ihe ọhụrụ na',
    cta: 'Zụta ugbu a',
    send: 'Zitere anyị ozi',
    today: 'taa',
    love: 'Ị ga-amasị ya',
  },
  fr: {
    hi: 'Nouveau chez',
    cta: 'Commandez maintenant',
    send: 'Écrivez-nous',
    today: 'aujourd’hui',
    love: 'Vous allez adorer',
  },
  es: {
    hi: 'Novedad en',
    cta: 'Pide ahora',
    send: 'Escríbenos',
    today: 'hoy',
    love: 'Te va a encantar',
  },
};

export function templateCopy({ kind, language, topic, ws }) {
  const b = BANK[language] ?? BANK.en;
  const tag = (s) => `#${String(s).replace(/[^\p{L}\p{N}]+/gu, '')}`;
  const words = String(topic)
    .split(/\s+/)
    .filter((w) => w.length > 3)
    .slice(0, 4);
  switch (kind) {
    case 'hashtags':
      return [
        ws.name,
        ...words,
        'SmallBusiness',
        'ShopLocal',
        'NewArrivals',
        'Deals',
        'SupportLocal',
        'Weekend',
        'Trending',
      ]
        .slice(0, 12)
        .map(tag)
        .join(' ');
    case 'ad_copy':
      return `Headline: ${String(topic).slice(0, 38)}\nPrimary text: ${b.love}! ${topic} at ${ws.name}, ${b.today}.\nCall to action: ${b.cta}`;
    case 'product_description':
      return `${topic}: ${b.love}.\n• Quality you can see\n• Great value at ${ws.name}\n• ${b.send} to order`;
    case 'promo_message':
      return `${b.hi} ${ws.name}: ${topic}! ${b.cta} ${b.today}. ${b.send}.`;
    case 'blog_draft':
      return `# ${topic}\n\n${b.love}. Here’s what to know from ${ws.name}.\n\n## Why it matters\n…\n\n## How it works\n…\n\n## Getting started\n…\n\n${b.send} — ${b.cta}!`;
    default:
      return `✨ ${b.hi} ${ws.name}: ${topic}!\n${b.love}. ${b.cta} ${b.today} 👇\n${b.send}.`;
  }
}

export async function generateCopy(ws, user, { kind, language = 'en', topic, n = 1 }) {
  if (!COPY_KINDS[kind]) throw new AppError('VALIDATION_FAILED', 'Unknown copy type', 422);
  await checkPrompt(ws, user, 'copy', topic);
  const kit = brandKit(ws);
  const ai = await getSetting('ai');
  const bot = await db('bots')
    .where({ workspace_id: ws.id })
    .whereNull('deleted_at')
    .orderBy('id')
    .first();
  const resolved = await resolveChat(ws, {
    provider: bot?.provider ?? ai.defaults.provider,
    model: bot?.model ?? ai.defaults.model,
  });
  const outputs = [];
  for (let i = 0; i < n; i++) {
    let text;
    if (resolved.keySource === 'mock')
      text = templateCopy({ kind, language, topic: i ? `${topic} (${i + 1})` : topic, ws });
    else {
      const out = await resolved.driver.chat({
        model: resolved.model,
        system: `You are a copywriter for ${ws.name}. Tone: ${kit.tone}.${kit.tagline ? ` Tagline: ${kit.tagline}.` : ''} Write ${COPY_KINDS[kind].brief} in ${LANGUAGES[language]}. Use natural, everyday ${LANGUAGES[language]} as people in the business's market speak it. Never invent prices, discounts or claims that aren't in the brief. Output only the copy.${n > 1 ? ` Write a fresh alternative (#${i + 1}).` : ''}`,
        messages: [{ role: 'user', content: String(topic).slice(0, 2000) }],
        maxTokens: kind === 'blog_draft' ? 1500 : 400,
      });
      text = String(out.text ?? '').trim();
      const u = out.usage ?? {};
      await recordUsage({
        workspaceId: ws.id,
        botId: bot?.id ?? null,
        kind: 'chat',
        provider: resolved.provider,
        model: resolved.model,
        input: u.input ?? 0,
        output: u.output ?? 0,
        costMicros: chatCostMicros(ai, resolved.model, u.input ?? 0, u.output ?? 0),
        keySource: resolved.keySource,
      });
    }
    const publicId = newPublicId();
    await db('content_items').insert({
      public_id: publicId,
      workspace_id: ws.id,
      kind: 'copy',
      prompt: String(topic).slice(0, 4000),
      preset: kind,
      language,
      body: text.slice(0, 20000),
      provider: resolved.keySource === 'mock' ? 'demo' : resolved.provider,
      model: resolved.model,
      created_by: user?.id ?? null,
    });
    outputs.push(await db('content_items').where({ public_id: publicId }).first());
  }
  return outputs;
}
