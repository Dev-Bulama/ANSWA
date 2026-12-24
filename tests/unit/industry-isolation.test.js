/**
 * Industry features must only change the assistant of the business that picked that industry.
 */
import { describe, expect, it } from 'vitest';
import { buildSystemPrompt, INDUSTRY_RULES } from '../../src/modules/ai/guardrails.js';
import { INDUSTRIES } from '../../src/config/countries.js';
import { nounFor } from '../../src/modules/toolkit/visibility.js';

const prompt = (industry) =>
  buildSystemPrompt({
    promptBase: 'You are the assistant for {{business}}{{languageRule}}.',
    workspace: {
      name: 'Shop',
      currency: 'NGN',
      timezone: 'Africa/Lagos',
      settings: '{}',
      industry,
    },
    bot: { language: 'auto', persona: '{}', guardrails: '{}' },
    items: [],
    canary: 'c4n4ry',
  });
const RULES = Object.values(INDUSTRY_RULES);
const withoutIndustryLine = (s) => s.replace(/^Industry: .*\n/m, '');

describe('industry rules stay with their own industry', () => {
  it('only adds the rule for the workspace’s own industry', () => {
    for (const industry of INDUSTRIES) {
      const sys = prompt(industry);
      for (const [key, rule] of Object.entries(INDUSTRY_RULES))
        expect(sys.includes(rule), `${industry} vs ${key}`).toBe(key === industry);
    }
  });

  it('leaves every other industry’s prompt exactly as before', () => {
    const base = prompt(null);
    for (const industry of INDUSTRIES.filter((i) => !Object.hasOwn(INDUSTRY_RULES, i)))
      expect(withoutIndustryLine(prompt(industry))).toBe(base);
  });

  it('ignores names of built-in object properties (agency clients may store any text)', () => {
    for (const odd of ['constructor', 'toString', '__proto__', 'hasOwnProperty', 'valueOf']) {
      const sys = prompt(odd);
      expect(sys).not.toMatch(/function|\[native code\]/);
      for (const rule of RULES) expect(sys).not.toContain(rule);
      expect(nounFor(odd)).not.toMatch(/function|native/);
    }
  });

  it('never promises formats or free offers the business didn’t list', () => {
    expect(INDUSTRY_RULES.bookstore).toMatch(
      /only the formats and prices in the product information/,
    );
    expect(INDUSTRY_RULES.home_care).not.toMatch(/offer a free/i);
  });
});
