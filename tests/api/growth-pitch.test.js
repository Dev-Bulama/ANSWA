/** Growth Agent (D-152): emails are about what the business sells, from its own products and knowledge base. */
import { beforeAll, describe, expect, it } from 'vitest';
import { makeUser, db } from '../helpers/index.js';
import { newPublicId } from '../../src/lib/ids.js';
import { templateEmail, templateNurture } from '../../src/modules/growth/compose.js';
import { businessContext, clearBusinessCache, pitchOf } from '../../src/modules/growth/business.js';
import { scoreProspect } from '../../src/modules/growth/service.js';
import { contentSpamScore } from '../../src/modules/email/sanitize.js';

const UTILITY_OFFER =
  'One wallet for all your business utilities: instant prepaid electricity tokens, cooking gas delivery and airtime/data for any network.';
const CHATTY = /chat|9pm|enquir|picture this|answer(ed)? (straight|at night)|robotic/i;

const shop = {
  name: 'Old English Superstores',
  category: 'shop',
  city: 'Ikeja',
  source: 'osm',
  signals: { hasChat: false, hasBooking: false },
};

describe('growth agent pitch', () => {
  let owner;
  beforeAll(async () => {
    owner = await makeUser({ name: 'Nine Energy Owner' });
  });

  it('tells businesses that sell messaging from everyone else', () => {
    expect(pitchOf({ offer: 'An AI assistant that answers your customers.' })).toBe('engagement');
    expect(pitchOf({ offer: 'We build chatbots for WhatsApp.' })).toBe('engagement');
    expect(pitchOf({ offer: UTILITY_OFFER })).toBe('offer');
    expect(pitchOf({ offer: UTILITY_OFFER }, true)).toBe('engagement');
  });

  it('writes about the business’s own offer, not live chat', () => {
    const facts = {
      productNames: ['Prepaid electricity token', 'Cooking gas 12.5kg'],
      services: [],
    };
    for (const step of [1, 2, 3, 4]) {
      const m = templateEmail(shop, { offer: UTILITY_OFFER, senderName: 'Bayo' }, step, {
        pitch: 'offer',
        facts,
      });
      expect(m.body).not.toMatch(CHATTY);
      expect(m.body).toContain('{{link}}');
      expect(contentSpamScore({ subject: m.subject, text: m.body })).toBeLessThan(3);
    }
    const first = templateEmail(shop, { offer: UTILITY_OFFER }, 1, { pitch: 'offer', facts });
    expect(first.body).toContain(UTILITY_OFFER);
    expect(first.body).toContain('Prepaid electricity token and Cooking gas 12.5kg');
    // Without the pitch, the offer text decides.
    expect(templateEmail(shop, { offer: UTILITY_OFFER }, 1).body).not.toMatch(CHATTY);
    for (let n = 1; n <= 14; n++) {
      const m = templateNurture(
        { ...shop, status: 'clicked' },
        { offer: UTILITY_OFFER },
        n,
        12,
        {},
        { pitch: 'offer', facts },
      );
      expect(m.body, `follow-up ${n}`).not.toMatch(CHATTY);
    }
  });

  it('only counts missing live chat for businesses that sell it', () => {
    const agent = { settings: { categories: ['shop'] } };
    const p = { ...shop, website: 'https://oes.example', email: 'hi@oes.example' };
    expect(scoreProspect(p, agent, 'offer').reason).not.toMatch(/chat/);
    expect(scoreProspect(p, agent, 'engagement').reason).toMatch(/no live chat/);
  });

  it('gives the writer the business’s products and knowledge base', async () => {
    await db('products').insert({
      public_id: newPublicId(),
      workspace_id: owner.ws.id,
      name: 'Prepaid electricity token',
      slug: 'prepaid-electricity-token',
      price: 100000,
      currency: 'NGN',
      status: 'active',
    });
    const [botId] = await db('bots').insert({
      public_id: newPublicId(),
      workspace_id: owner.ws.id,
      name: 'Nine bot',
      slug: `nine-${Date.now()}`,
      provider: 'mock',
      model: 'mock',
    });
    await db('kb_qa_pairs').insert({
      public_id: newPublicId(),
      workspace_id: owner.ws.id,
      bot_id: botId,
      question: 'Do you deliver cooking gas?',
      answer: 'Yes, we deliver 12.5kg cooking gas cylinders anywhere in Ikeja the same day.',
      status: 'active',
    });
    clearBusinessCache();
    const ws = await db('workspaces').where({ id: owner.ws.id }).first();
    const biz = await businessContext(ws, { offer: UTILITY_OFFER }, 'cooking gas delivery');
    expect(biz.pitch).toBe('offer');
    expect(biz.text).toMatch(/Prepaid electricity token \(₦\s?1,000/);
    expect(biz.text).toContain('cooking gas cylinders anywhere in Ikeja');
  });
});
