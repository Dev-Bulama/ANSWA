import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../../src/db/knex.js';
import { interpolate, escapeHtml, htmlToText } from '../../src/modules/mail/render.js';
import { renderTemplate, deliver } from '../../src/modules/mail/mailer.js';
import {
  resendDriver,
  brevoDriver,
  postmarkDriver,
  mailgunDriver,
} from '../../src/adapters/email/drivers.js';
import { resolveEmailSender } from '../../src/adapters/email/index.js';
import { invalidateSettings } from '../../src/modules/platform/settings.service.js';

function fakeFetch() {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url: String(url), init });
    return new Response(JSON.stringify({ id: 'r1', messageId: 'b1', MessageID: 'p1' }), {
      status: 200,
    });
  };
  fn.calls = calls;
  return fn;
}
const msg = {
  from: 'Brand <no-reply@brand.test>',
  to: 'a@b.test',
  subject: 'Hi',
  html: '<p>Hi</p>',
  text: 'Hi',
  replyTo: 'help@brand.test',
};

describe('email rendering', () => {
  beforeEach(() => invalidateSettings());

  it('escapes variables but allows the trusted triple-brace button', () => {
    expect(
      interpolate('<p>{{name}}</p>{{{button}}}', { name: '<script>', button: '<a>ok</a>' }),
    ).toBe('<p>&lt;script&gt;</p><a>ok</a>');
    expect(escapeHtml(`"'&`)).toBe('&quot;&#39;&amp;');
    expect(htmlToText('<p>Hi <a href="https://x.test">there</a></p>')).toBe(
      'Hi there (https://x.test)',
    );
  });

  it('renders a template with branding and a button', async () => {
    const out = await renderTemplate('reset_password', {
      name: 'Ada',
      buttonUrl: 'https://app.test/r?token=abc',
      buttonLabel: 'Reset',
    });
    expect(out.subject).toMatch(/Reset your .+ password/);
    expect(out.html).toContain('https://app.test/r?token=abc');
    expect(out.html).toContain('Ada');
    expect(out.text).toContain('Reset');
  });

  it('delivers through the mock driver in Demo Mode and logs a preview', async () => {
    const sender = await resolveEmailSender();
    expect(sender.isMock).toBe(true);
    const res = await deliver({
      template: 'welcome',
      to: 'demo@test.example',
      vars: { name: 'Demo', workspace: 'W' },
    });
    expect(res.isMock).toBe(true);
    const log = await db('email_logs').where({ to_email: 'demo@test.example' }).first();
    expect(log.status).toBe('sent');
    expect(log.preview_html).toContain('Demo');
  });
});

describe('email provider drivers send the documented request shapes', () => {
  it('Resend', async () => {
    const f = fakeFetch();
    await resendDriver({ apiKey: 're_x', baseUrl: 'https://api.resend.com' }, f).send(msg);
    expect(f.calls[0].url).toBe('https://api.resend.com/emails');
    expect(f.calls[0].init.headers.authorization).toBe('Bearer re_x');
    expect(JSON.parse(f.calls[0].init.body)).toMatchObject({
      to: ['a@b.test'],
      reply_to: 'help@brand.test',
    });
  });
  it('Brevo', async () => {
    const f = fakeFetch();
    await brevoDriver({ apiKey: 'xkeysib', baseUrl: 'https://api.brevo.com/v3' }, f).send(msg);
    expect(f.calls[0].url).toBe('https://api.brevo.com/v3/smtp/email');
    expect(JSON.parse(f.calls[0].init.body)).toMatchObject({
      sender: { name: 'Brand', email: 'no-reply@brand.test' },
      to: [{ email: 'a@b.test' }],
    });
  });
  it('Postmark', async () => {
    const f = fakeFetch();
    await postmarkDriver(
      { serverToken: 'pm', baseUrl: 'https://api.postmarkapp.com', messageStream: 'outbound' },
      f,
    ).send(msg);
    expect(f.calls[0].init.headers['X-Postmark-Server-Token']).toBe('pm');
    expect(JSON.parse(f.calls[0].init.body)).toMatchObject({
      To: 'a@b.test',
      MessageStream: 'outbound',
    });
  });
  it('Mailgun', async () => {
    const f = fakeFetch();
    await mailgunDriver(
      { apiKey: 'key', baseUrl: 'https://api.mailgun.net/v3', domain: 'mg.brand.test' },
      f,
    ).send(msg);
    expect(f.calls[0].url).toBe('https://api.mailgun.net/v3/mg.brand.test/messages');
    expect(f.calls[0].init.body).toContain('h%3AReply-To=help%40brand.test');
  });
  it('marks 4xx provider errors as permanent', async () => {
    const f = async () =>
      new Response(JSON.stringify({ message: 'invalid from' }), { status: 422 });
    await expect(
      resendDriver({ apiKey: 'x', baseUrl: 'https://api.resend.com' }, f).send(msg),
    ).rejects.toMatchObject({ permanent: true });
  });
});
