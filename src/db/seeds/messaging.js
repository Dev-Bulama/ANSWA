/**
 * Phase 5 demo data: the showcase businesses' demo WhatsApp/SMS channels go
 * live (Demo Mode numbers), conversations get delivery receipts and WhatsApp
 * windows, contacts get channel addresses (one opted out), WhatsApp templates
 * in every review state, a Telegram demo bot, and a draft US SMS registration.
 * Idempotent: skips workspaces that already have templates or registrations.
 */
import crypto from 'node:crypto';
import { newPublicId } from '../../lib/ids.js';

const TEMPLATES = {
  NG: [
    [
      'order_ready',
      'UTILITY',
      'approved',
      'Hi {{1}}, your order {{2}} is ready. Reply here if you’d like it delivered.',
      ['Adaobi', '#1042'],
      null,
    ],
    [
      'delivery_update',
      'UTILITY',
      'approved',
      'Hi {{1}}, your rider is on the way and should arrive by {{2}}.',
      ['Chinedu', '4:30pm'],
      null,
    ],
    [
      'weekend_offer',
      'MARKETING',
      'approved',
      'Hi {{1}}! This weekend only: free delivery on orders above ₦10,000. Reply YES to order.',
      ['Folake'],
      'Reply STOP to opt out',
    ],
    [
      'payment_reminder',
      'UTILITY',
      'pending',
      'Hi {{1}}, a friendly reminder that invoice {{2}} is due on {{3}}.',
      ['Emeka', 'INV-204', '30 Nov'],
      null,
    ],
    [
      'flash_sale',
      'UTILITY',
      'rejected',
      'Hi {{1}}, 30% off everything today only!',
      ['Kemi'],
      null,
    ],
  ],
  US: [
    [
      'appointment_reminder',
      'UTILITY',
      'approved',
      'Hi {{1}}, this is a reminder of your appointment on {{2}} at {{3}}. Reply C to confirm.',
      ['Jordan', 'Tue Dec 2', '10:00 AM'],
      null,
    ],
    [
      'service_followup',
      'UTILITY',
      'approved',
      'Hi {{1}}, thanks for choosing us today. How did everything go?',
      ['Taylor'],
      null,
    ],
    [
      'seasonal_tuneup',
      'MARKETING',
      'pending',
      'Hi {{1}}! Book a winter tune-up this month and save $40.',
      ['Morgan'],
      'Reply STOP to opt out',
    ],
  ],
};

const rng = (seed) => () => {
  seed = (seed * 16807) % 2147483647;
  return (seed - 1) / 2147483646;
};

