import { describe, expect, it } from 'vitest';
import { consentProblem } from '../../src/modules/growth/service.js';
import { SETTING_DEFAULTS as DEFAULTS } from '../../src/config/defaults.js';

const cfg = DEFAULTS.growth;
const site = (emails) => JSON.stringify({ emails });

describe('cold email consent by country (D-194)', () => {
  it('Canada: an address the business publishes on its own website or domain is fine', () => {
    const base = { country: 'CA', domain: 'maplecare.ca', website: 'https://maplecare.ca' };
    expect(consentProblem({ ...base, email: 'hello@maplecare.ca' }, cfg)).toBeNull();
    expect(
      consentProblem(
        { ...base, email: 'owner.maple@gmail.com', signals: site(['owner.maple@gmail.com']) },
        cfg,
      ),
    ).toBeNull();
    expect(consentProblem({ ...base, email: 'someone@gmail.com' }, cfg)).toMatch(/publishes/);
    expect(consentProblem({ country: 'CA', email: 'x@gmail.com' }, cfg)).toMatch(/publishes/);
  });

  it('UK: companies on their own domain only, not sole traders or personal mailboxes', () => {
    const base = { country: 'GB', domain: 'acme.co.uk' };
    expect(
      consentProblem({ ...base, party: 'business', email: 'sales@acme.co.uk' }, cfg),
    ).toBeNull();
    expect(consentProblem({ ...base, party: 'individual', email: 'jo@acme.co.uk' }, cfg)).toMatch(
      /sole traders/,
    );
    expect(consentProblem({ ...base, email: 'acme@gmail.com' }, cfg)).toMatch(/own email domain/);
  });

  it('countries that need prior consent stay blocked; others are open', () => {
    expect(consentProblem({ country: 'DE', email: 'info@x.de', domain: 'x.de' }, cfg)).toMatch(
      /prior consent/,
    );
    expect(consentProblem({ country: 'NG', email: 'a@gmail.com' }, cfg)).toBeNull();
    expect(consentProblem({ country: 'US', email: 'a@b.com' }, cfg)).toBeNull();
  });

  it('an admin override wins: off means back to the consent list', () => {
    const c = { ...cfg, publishedCountries: { ...cfg.publishedCountries, CA: 'off' } };
    expect(consentProblem({ country: 'CA', email: 'hi@m.ca', domain: 'm.ca' }, c)).toMatch(
      /prior consent/,
    );
  });
});
