/**
 * EmailSender drivers: SMTP (Nodemailer), Resend, Brevo, Amazon SES (v2 API),
 * Mailgun, Postmark and Mock. Endpoint shapes follow each provider's public
 * REST docs; base URLs are configurable in Admin → Settings → Email.
 */
import nodemailer from 'nodemailer';
import { AwsClient } from 'aws4fetch';
import { randomToken } from '../../lib/crypto.js';
import { providerFetch, toList, parseAddress } from '../http.js';

export function mockDriver() {
  return {
    name: 'mock',
    isMock: true,
    async send() {
      return { id: `mock_${randomToken(9)}` };
    },
    async verify() {
      return {
        ok: true,
        detail: 'Demo Mode: emails are captured in Admin → Logs → Emails, not delivered.',
      };
    },
  };
}

/** `servername` lets callers connect to a pre-resolved IP while TLS still checks the real hostname. */
export function smtpDriver({ host, port, secure, user, password, servername }) {
  const transport = nodemailer.createTransport({
    host,
    port: Number(port) || 587,
    secure: Boolean(secure),
    auth: user ? { user, pass: password } : undefined,
    connectionTimeout: 15_000,
    ...(servername ? { tls: { servername } } : {}),
  });
  return {
    name: 'smtp',
    isMock: false,
    async send(msg) {
      const info = await transport.sendMail({
        from: msg.from,
        to: toList(msg.to).join(', '),
        subject: msg.subject,
        html: msg.html,
        text: msg.text,
        replyTo: msg.replyTo || undefined,
        headers: msg.headers,
      });
      return { id: info.messageId };
    },
    async verify() {
      await transport.verify();
      return { ok: true, detail: `Connected to ${host}:${port}` };
    },
  };
}

export function resendDriver({ apiKey, baseUrl }, fetchImpl) {
  const headers = { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' };
  return {
    name: 'resend',
    isMock: false,
    async send(msg) {
      const { json } = await providerFetch(`${baseUrl}/emails`, {
        method: 'POST',
        headers,
        fetchImpl,
        body: JSON.stringify({
          from: msg.from,
          to: toList(msg.to),
          subject: msg.subject,
          html: msg.html,
          text: msg.text,
          reply_to: msg.replyTo || undefined,
          headers: msg.headers,
        }),
      });
      return { id: json?.id };
    },
    async verify() {
      await providerFetch(`${baseUrl}/domains`, { headers, fetchImpl });
      return { ok: true, detail: 'Resend API key accepted' };
    },
  };
}

export function brevoDriver({ apiKey, baseUrl }, fetchImpl) {
  const headers = {
    'api-key': apiKey,
    'content-type': 'application/json',
    accept: 'application/json',
  };
  return {
    name: 'brevo',
    isMock: false,
    async send(msg) {
      const from = parseAddress(msg.from);
      const { json } = await providerFetch(`${baseUrl}/smtp/email`, {
        method: 'POST',
        headers,
        fetchImpl,
        body: JSON.stringify({
          sender: { name: from.name || undefined, email: from.email },
          to: toList(msg.to).map((t) => ({ email: parseAddress(t).email })),
          subject: msg.subject,
          htmlContent: msg.html,
          textContent: msg.text,
          replyTo: msg.replyTo ? { email: parseAddress(msg.replyTo).email } : undefined,
          headers: msg.headers,
        }),
      });
      return { id: json?.messageId };
    },
    async verify() {
      const { json } = await providerFetch(`${baseUrl}/account`, { headers, fetchImpl });
      return { ok: true, detail: `Brevo account ${json?.email ?? 'OK'}` };
    },
  };
}

export function sesDriver({ region, accessKeyId, secretAccessKey }, fetchImpl) {
  const aws = new AwsClient({ accessKeyId, secretAccessKey, region, service: 'ses' });
  const base = `https://email.${region}.amazonaws.com/v2/email`;
  const signedFetch = async (url, init) => {
    const req = await aws.sign(url, init);
    return (fetchImpl ?? fetch)(req);
  };
  return {
    name: 'ses',
    isMock: false,
    async send(msg) {
      const { json } = await providerFetch(`${base}/outbound-emails`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        fetchImpl: signedFetch,
        body: JSON.stringify({
          FromEmailAddress: msg.from,
          Destination: { ToAddresses: toList(msg.to) },
          ReplyToAddresses: msg.replyTo ? [msg.replyTo] : undefined,
          Content: {
            Simple: {
              Subject: { Data: msg.subject, Charset: 'UTF-8' },
              Body: {
                Html: { Data: msg.html, Charset: 'UTF-8' },
                ...(msg.text ? { Text: { Data: msg.text, Charset: 'UTF-8' } } : {}),
              },
            },
          },
        }),
      });
      return { id: json?.MessageId };
    },
    async verify() {
      const { json } = await providerFetch(`${base}/account`, { fetchImpl: signedFetch });
      return {
        ok: true,
        detail: `SES sending ${json?.SendingEnabled ? 'enabled' : 'disabled'} in ${region}`,
      };
    },
  };
}

export function mailgunDriver({ apiKey, baseUrl, domain }, fetchImpl) {
  const auth = `Basic ${Buffer.from(`api:${apiKey}`).toString('base64')}`;
  return {
    name: 'mailgun',
    isMock: false,
    async send(msg) {
      const form = new URLSearchParams();
      form.set('from', msg.from);
      for (const t of toList(msg.to)) form.append('to', t);
      form.set('subject', msg.subject);
      form.set('html', msg.html);
      if (msg.text) form.set('text', msg.text);
      if (msg.replyTo) form.set('h:Reply-To', msg.replyTo);
      for (const [k, v] of Object.entries(msg.headers ?? {})) form.set(`h:${k}`, v);
      const { json } = await providerFetch(`${baseUrl}/${domain}/messages`, {
        method: 'POST',
        headers: { authorization: auth, 'content-type': 'application/x-www-form-urlencoded' },
        body: form.toString(),
        fetchImpl,
      });
      return { id: json?.id };
    },
    async verify() {
      const root = baseUrl.replace(/\/v3\/?$/, '/v4');
      await providerFetch(`${root}/domains/${domain}`, {
        headers: { authorization: auth },
        fetchImpl,
      });
      return { ok: true, detail: `Mailgun domain ${domain} found` };
    },
  };
}

export function postmarkDriver({ serverToken, baseUrl, messageStream }, fetchImpl) {
  const headers = {
    'X-Postmark-Server-Token': serverToken,
    'content-type': 'application/json',
    accept: 'application/json',
  };
  return {
    name: 'postmark',
    isMock: false,
    async send(msg) {
      const { json } = await providerFetch(`${baseUrl}/email`, {
        method: 'POST',
        headers,
        fetchImpl,
        body: JSON.stringify({
          From: msg.from,
          To: toList(msg.to).join(','),
          Subject: msg.subject,
          HtmlBody: msg.html,
          TextBody: msg.text,
          ReplyTo: msg.replyTo || undefined,
          MessageStream: messageStream || 'outbound',
          Headers: Object.entries(msg.headers ?? {}).map(([Name, Value]) => ({ Name, Value })),
        }),
      });
      return { id: json?.MessageID };
    },
    async verify() {
      const { json } = await providerFetch(`${baseUrl}/server`, { headers, fetchImpl });
      return { ok: true, detail: `Postmark server "${json?.Name ?? 'OK'}"` };
    },
  };
}
