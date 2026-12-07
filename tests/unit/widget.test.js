import { describe, expect, it } from 'vitest';
import {
  hostAllowed,
  isOpen,
  mergeWidget,
  widgetConfig,
  widgetSchema,
  DEFAULT_WIDGET,
} from '../../src/modules/widget/config.js';
import { signVisitorToken, verifyVisitorToken } from '../../src/modules/widget/token.js';
import {
  profileFromHtml,
  heuristicSuggestions,
  normalizeSiteUrl,
} from '../../src/modules/onboarding/learn.js';
import { md, stripCitations } from '../../widget/src/md.ts';

describe('widget config', () => {
  it('merges stored config over defaults, nested objects included', () => {
    const c = widgetConfig({
      widget: JSON.stringify({
        color: '#111111',
        preChat: { enabled: true },
        businessHours: { days: { sat: [] } },
      }),
    });
    expect(c.color).toBe('#111111');
    expect(c.preChat).toMatchObject({ enabled: true, email: true });
    expect(c.businessHours.days.mon).toEqual(DEFAULT_WIDGET.businessHours.days.mon);
    const m = mergeWidget(
      { widget: null },
      { quickReplies: ['A'], businessHours: { enabled: true } },
    );
    expect(m.quickReplies).toEqual(['A']);
    expect(m.businessHours.enabled).toBe(true);
    expect(m.businessHours.offlineMessage).toBeTruthy();
  });

  it('validates and normalises input', () => {
    expect(
      widgetSchema.parse({ allowedDomains: ['https://Shop.Example.com/path'] }).allowedDomains,
    ).toEqual(['shop.example.com']);
    expect(widgetSchema.safeParse({ allowedDomains: ['not a domain'] }).success).toBe(false);
    expect(widgetSchema.safeParse({ color: '#abc' }).success).toBe(false);
    expect(
      widgetSchema.safeParse({ businessHours: { days: { mon: [['25:00', '17:00']] } } }).success,
    ).toBe(false);
    expect(widgetSchema.safeParse({ quickReplies: Array(7).fill('x') }).success).toBe(false);
  });

  it('matches hosts against the allow-list', () => {
    expect(hostAllowed('anything.example', [])).toBe(true);
    expect(hostAllowed('shop.example.com', ['example.com'])).toBe(false);
    expect(hostAllowed('www.example.com', ['example.com'])).toBe(true);
    expect(hostAllowed('shop.example.com', ['*.example.com'])).toBe(true);
    expect(hostAllowed('example.com', ['*.example.com'])).toBe(true);
    expect(hostAllowed('evilexample.com', ['*.example.com'])).toBe(false);
  });

  it('knows business hours in the business timezone', () => {
    const hours = { enabled: true, days: { mon: [['09:00', '17:00']], sun: [] } };
    // Monday 30 Nov 2026, 08:30 UTC = 09:30 in Lagos, 03:30 in Chicago.
    const t = new Date('2026-11-30T08:30:00Z');
    expect(isOpen(hours, 'Africa/Lagos', t)).toBe(true);
    expect(isOpen(hours, 'America/Chicago', t)).toBe(false);
    expect(isOpen({ ...hours, enabled: false }, 'America/Chicago', t)).toBe(true);
    expect(isOpen(hours, 'Not/AZone', t)).toBe(true);
  });
});

describe('visitor tokens', () => {
  const claims = { conversation: 'C1', bot: 'B1', visitor: 'V1' };
  it('round-trips and rejects tampering and expiry', () => {
    const t = signVisitorToken(claims);
    expect(verifyVisitorToken(t)).toEqual(claims);
    const [p, s] = t.split('.');
    const forged = Buffer.from(
      JSON.stringify({ c: 'C2', b: 'B1', v: 'V1', e: Date.now() + 1e6 }),
    ).toString('base64url');
    expect(verifyVisitorToken(`${forged}.${s}`)).toBeNull();
    // Change the last signature character (to something it isn't already).
    const flip = s.endsWith('A') ? 'B' : 'A';
    expect(verifyVisitorToken(`${p}.${s.slice(0, -1)}${flip}`)).toBeNull();
    expect(verifyVisitorToken('garbage')).toBeNull();
    const old = signVisitorToken(claims, Date.now() - 91 * 86_400_000);
    expect(verifyVisitorToken(old)).toBeNull();
  });
});

describe('website profile', () => {
  const html = `<html><head><title>Bella Salon – Lekki</title><meta name="theme-color" content="#DB2777">
    <link rel="icon" href="/favicon.png"><meta name="description" content="Hair, nails and bridal makeup in Lekki.">
    </head><body><nav><a href="/">Home</a><a href="/book">Book now</a><a href="/prices">Prices</a></nav>
    <p>Email hello@bellasalon.example or call <a href="tel:+234 802 555 0123">us</a>. Book an appointment today.</p></body></html>`;
  it('pulls name, colour, contacts and topics from a page', () => {
    const p = profileFromHtml(html, 'https://bellasalon.example/');
    expect(p).toMatchObject({
      name: 'Bella Salon',
      host: 'bellasalon.example',
      color: '#db2777',
      phone: '+2348025550123',
      email: 'hello@bellasalon.example',
      description: 'Hair, nails and bridal makeup in Lekki.',
      logoUrl: 'https://bellasalon.example/favicon.png',
    });
    expect(p.topics).toEqual(['Book now', 'Prices']);
    const s = heuristicSuggestions(p);
    expect(s.greeting).toContain('Bella Salon');
    expect(s.quickReplies).toContain('Can I book an appointment?');
  });
  it('normalises and guards site URLs', () => {
    expect(normalizeSiteUrl('example.com')).toBe('https://example.com/');
    expect(() => normalizeSiteUrl('')).toThrow();
    expect(() => normalizeSiteUrl('ftp://example.com')).toThrow();
  });
});

describe('widget markdown', () => {
  it('escapes HTML and renders a safe subset', () => {
    expect(md('<img src=x onerror=alert(1)>')).not.toContain('<img');
    expect(md('**Jollof** is *hot*')).toBe('<p><strong>Jollof</strong> is <em>hot</em></p>');
    expect(md('- one\n- two')).toBe('<ul><li>one</li><li>two</li></ul>');
    expect(md('[menu](javascript:alert(1))')).not.toContain('href="javascript');
    expect(md('See https://example.com/menu.')).toContain('href="https://example.com/menu"');
  });
  it('strips citation markers', () => {
    expect(stripCitations('Delivery is ₦1,500 [2]. Open daily [1][3].')).toBe(
      'Delivery is ₦1,500. Open daily.',
    );
  });
});
