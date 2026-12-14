/**
 * Voice webhooks for AI billing calls (D-079), mounted at /voice/billing before the receptionist's
 * routes. Each request is verified with the provider's signature (the demo driver only while Demo
 * Mode allows).
 *   POST /voice/billing/:id          the owner answered → opening + speech gather
 *   POST /voice/billing/:id/turn     what they said → reply
 *   POST /voice/billing/:id/status   call ended → duration, cost, summary
 */
import express from 'express';
import { db } from '../../db/knex.js';
import { env } from '../../config/env.js';
import { logger } from '../../lib/logger.js';
import { voiceDriver } from '../../adapters/voice/index.js';
import { getSetting, brandName } from '../platform/settings.service.js';
import * as T from '../receptionist/twiml.js';
import { opening, callTurn, finishOutreachCall, OWNER_CALL_PREF } from './outreach.js';

export const billingVoiceRouter = express.Router();
const form = express.urlencoded({
  extended: false,
  limit: '64kb',
  verify: (req, res, buf) => {
    req.rawBody = buf.toString('utf8');
  },
});
const base = () => env.APP_URL.replace(/\/$/, '');
const DIALECT = { telnyx: 'texml', signals: 'oneml', twilio: 'twiml', demo: 'twiml' };
const ENDED = ['completed', 'busy', 'no-answer', 'failed', 'canceled'];
const xml = (res, ...parts) => res.type('text/xml').send(T.response(...parts));

const handle = (fn) => async (req, res) => {
  try {
    await fn(req, res);
  } catch (err) {
    logger.error({ err, path: req.path }, 'billing call webhook failed');
    if (!res.headersSent) xml(res, T.say('Sorry, something went wrong. Goodbye.'), T.hangup());
  }
};

async function load(req, res) {
  const row = await db('billing_outreach')
    .where({ public_id: req.params.id, kind: 'call' })
    .first();
  if (!row) return void res.sendStatus(404);
  const driver = await voiceDriver(row.provider);
  const ok =
    driver &&
    (await driver.verifyWebhook({
      url: `${base()}${req.originalUrl}`,
      params: req.body ?? {},
      headers: req.headers,
      rawBody: req.rawBody ?? '',
    }));
  if (!ok) return void res.sendStatus(401);
  const M = T.markup(DIALECT[row.provider] ?? 'twiml', (await getSetting('voice')).ivr, 'en-US');
  return { row, M };
}

const turnUrl = (row) => `${base()}/voice/billing/${row.public_id}/turn`;

billingVoiceRouter.post(
  '/:id',
  form,
  handle(async (req, res) => {
    const ctx = await load(req, res);
    if (!ctx) return;
    const { row, M } = ctx;
    const b = req.body ?? {};
    if (b.CallStatus && ENDED.includes(b.CallStatus)) {
      await finishOutreachCall(row, {
        durationS: Number(b.CallDuration ?? 0),
        providerStatus: b.CallStatus,
      });
      return res.sendStatus(204);
    }
    if (b.AnsweredBy && /machine|fax/.test(b.AnsweredBy)) {
      const actions = JSON.parse(row.actions || '[]');
      await db('billing_outreach')
        .where({ id: row.id })
        .update({ actions: JSON.stringify([...actions, 'voicemail']) });
      return xml(
        res,
        M.say(
          row.reason === 'payment_received'
            ? `Hello, this is your AI assistant from ${await brandName()}. A customer just made a payment. We’ve emailed and texted you the details. Thank you.`
            : OWNER_CALL_PREF[row.reason]
              ? `Hello, this is your assistant from ${await brandName()}. We’re texting you the details. Thank you.`
              : `Hello, this is the billing assistant from ${await brandName()}. We’ve sent you a text about your account. Thank you.`,
        ),
        M.hangup(),
      );
    }
    const say = opening(row, await brandName());
    await db('billing_outreach')
      .where({ id: row.id })
      .update({
        answered_at: row.answered_at ?? new Date(),
        transcript: JSON.stringify([{ role: 'ai', text: say }]),
      });
    const keys = {
      keys: row.reason === 'payment_received' || Boolean(OWNER_CALL_PREF[row.reason]),
    };
    return xml(res, M.gather(say, turnUrl(row), keys), M.redirect(turnUrl(row)));
  }),
);

billingVoiceRouter.post(
  '/:id/turn',
  form,
  handle(async (req, res) => {
    const ctx = await load(req, res);
    if (!ctx) return;
    const { row, M } = ctx;
    const text = String(req.body?.SpeechResult ?? '').trim() || null;
    const digits = String(req.body?.Digits ?? '').trim() || null;
    const r = await callTurn(row, text, digits);
    if (r.action === 'hangup') return xml(res, M.say(r.say), M.hangup());
    const keys = {
      keys: row.reason === 'payment_received' || Boolean(OWNER_CALL_PREF[row.reason]),
    };
    return xml(res, M.gather(r.say, turnUrl(row), keys), M.redirect(turnUrl(row)));
  }),
);

billingVoiceRouter.post(
  '/:id/status',
  form,
  handle(async (req, res) => {
    const ctx = await load(req, res);
    if (!ctx) return;
    const b = req.body ?? {};
    if (b.CallStatus && ENDED.includes(b.CallStatus))
      await finishOutreachCall(ctx.row, {
        durationS: Number(b.CallDuration ?? 0),
        providerStatus: b.CallStatus,
      });
    res.sendStatus(204);
  }),
);
