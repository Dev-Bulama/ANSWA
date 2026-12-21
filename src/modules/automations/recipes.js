/**
 * Ready-made automations (D-182). Each recipe is a fixed flow the business switches on and fills in:
 * a trigger (a domain event, or a periodic `scan`), a wait, a still-relevant check and one action.
 *
 * `fields` describe the settings form the dashboard draws; `schema` validates the same settings.
 * Messages use the campaign placeholders ({{first_name}}, {{business}}, …) plus the recipe's own
 * (`vars`), filled by `fillVars()` in service.js.
 */
import { z } from 'zod';

const message = (d) => z.string().trim().min(1).max(700).default(d);
const int = (min, max, d) => z.coerce.number().int().min(min).max(max).default(d);
const templateId = z.string().max(40).nullable().default(null);

const MSG = (help) => ({ key: 'message', type: 'message', label: 'Message', hint: help });
const TEMPLATE = {
  key: 'templateId',
  type: 'template',
  label: 'WhatsApp template (optional)',
  hint: 'Used when the customer last wrote on WhatsApp more than 24 hours ago. {{1}} is their first name, {{2}} your business, {{3}} the link.',
};

/** @type {Record<string, any>} */
export const RECIPES = {
  thank_you: {
    group: 'sell',
    title: 'Thank customers after they pay',
    blurb: 'A short, personal thank-you a few hours after each paid order.',
    trigger: 'order.paid',
    purpose: 'transactional',
    vars: ['first_name', 'business', 'shop_link', 'product'],
    fields: [
      { key: 'delayHours', type: 'number', label: 'Send after', unit: 'hours', min: 0, max: 72 },
      MSG('Keep it warm and short.'),
      TEMPLATE,
    ],
    schema: z.object({
      delayHours: int(0, 72, 2),
      message: message(
        'Hi {{first_name}}, thank you for your order from {{business}}! We hope you love your {{product}}. If you need anything, just reply here.',
      ),
      templateId,
    }),
  },
  reorder: {
    group: 'sell',
    title: 'Remind customers to buy again',
    blurb: 'When it’s about time they ran out, remind them and share your shop link.',
    trigger: 'order.paid',
    purpose: 'marketing',
    vars: ['first_name', 'business', 'shop_link', 'product'],
    fields: [
      { key: 'days', type: 'number', label: 'Send after', unit: 'days', min: 3, max: 365 },
      MSG('Skipped if they order again before then.'),
      TEMPLATE,
    ],
    schema: z.object({
      days: int(3, 365, 30),
      message: message(
        'Hi {{first_name}}, it’s been a while since you got {{product}} from {{business}}. Running low? Order again here: {{shop_link}}',
      ),
      templateId,
    }),
  },
  win_back: {
    group: 'keep',
    title: 'Win back quiet customers',
    blurb: 'Message customers who haven’t bought in a while, once, with an optional discount code.',
    trigger: 'scan',
    purpose: 'marketing',
    vars: ['first_name', 'business', 'shop_link', 'coupon'],
    fields: [
      {
        key: 'days',
        type: 'number',
        label: 'No purchase for',
        unit: 'days',
        min: 14,
        max: 730,
      },
      {
        key: 'coupon',
        type: 'text',
        label: 'Discount code (optional)',
        hint: 'Create it under Orders & Products → Discounts, then type it here and use {{coupon}} in the message.',
      },
      MSG('Sent once per customer until they buy again.'),
      TEMPLATE,
    ],
    schema: z.object({
      days: int(14, 730, 60),
      coupon: z.string().trim().max(40).default(''),
      message: message(
        'Hi {{first_name}}, we miss you at {{business}}! Have a look at what’s new: {{shop_link}}',
      ),
      templateId,
    }),
  },
  rebook: {
    group: 'keep',
    title: 'Invite clients to book again',
    blurb: 'Some weeks after an appointment, invite them back with your booking link.',
    trigger: 'booking.completed',
    purpose: 'marketing',
    vars: ['first_name', 'business', 'booking_link', 'service'],
    fields: [
      { key: 'days', type: 'number', label: 'Send after', unit: 'days', min: 1, max: 365 },
      MSG('Skipped if they’ve already booked again.'),
      TEMPLATE,
    ],
    schema: z.object({
      days: int(1, 365, 28),
      message: message(
        'Hi {{first_name}}, it’s been a few weeks since your {{service}} at {{business}}. Want to book the next one? {{booking_link}}',
      ),
      templateId,
    }),
  },
  no_show: {
    group: 'keep',
    title: 'Follow up missed appointments',
    blurb: 'When you mark a booking as a no-show, kindly offer a new time.',
    trigger: 'booking.no_show',
    purpose: 'transactional',
    vars: ['first_name', 'business', 'booking_link', 'service'],
    fields: [
      { key: 'delayHours', type: 'number', label: 'Send after', unit: 'hours', min: 0, max: 72 },
      MSG('No blame, just an easy way back.'),
      TEMPLATE,
    ],
    schema: z.object({
      delayHours: int(0, 72, 1),
      message: message(
        'Hi {{first_name}}, we missed you today at {{business}}. No problem at all, pick a new time here: {{booking_link}}',
      ),
      templateId,
    }),
  },
  quote_nudge: {
    group: 'sell',
    title: 'Follow up quotes nobody answered',
    blurb: 'A friendly nudge when a quote hasn’t been accepted after a few days.',
    trigger: 'scan',
    purpose: 'transactional',
    vars: ['first_name', 'business', 'quote_number', 'quote_link'],
    fields: [
      { key: 'days', type: 'number', label: 'Send after', unit: 'days', min: 1, max: 30 },
      MSG('Sent once per quote.'),
      TEMPLATE,
    ],
    schema: z.object({
      days: int(1, 30, 3),
      message: message(
        'Hi {{first_name}}, just checking you saw quote {{quote_number}} from {{business}}. You can read and accept it here: {{quote_link}}. Any questions, reply here.',
      ),
      templateId,
    }),
  },
  vip_tag: {
    group: 'team',
    title: 'Tag your best customers',
    blurb: 'When someone’s total spend passes an amount, tag them and tell your team.',
    trigger: 'order.paid',
    purpose: 'internal',
    vars: [],
    fields: [
      {
        key: 'amount',
        type: 'money',
        label: 'Total spend of at least',
        hint: 'All their paid orders added up.',
      },
      { key: 'tag', type: 'text', label: 'Tag' },
    ],
    schema: z.object({
      amount: z.coerce.number().min(1).max(1e10).default(100000),
      tag: z.string().trim().min(1).max(48).default('VIP'),
    }),
  },
  lead_task: {
    group: 'team',
    title: 'Never forget to call a new lead',
    blurb:
      'Every lead from your forms, ads and pages becomes a task for the owner, due within the hours you choose.',
    trigger: 'lead.received',
    purpose: 'internal',
    vars: [],
    fields: [
      { key: 'dueHours', type: 'number', label: 'Due within', unit: 'hours', min: 1, max: 168 },
    ],
    schema: z.object({ dueHours: int(1, 168, 2) }),
  },
};

export const RECIPE_KEYS = Object.keys(RECIPES);

/** Settings with every default filled in (stored settings may be partial or out of date). */
export function settingsFor(recipe, stored) {
  const r = RECIPES[recipe];
  const parsed = r.schema.safeParse(stored ?? {});
  return parsed.success ? parsed.data : r.schema.parse({});
}
