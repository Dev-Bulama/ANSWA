import crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  verifyMetaSignature,
  parseWhatsAppWebhook,
  parseMessengerWebhook,
  waPayload,
} from '../../src/adapters/channels/meta.js';
import {
  twilioSignature,
  verifyTwilioSignature,
  parseTwilioWebhook,
} from '../../src/adapters/channels/twilio.js';
import { parseTelegramUpdate } from '../../src/adapters/channels/telegram.js';
import {
  parseTermiiWebhook,
  parseAfricasTalkingWebhook,
} from '../../src/adapters/channels/sms-africa.js';
import { plainText } from '../../src/modules/messaging/outbound.js';
import {
  checkTemplate,
  metaComponents,
  renderTemplate,
} from '../../src/modules/messaging/templates.js';
import { missingFields, registrationSchema } from '../../src/modules/messaging/sms-registration.js';

const waBody = (value) => ({
  object: 'whatsapp_business_account',
  entry: [{ id: 'WABA', changes: [{ field: 'messages', value }] }],
});

describe('Meta webhooks', () => {
  it('verifies X-Hub-Signature-256 in constant time', () => {
    const raw = Buffer.from('{"a":1}');
    const sig = `sha256=${crypto.createHmac('sha256', 's3cret').update(raw).digest('hex')}`;
    expect(verifyMetaSignature(raw, sig, 's3cret')).toBe(true);
    expect(verifyMetaSignature(raw, sig, 'other')).toBe(false);
    expect(verifyMetaSignature(raw, 'sha1=abc', 's3cret')).toBe(false);
    expect(verifyMetaSignature(raw, sig, '')).toBe(false);
    expect(verifyMetaSignature(Buffer.from('{"a":2}'), sig, 's3cret')).toBe(false);
  });

  it('parses text, media, button replies, locations, unsupported types and statuses', () => {
    const events = parseWhatsAppWebhook(
      waBody({
        metadata: { phone_number_id: '111' },
        contacts: [{ wa_id: '2348030000001', profile: { name: 'Chioma' } }],
        messages: [
          {
            id: 'wamid.1',
            from: '2348030000001',
            timestamp: '1700000000',
            type: 'text',
            text: { body: 'Hi' },
          },
          {
            id: 'wamid.2',
            from: '2348030000001',
            type: 'image',
            image: { id: 'MEDIA1', mime_type: 'image/jpeg', caption: 'this one' },
          },
          {
            id: 'wamid.3',
            from: '2348030000001',
            type: 'interactive',
            interactive: { type: 'button_reply', button_reply: { id: 'qr_0', title: 'Prices' } },
          },
          {
            id: 'wamid.4',
            from: '2348030000001',
            type: 'location',
            location: { latitude: 6.5, longitude: 3.4, name: 'Yaba' },
          },
          { id: 'wamid.5', from: '2348030000001', type: 'reaction', reaction: {} },
        ],
        statuses: [
          { id: 'wamid.out', status: 'failed', errors: [{ title: 'Re-engagement message' }] },
        ],
      }),
    );
    expect(events[0]).toMatchObject({
      kind: 'message',
      externalId: 'wamid.1',
      address: '111',
      from: '2348030000001',
      name: 'Chioma',
      type: 'text',
      text: 'Hi',
    });
    expect(events[0].at.toISOString()).toBe('2023-11-14T22:13:20.000Z');
    expect(events[1]).toMatchObject({
      type: 'image',
      text: 'this one',
      media: { ref: 'MEDIA1', mime: 'image/jpeg' },
    });
    expect(events[2]).toMatchObject({ type: 'text', text: 'Prices', buttonId: 'qr_0' });
    expect(events[3].text).toContain('Yaba');
    expect(events[4]).toMatchObject({ type: 'unsupported', text: null });
    expect(events[5]).toEqual({
      kind: 'status',
      externalId: 'wamid.out',
      address: '111',
      status: 'failed',
      error: 'Re-engagement message',
    });
    expect(parseWhatsAppWebhook({})).toEqual([]);
  });

  it('parses Messenger messages and ignores echoes', () => {
    const ev = parseMessengerWebhook({
      object: 'page',
      entry: [
        {
          messaging: [
            {
              sender: { id: 'PSID' },
              recipient: { id: 'PAGE' },
              timestamp: 1700000000000,
              message: { mid: 'm1', text: 'hello' },
            },
            {
              sender: { id: 'PAGE' },
              recipient: { id: 'PSID' },
              message: { mid: 'm2', text: 'echo', is_echo: true },
            },
          ],
        },
      ],
    });
    expect(ev).toHaveLength(1);
    expect(ev[0]).toMatchObject({ externalId: 'm1', from: 'PSID', address: 'PAGE', text: 'hello' });
  });

  it('builds Cloud API payloads: buttons are capped at 3 with 20-char titles', () => {
    const p = waPayload({
      to: '+2348030000001',
      text: 'Pick one',
      buttons: [1, 2, 3, 4].map((i) => ({ id: `qr_${i}`, title: `A very long option title ${i}` })),
    });
    expect(p.to).toBe('2348030000001');
    expect(p.interactive.action.buttons).toHaveLength(3);
    expect(p.interactive.action.buttons[0].reply.title).toHaveLength(20);
    expect(waPayload({ to: '1', template: { name: 'x', language: 'en' } }).template).toEqual({
      name: 'x',
      language: { code: 'en' },
      components: [],
    });
    expect(
      waPayload({
        to: '1',
        text: 'doc',
        media: { url: 'https://x/y.pdf', mime: 'application/pdf' },
      }),
    ).toMatchObject({
      type: 'document',
      document: { link: 'https://x/y.pdf', caption: 'doc', filename: 'file' },
    });
  });
});

