/** /api/referrals: the signed-in user's referral link, earnings and payout requests. */
import { Router } from 'express';
import { z } from 'zod';
import { requireAuth } from '../../middleware/auth.js';
import { validate } from '../../middleware/validate.js';
import * as svc from './service.js';

export const referralsRouter = Router();
referralsRouter.use(requireAuth());

referralsRouter.get('/', async (req, res) => {
  res.json(await svc.summary(req.ctx.user.id));
});

referralsRouter.post(
  '/payouts',
  validate({
    body: z.object({
      currency: z.enum(['NGN', 'USD']),
      bankName: z.string().trim().min(2).max(120),
      accountNumber: z
        .string()
        .trim()
        .regex(/^[0-9A-Za-z -]{6,34}$/, 'Enter a valid account number'),
      accountName: z.string().trim().min(2).max(120),
    }),
  }),
  async (req, res) => {
    const p = await svc.requestPayout(req.ctx.user.id, req.valid.body);
    res.status(201).json({ payout: svc.serializePayout(p) });
  },
);
