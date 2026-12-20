/**
 * Spoken homepage introduction (D-113): the visitor's own browser reads it with the Web Speech API
 * (`public/js/voice-intro.js`), so it is free and needs no provider. Admin → Settings → Maintenance &
 * site turns it on/off, sets autoplay, the text, language and speed; visitors can switch it off for
 * themselves (remembered in their browser).
 */

const clean = (s) =>
  String(s ?? '')
    .replace(/\s+/g, ' ')
    .trim();

/** The default script: brand + hero copy + what the platform does, in about a minute. */
export function defaultIntro(brand, marketing = {}) {
  const hero = clean(marketing.heroTitle);
  const sub = clean(marketing.heroSubtitle);
  return [
    `Hello, and welcome to ${brand}.`,
    hero ? `${hero.replace(/[.!]?$/, '.')}` : '',
    sub ? `${sub.replace(/[.!]?$/, '.')}` : '',
    `${brand} gives your business an AI assistant that answers customers day and night, on your website, WhatsApp, Instagram, Facebook, SMS and even phone calls.`,
    'It learns your prices, products and opening hours from your website and documents, then answers questions, takes orders and payments, books appointments, and, for businesses that already sell airtime, data or electricity tokens, automates those sales from their own account right inside the chat.',
    'Every conversation lands in one shared inbox and a simple customer list, so you and your team never miss a lead.',
    'You can also send WhatsApp and SMS campaigns, collect reviews, create social media posts, check your website, and use a professional business email.',
    'Setting up takes about five minutes, and you don’t need to be technical: our step by step guide walks you through everything.',
    'Click Start free to try it today. No card needed.',
  ]
    .filter(Boolean)
    .join(' ');
}

/** What the homepage needs to render the pill, or null when the admin has switched it off. */
export function voiceIntroFor(brand, marketing = {}) {
  const v = marketing.voiceIntro ?? {};
  if (v.enabled === false) return null;
  return {
    text: clean(v.text) || defaultIntro(brand, marketing),
    lang: v.lang || 'en-US',
    rate: Number(v.rate) || 1,
    autoplay: v.autoplay !== false,
  };
}