describe('Twilio', () => {
  it('signs URL + sorted params (HMAC-SHA1, base64) and verifies it', () => {
    const url = 'https://app.example.com/webhooks/twilio/abc';
    const params = { To: '+15550001111', From: '+15550002222', Body: 'Hi' };
    const expected = crypto
      .createHmac('sha1', 'tok')
      .update(`${url}BodyHiFrom+15550002222To+15550001111`)
      .digest('base64');
    expect(twilioSignature('tok', url, params)).toBe(expected);
    expect(verifyTwilioSignature('tok', url, params, expected)).toBe(true);
    expect(verifyTwilioSignature('tok', url, { ...params, Body: 'Changed' }, expected)).toBe(false);
    expect(verifyTwilioSignature('', url, params, expected)).toBe(false);
  });

  it('parses inbound WhatsApp messages, media and status callbacks', () => {
    expect(
      parseTwilioWebhook({
        MessageSid: 'SM1',
        From: 'whatsapp:+2348030000001',
        To: 'whatsapp:+15550001111',
        Body: 'Hello',
        NumMedia: '0',
        ProfileName: 'Ada',
      })[0],
    ).toMatchObject({ kind: 'message', from: '+2348030000001', text: 'Hello', name: 'Ada' });
    expect(
      parseTwilioWebhook({
        MessageSid: 'SM2',
        From: '+1555',
        Body: '',
        NumMedia: '1',
        MediaUrl0: 'https://api.twilio.com/m',
        MediaContentType0: 'image/png',
      })[0].media,
    ).toMatchObject({ ref: 'https://api.twilio.com/m', mime: 'image/png' });
    expect(
      parseTwilioWebhook({
        MessageSid: 'SM3',
        MessageStatus: 'undelivered',
        ErrorCode: '30007',
      })[0],
    ).toMatchObject({ kind: 'status', status: 'failed', error: 'Twilio error 30007' });
  });
});

describe('Telegram, Termii, Africa’s Talking', () => {
  it('parses private messages, /start and button callbacks; ignores groups', () => {
    const msg = parseTelegramUpdate({
      update_id: 1,
      message: {
        message_id: 9,
        chat: { id: 42, type: 'private' },
        from: { first_name: 'Bola' },
        text: 'Hey',
      },
    })[0];
    expect(msg).toMatchObject({ externalId: '42:9', from: '42', text: 'Hey', name: 'Bola' });
    expect(
      parseTelegramUpdate({
        message: { message_id: 1, chat: { id: 42, type: 'private' }, text: '/start' },
      })[0].text,
    ).toBe('Hi');
    expect(
      parseTelegramUpdate({
        message: { message_id: 1, chat: { id: -5, type: 'group' }, text: 'x' },
      }),
    ).toEqual([]);
    expect(
      parseTelegramUpdate({
        callback_query: {
          id: 'cb1',
          data: 'qr_1',
          from: { id: 42 },
          message: { chat: { id: 42 } },
        },
      })[0],
    ).toMatchObject({ callbackId: 'cb1', buttonId: 'qr_1', from: '42' });
  });

  it('parses Termii and Africa’s Talking inbound SMS and delivery reports', () => {
    expect(
      parseTermiiWebhook({ sender: '2348030000001', message: 'PRICE', message_id: 'T1' })[0],
    ).toMatchObject({ kind: 'message', text: 'PRICE' });
    expect(
      parseAfricasTalkingWebhook({
        from: '+254700000001',
        to: '12345',
        text: 'Hi',
        id: 'AT1',
        date: '2026-01-01',
      })[0],
    ).toMatchObject({ kind: 'message', from: '+254700000001', text: 'Hi' });
    expect(
      parseAfricasTalkingWebhook({
        id: 'AT2',
        status: 'Failed',
        failureReason: 'InsufficientCredit',
      })[0],
    ).toMatchObject({ kind: 'status', status: 'failed' });
  });
});

describe('outbound text and templates', () => {
  it('strips citations and converts markdown for chat apps', () => {
    expect(plainText('We open at **9am** [1][2]. See [our menu](https://x.test/menu).')).toBe(
      'We open at *9am*. See our menu (https://x.test/menu).',
    );
  });

  it('validates template variables and builds provider components', () => {
    const t = {
      body: 'Hi {{1}}, your order {{2}} is ready.',
      examples: ['Ada', '#1042'],
      buttons: [{ type: 'QUICK_REPLY', text: 'Thanks' }],
      footer: 'Reply STOP to opt out',
      header: 'Order update',
    };
    expect(checkTemplate(t)).toBe(2);
    expect(() => checkTemplate({ ...t, body: 'Hi {{1}} and {{3}} ok' })).toThrow(/in order/);
    expect(() => checkTemplate({ ...t, examples: ['Ada'] })).toThrow(/example/);
    expect(() => checkTemplate({ ...t, body: '{{1}} is ready', examples: ['x'] })).toThrow(
      /start or end/,
    );
    const c = metaComponents(t, t.examples);
    expect(c.map((x) => x.type)).toEqual(['HEADER', 'BODY', 'FOOTER', 'BUTTONS']);
    expect(c[1].example).toEqual({ body_text: [['Ada', '#1042']] });
    expect(renderTemplate(t, ['Bola', '#7'])).toBe(
      '*Order update*\n\nHi Bola, your order #7 is ready.\n\n_Reply STOP to opt out_',
    );
  });

  it('lists what a US SMS registration still needs', () => {
    const empty = registrationSchema.parse({ kind: 'a2p_10dlc' });
    expect(missingFields('a2p_10dlc', empty.data)).toEqual(
      expect.arrayContaining(['businessName', 'ein', 'website', 'sampleMessages.optOut']),
    );
    expect(missingFields('toll_free', empty.data)).toContain('phoneNumberSid');
  });
});
