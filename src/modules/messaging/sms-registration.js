/**
 * US SMS compliance: A2P 10DLC (brand + campaign) and toll-free verification.
 * The wizard collects what carriers review; toll-free requests go straight to
 * Twilio's verification API, 10DLC is queued for the platform team to submit
 * through their Twilio ISV account (D-05x). Demo channels are reviewed by a job.
 */
import { z } from 'zod';
import { db } from '../../db/knex.js';
import { AppError, notFound } from '../../lib/errors.js';
import { newPublicId } from '../../lib/ids.js';
import { enqueue } from '../../jobs/queue.js';
import { registerJob } from '../../jobs/registry.js';
import { emitToWorkspace } from '../../realtime/io.js';
import { getSetting } from '../platform/settings.service.js';
import { channelCredentials } from '../../adapters/channels/index.js';
import { twilioTollfreeVerification } from '../../adapters/channels/twilio.js';

const json = (v) => (typeof v === 'string' ? JSON.parse(v) : (v ?? null));
const text = (max) => z.string().trim().max(max);

export const USE_CASES = [
  'CUSTOMER_CARE',
  'MARKETING',
  'ACCOUNT_NOTIFICATION',
  'DELIVERY_NOTIFICATION',
  '2FA',
  'MIXED',
  'LOW_VOLUME',
];

export const registrationSchema = z.object({
  kind: z.enum(['a2p_10dlc', 'toll_free']),
  channelId: z.string().nullish(),
  data: z
    .object({
      businessName: text(160).default(''),
      ein: text(20).default(''),
      businessType: z
        .enum(['PRIVATE_PROFIT', 'PUBLIC_PROFIT', 'NON_PROFIT', 'SOLE_PROPRIETOR', 'GOVERNMENT'])
        .default('PRIVATE_PROFIT'),
      website: text(300).default(''),
      email: z.union([z.email(), z.literal('')]).default(''),
      address: z
        .object({
          street: text(200).default(''),
          city: text(100).default(''),
          region: text(60).default(''),
          postalCode: text(20).default(''),
          country: text(2).default('US'),
        })
        .prefault({}),
      contact: z
        .object({
          firstName: text(80).default(''),
          lastName: text(80).default(''),
          email: z.union([z.email(), z.literal('')]).default(''),
          phone: text(30).default(''),
        })
        .prefault({}),
      useCase: z.enum(USE_CASES).default('CUSTOMER_CARE'),
      description: text(1000).default(''),
      sampleMessages: z.array(text(320)).max(5).default([]),
      optInType: z
        .enum(['WEB_FORM', 'VERBAL', 'PAPER_FORM', 'VIA_TEXT', 'MOBILE_QR_CODE'])
        .default('WEB_FORM'),
      optInDescription: text(1000).default(''),
      optInImageUrl: text(500).default(''),
      monthlyVolume: z
        .enum(['10', '100', '1,000', '10,000', '100,000', '250,000'])
        .default('1,000'),
      phoneNumberSid: text(64).default(''),
    })
    .prefault({}),
});

