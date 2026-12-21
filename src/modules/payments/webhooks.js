/**
 * Payment gateway webhooks: /webhooks/payments/:provider/:account.
 * Raw body for signature checks; each event is stored once and the payment
 * is re-verified with the provider before it's trusted (D-059).
 */
import express from 'express';
import { db } from '../../db/knex.js';
import { logger } from '../../lib/logger.js';
import { rateLimit } from '../../middleware/rateLimit.js';
import { paymentDriver } from '../../adapters/payments/index.js';
import { handleWebhook } from './service.js';

export const paymentWebhooksRouter = express.Router();
paymentWebhooksRouter.use(rateLimit({ name: 'pay-webhooks', limit: 600, windowSec: 60 }));

paymentWebhooksRouter.post(
  '/:provider/:account',
  express.raw({ type: '*/*', limit: '1mb' }),
  async (req, res) => {
    try {
      const account = await db('payment_accounts')
        .where({ public_id: String(req.params.account), provider: String(req.params.provider) })
        .first();
      if (!account) return res.sendStatus(404);
      const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.from('');
      const driver = await paymentDriver(account);
      const headers = Object.fromEntries(
        Object.entries(req.headers).map(([k, v]) => [k.toLowerCase(), Array.isArray(v) ? v[0] : v]),
      );
      // PayPal checks with an API call (async); the others answer at once.
      if (!(await driver.verifySignature(raw, headers))) return res.sendStatus(401);
      await handleWebhook(account.provider, account, JSON.parse(raw.toString('utf8') || '{}'));
      res.sendStatus(200);
    } catch (err) {
      logger.error({ err, provider: req.params.provider }, 'payment webhook failed');
      res.sendStatus(500); // the gateway retries
    }
  },
);