export async function seedMessaging(knex, { log = () => {} } = {}) {
  let n = 0;
  const workspaces = await knex('workspaces')
    .whereNull('deleted_at')
    .whereIn(
      'id',
      knex('channels')
        .where({ provider: 'demo' })
        .whereIn('type', ['whatsapp', 'sms'])
        .select('workspace_id'),
    );
  for (const ws of workspaces) {
    if (await knex('wa_templates').where({ workspace_id: ws.id }).first('id')) continue;
    if (await knex('sms_registrations').where({ workspace_id: ws.id }).first('id')) continue;
    const r = rng(ws.id * 104729);
    const ng = ws.country !== 'US';
    const bot = await knex('bots')
      .where({ workspace_id: ws.id })
      .whereNull('deleted_at')
      .orderBy('id')
      .first('id');
    const channels = await knex('channels')
      .where({ workspace_id: ws.id, provider: 'demo' })
      .whereIn('type', ['whatsapp', 'sms']);
    for (const [i, ch] of channels.entries()) {
      const address = ng
        ? `+23480000${String(ws.id).padStart(3, '0')}${i}${ch.type === 'sms' ? 1 : 0}`.slice(0, 14)
        : `+1555${String(ws.id).padStart(3, '0')}${i}${ch.type === 'sms' ? '200' : '100'}`.slice(
            0,
            12,
          );
      await knex('channels')
        .where({ id: ch.id })
        .update({
          status: 'active',
          address,
          name: ch.type === 'sms' ? 'SMS' : 'WhatsApp',
          webhook_secret: crypto.randomBytes(24).toString('base64url'),
          last_seen_at: new Date(Date.now() - r() * 6 * 3600_000),
          bot_id: ch.bot_id ?? bot?.id ?? null,
        });

      const convs = await knex('conversations').where({ channel_id: ch.id });
      let optedOut = false;
      for (const conv of convs) {
        const contact = await knex('contacts')
          .where({ id: conv.contact_id })
          .first('id', 'phone_e164', 'name');
        if (!contact?.phone_e164) continue;
        const out = !optedOut && ch.type === 'sms' && conv.status === 'closed' && r() < 0.3;
        await knex.raw(
          'INSERT IGNORE INTO contact_channels (workspace_id, contact_id, type, address, display_name, opted_out_at) VALUES (?,?,?,?,?,?)',
          [
            ws.id,
            contact.id,
            ch.type,
            contact.phone_e164,
            contact.name,
            out ? conv.last_message_at : null,
          ],
        );
        if (out) {
          optedOut = true;
          await knex('consents').insert({
            workspace_id: ws.id,
            contact_id: contact.id,
            channel: 'sms',
            purpose: 'marketing',
            status: 'revoked',
            source: 'STOP reply',
            wording: 'STOP',
          });
          await knex('messages').insert([
            {
              public_id: newPublicId(),
              workspace_id: ws.id,
              conversation_id: conv.id,
              direction: 'in',
              sender: 'contact',
              body: 'STOP',
              created_at: new Date(new Date(conv.last_message_at).getTime() + 60_000),
            },
            {
              public_id: newPublicId(),
              workspace_id: ws.id,
              conversation_id: conv.id,
              direction: 'out',
              sender: 'system',
              body: `You’ve been unsubscribed from ${ws.name} and won’t get more messages. Reply START to subscribe again.`,
              payload: JSON.stringify({ optOutConfirmation: true }),
              status: 'delivered',
              external_id: `demo_${crypto.randomBytes(8).toString('hex')}`,
              created_at: new Date(new Date(conv.last_message_at).getTime() + 62_000),
            },
          ]);
        }
        // WhatsApp: the 24-hour window runs from the customer's last message.
        if (ch.type === 'whatsapp' && conv.last_inbound_at)
          await knex('conversations')
            .where({ id: conv.id })
            .update({
              window_expires_at: new Date(new Date(conv.last_inbound_at).getTime() + 24 * 3600_000),
            });
        // Delivery receipts on what we sent; inbound messages get provider ids.
        const msgs = await knex('messages')
          .where({ conversation_id: conv.id })
          .whereNotIn('type', ['note', 'event'])
          .select('id', 'direction', 'created_at');
        for (const m of msgs) {
          const old = Date.now() - new Date(m.created_at).getTime() > 3600_000;
          const roll = r();
          await knex('messages')
            .where({ id: m.id })
            .update({
              external_id: `demo_${crypto.randomBytes(8).toString('hex')}`,
              ...(m.direction === 'out'
                ? roll < 0.03
                  ? {
                      status: 'failed',
                      error:
                        ch.type === 'sms'
                          ? 'Carrier rejected the message (demo)'
                          : 'Message undeliverable (demo)',
                    }
                  : {
                      status:
                        ch.type === 'whatsapp'
                          ? old || roll < 0.6
                            ? 'read'
                            : 'delivered'
                          : 'delivered',
                    }
                : {}),
            });
        }
      }

      if (ch.type === 'whatsapp') {
        for (const [name, category, status, body, examples, footer] of TEMPLATES[
          ng ? 'NG' : 'US'
        ]) {
          await knex('wa_templates').insert({
            public_id: newPublicId(),
            workspace_id: ws.id,
            channel_id: ch.id,
            name,
            language: 'en',
            category,
            status,
            components: JSON.stringify({
              header: null,
              body,
              footer,
              buttons:
                category === 'MARKETING' ? [{ type: 'QUICK_REPLY', text: 'Yes please' }] : [],
            }),
            examples: JSON.stringify(examples),
            external_id: `demo_tpl_${crypto.randomBytes(4).toString('hex')}`,
            rejection_reason:
              status === 'rejected'
                ? 'INCORRECT_CATEGORY: promotional content must use the Marketing category'
                : null,
            submitted_at: new Date(Date.now() - (2 + r() * 20) * 86400_000),
          });
        }
      }
      if (ch.type === 'sms' && !ng) {
        await knex('sms_registrations').insert({
          public_id: newPublicId(),
          workspace_id: ws.id,
          channel_id: ch.id,
          kind: 'a2p_10dlc',
          status: 'draft',
          data: JSON.stringify({
            businessName: `${ws.name} LLC`,
            ein: '',
            businessType: 'PRIVATE_PROFIT',
            website: `https://${ws.slug}.example`,
            email: `ops@${ws.slug}.example`,
            address: {
              street: '100 Main Street',
              city: 'Houston',
              region: 'TX',
              postalCode: '77002',
              country: 'US',
            },
            contact: { firstName: 'Jordan', lastName: 'Reyes', email: '', phone: '+15555550100' },
            useCase: 'CUSTOMER_CARE',
            description:
              'Appointment reminders and replies to customers who text our office number.',
            sampleMessages: [
              'Hi Taylor, this is a reminder of your appointment tomorrow at 10:00 AM.',
            ],
            optInType: 'VIA_TEXT',
            optInDescription: '',
            optInImageUrl: '',
            monthlyVolume: '1,000',
            phoneNumberSid: '',
          }),
        });
      }
    }
    // A Telegram demo bot for the Nigerian businesses.
    if (
      ng &&
      !(await knex('channels').where({ workspace_id: ws.id, type: 'telegram' }).first('id'))
    )
      await knex('channels').insert({
        public_id: newPublicId(),
        workspace_id: ws.id,
        type: 'telegram',
        provider: 'demo',
        name: 'Telegram',
        bot_id: bot?.id ?? null,
        external_id: `demo-telegram-${ws.id}`,
        address: `@${ws.slug.replace(/-/g, '_').slice(0, 24)}_bot`,
        webhook_secret: crypto.randomBytes(24).toString('base64url'),
        status: 'active',
      });
    n++;
  }
  log(`  messaging: ${n} workspaces with live demo channels, templates and receipts`);
}