/** What's still missing before carriers will look at it. */
export function missingFields(kind, d) {
  const need = [];
  if (!d.businessName) need.push('businessName');
  if (kind === 'a2p_10dlc' && d.businessType !== 'SOLE_PROPRIETOR' && !d.ein) need.push('ein');
  if (!/^https?:\/\//.test(d.website ?? '')) need.push('website');
  if (!d.email) need.push('email');
  for (const k of ['street', 'city', 'region', 'postalCode'])
    if (!d.address?.[k]) need.push(`address.${k}`);
  for (const k of ['firstName', 'lastName', 'phone'])
    if (!d.contact?.[k]) need.push(`contact.${k}`);
  if ((d.description ?? '').length < 40) need.push('description');
  if ((d.sampleMessages ?? []).filter(Boolean).length < 2) need.push('sampleMessages');
  if (!(d.sampleMessages ?? []).some((m) => /stop/i.test(m))) need.push('sampleMessages.optOut');
  if ((d.optInDescription ?? '').length < 20) need.push('optInDescription');
  if (kind === 'toll_free' && !d.phoneNumberSid) need.push('phoneNumberSid');
  return need;
}

export function serializeRegistration(r, channel = null) {
  const data = json(r.data);
  return {
    id: r.public_id,
    kind: r.kind,
    status: r.status,
    channelId: channel?.public_id ?? null,
    data,
    missing: missingFields(r.kind, data),
    statusDetail: r.status_detail,
    submittedAt: r.submitted_at,
    decidedAt: r.decided_at,
    updatedAt: r.updated_at,
  };
}

export async function getRegistration(repo, id) {
  const r = await repo.table('sms_registrations').where({ public_id: id }).first();
  if (!r) throw notFound('Registration');
  return r;
}

async function smsChannel(repo, publicId) {
  if (!publicId) return null;
  const ch = await repo.table('channels').where({ public_id: publicId, type: 'sms' }).first();
  if (!ch) throw notFound('SMS channel');
  return ch;
}

export async function saveRegistration(repo, input, existing = null) {
  if (existing && !['draft', 'rejected', 'failed'].includes(existing.status))
    throw new AppError(
      'REGISTRATION_LOCKED',
      'This registration is with the carriers. You can edit it if it’s rejected.',
      409,
    );
  const ch = await smsChannel(repo, input.channelId);
  const row = {
    kind: input.kind,
    channel_id: ch?.id ?? null,
    data: JSON.stringify(input.data),
    status: 'draft',
  };
  if (existing) {
    await repo.table('sms_registrations').where({ id: existing.id }).update(row);
    return repo.table('sms_registrations').where({ id: existing.id }).first();
  }
  const publicId = newPublicId();
  await repo.insert('sms_registrations', { ...row, public_id: publicId });
  return repo.table('sms_registrations').where({ public_id: publicId }).first();
}

export async function submitRegistration(repo, r) {
  if (!['draft', 'rejected', 'failed'].includes(r.status))
    throw new AppError('REGISTRATION_LOCKED', 'Already submitted.', 409);
  const data = json(r.data);
  const missing = missingFields(r.kind, data);
  if (missing.length)
    throw new AppError('REGISTRATION_INCOMPLETE', 'Fill in the missing details first.', 422, {
      details: { missing },
    });
  const ch = r.channel_id ? await db('channels').where({ id: r.channel_id }).first() : null;
  const patch = {
    submitted_at: new Date(),
    status: 'submitted',
    status_detail: null,
    decided_at: null,
  };
  if (!ch || ch.provider === 'demo') {
    await enqueue(
      'messaging.sms.review',
      { registrationId: r.id },
      { workspaceId: r.workspace_id, delayMs: 5000 },
    );
    patch.status_detail = 'Demo review: decided automatically in a few seconds.';
  } else if (ch.provider === 'twilio' && r.kind === 'toll_free') {
    const cfg = (await getSetting('messaging')).twilio;
    try {
      const res = await twilioTollfreeVerification(channelCredentials(ch), cfg, data);
      patch.external_ids = JSON.stringify({ verificationSid: res.id });
      patch.status = 'in_review';
      patch.status_detail = 'Sent to Twilio. Toll-free reviews usually take a few business days.';
    } catch (err) {
      patch.status = 'failed';
      patch.status_detail = `Twilio rejected the request: ${err.message}`.slice(0, 1000);
    }
  } else {
    patch.status_detail =
      'Queued for our team to register with the carriers. We’ll email you when it moves.';
  }
  await repo.table('sms_registrations').where({ id: r.id }).update(patch);
  return repo.table('sms_registrations').where({ id: r.id }).first();
}

registerJob('messaging.sms.review', async ({ registrationId }) => {
  const r = await db('sms_registrations').where({ id: registrationId }).first();
  if (!r || r.status !== 'submitted') return;
  const d = json(r.data);
  const reject = !/^https:\/\//.test(d.website);
  await db('sms_registrations')
    .where({ id: r.id })
    .update({
      status: reject ? 'rejected' : 'approved',
      decided_at: new Date(),
      status_detail: reject
        ? 'Rejected: carriers need a secure (https) website that describes how customers opt in.'
        : 'Approved (demo). Messages on this number now count as registered traffic.',
    });
  emitToWorkspace(r.workspace_id, 'sms_registration.updated', { id: r.public_id });
});
