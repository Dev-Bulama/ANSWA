/** Bounces, automatic replies and people (D-132). */
import { describe, it, expect } from 'vitest';
import { classifyInbound } from '../../src/modules/email/classify.js';

const OURS = ['hello@growth-owner.example.org'];

describe('classifyInbound', () => {
  it('spots a Gmail "address not found" bounce and the failed address', () => {
    const r = classifyInbound(
      {
        from: { address: 'mailer-daemon@googlemail.com', name: 'Mail Delivery Subsystem' },
        subject: 'Delivery Status Notification (Failure)',
        text: "Address not found\n\nYour message wasn't delivered to anthony@stridefitness.com because the address couldn't be found, or is unable to receive mail.",
      },
      OURS,
    );
    expect(r).toEqual({ kind: 'bounce', failed: ['anthony@stridefitness.com'], alternates: [] });
  });

  it('spots a Postfix/MailChannels bounce', () => {
    const r = classifyInbound(
      {
        from: { address: 'MAILER-DAEMON@relay.mailchannels.net', name: 'Mail Delivery System' },
        subject: 'Undelivered Mail Returned to Sender',
        text: "This is the mail system at host relay.mailchannels.net.\n\nI'm sorry to have to inform you that your message could not\nbe delivered to one or more recipients.\n\n<info@closedshop.example>: host mx.closedshop.example said: 550 5.1.1 User unknown",
        attachments: [
          {
            contentType: 'message/delivery-status',
            content:
              'Final-Recipient: rfc822; info@closedshop.example\nAction: failed\nStatus: 5.1.1',
          },
        ],
      },
      OURS,
    );
    expect(r.kind).toBe('bounce');
    expect(r.failed).toEqual(['info@closedshop.example']);
  });

  it('spots an auto-reply and the address it points to', () => {
    const r = classifyInbound(
      {
        from: { address: 'info@elalmacafe.com', name: 'El Alma' },
        subject: 'Re: An idea for El Alma',
        text: 'Thank you for your interest in El Alma! If you would like to dine with us, please email reservations@elalmacafe.com or call us. For events, write to events@elalmacafe.com.\n\nOn Mon, Dec 14, 2026 Ada <hello@growth-owner.example.org> wrote:\n> Hi',
      },
      OURS,
    );
    expect(r.kind).toBe('auto_reply');
    expect(r.alternates).toEqual(['reservations@elalmacafe.com', 'events@elalmacafe.com']);
  });

  it('trusts Auto-Submitted headers and out-of-office subjects', () => {
    expect(
      classifyInbound({
        from: { address: 'tola@shop.example' },
        subject: 'Re: hello',
        text: 'Back Monday.',
        headers: { 'auto-submitted': 'auto-replied' },
      }).kind,
    ).toBe('auto_reply');
    expect(
      classifyInbound({ from: { address: 'tola@shop.example' }, subject: 'Out of Office: hello' })
        .kind,
    ).toBe('auto_reply');
  });

  it('leaves a person’s reply alone', () => {
    const r = classifyInbound({
      from: { address: 'owner@shop.example', name: 'Bisi' },
      subject: 'Re: An idea for Shop',
      text: 'Thanks for your message. How much does it cost per month? Email me at bisi@gmail.com',
    });
    expect(r.kind).toBe('human');
  });
});
