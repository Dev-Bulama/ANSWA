/**
 * Business routes for AI phone calling (D-217). Registered from registerReceptionistRoutes.
 *
 *   GET    /receptionist/ai-phone                    status, checklist, options, wallet, lines
 *   POST   /receptionist/ai-phone/plan               answers → prices + steps to approve
 *   GET    /receptionist/ai-phone/:activationId      progress
 *   POST   /receptionist/ai-phone/:activationId/approve
 *   POST   /receptionist/ai-phone/check-sip          "Test connection" for an own provider
 *   POST   /receptionist/ai-phone/call               place a call with the AI
 *   POST   /receptionist/ai-phone/sync               update the AI agent now
 *   DELETE /receptionist/ai-phone/elevenlabs         stop using the business's own ElevenLabs key
 *   GET    /receptionist/wallet  ·  POST /receptionist/wallet/top-up
 */
import { z } from 'zod';
import { validate } from '../../middleware/validate.js';
import { requirePermission } from '../../middleware/tenant.js';
import { audit } from '../../lib/audit.js';
import { checkSipHost, cleanSipHost, validSipHost } from '../../adapters/voice/sip-providers.js';
import * as ai from './ai-phone.js';
import { topUp, topUpChoices, walletHistory, walletOf } from './voice-wallet.js';

const WS = z.object({ ws: z.string() });
const AP = WS.extend({ activationId: z.string().length(26) });
const sip = z.object({
  host: z.string().trim().max(190).optional(),
  port: z.coerce.number().int().min(1).max(65535).optional(),
  transport: z.enum(['udp', 'tcp', 'tls']).optional(),
  username: z.string().trim().max(120).optional(),
  password: z.string().max(200).optional(),
});

export function registerAiPhoneRoutes(r) {
  r.get(
    '/receptionist/ai-phone',
    requirePermission('workspace.read'),
    validate({ params: WS }),
    async (req, res) => res.json(await ai.phoneStatus(req.ctx.workspace)),
  );

  r.post(
    '/receptionist/ai-phone/plan',
    requirePermission('channels.manage'),
    validate({
      params: WS,
      body: z.object({
        mode: z.enum(['platform', 'own']),
        providerKey: z.string().trim().max(40).optional(),
        providerName: z.string().trim().max(80).optional(),
        e164: z.string().trim().max(32).optional(),
        sip: sip.optional(),
        elevenlabsKey: z.string().trim().min(10).max(200).optional(),
        testNumber: z.string().trim().max(32).optional(),
      }),
    }),
    async (req, res) => {
      const activation = await ai.planActivation(req.ctx.workspace, req.ctx.user, req.valid.body);
      res.status(201).json({ activation });
    },
  );

  r.post(
    '/receptionist/ai-phone/check-sip',
    requirePermission('channels.manage'),
    validate({ params: WS, body: sip }),
    async (req, res) => {
      const host = cleanSipHost(req.valid.body.host);
      if (!validSipHost(host))
        return res.json({ ok: false, detail: 'Enter the SIP host, e.g. sip.provider.com' });
      res.json(await checkSipHost({ ...req.valid.body, host }));
    },
  );

  r.post(
    '/receptionist/ai-phone/call',
    requirePermission('inbox.reply'),
    validate({
      params: WS,
      body: z.object({
        to: z.string().trim().min(5).max(32),
        numberId: z.string().length(26).optional(),
      }),
    }),
    async (req, res) => {
      const call = await ai.aiCall(req.ctx.workspace, req.ctx.user, {
        to: req.valid.body.to,
        numberId: req.valid.body.numberId ?? null,
        purpose: 'manual',
      });
      await audit(req, 'receptionist.ai_call', { targetType: 'call', targetId: call.public_id });
      res.status(201).json({ call: { id: call.public_id, status: call.status } });
    },
  );

  r.post(
    '/receptionist/ai-phone/sync',
    requirePermission('settings.manage'),
    validate({ params: WS }),
    async (req, res) => {
      await ai.syncAgent(req.ctx.workspace);
      res.json(await ai.phoneStatus(req.ctx.workspace));
    },
  );

  r.delete(
    '/receptionist/ai-phone/elevenlabs',
    requirePermission('channels.manage'),
    validate({ params: WS }),
    async (req, res) => {
      await ai.disconnectOwnElevenLabs(req.ctx.workspace);
      await audit(req, 'receptionist.elevenlabs.disconnect', {
        targetType: 'workspace',
        targetId: req.ctx.workspace.public_id,
      });
      res.json(await ai.phoneStatus(req.ctx.workspace));
    },
  );

  r.get(
    '/receptionist/ai-phone/:activationId',
    requirePermission('workspace.read'),
    validate({ params: AP }),
    async (req, res) =>
      res.json({
        activation: await ai.getActivation(req.ctx.workspace, req.valid.params.activationId),
      }),
  );

  r.post(
    '/receptionist/ai-phone/:activationId/approve',
    requirePermission('channels.manage'),
    validate({ params: AP }),
    async (req, res) => {
      const activation = await ai.approveActivation(
        req.ctx.workspace,
        req.ctx.user,
        req.valid.params.activationId,
      );
      await audit(req, 'receptionist.ai_phone.approve', {
        targetType: 'voice_activation',
        targetId: activation.id,
        meta: { mode: activation.mode, quote: activation.quote },
      });
      res.json({ activation });
    },
  );

  r.get(
    '/receptionist/wallet',
    requirePermission('workspace.read'),
    validate({ params: WS }),
    async (req, res) => {
      const ws = req.ctx.workspace;
      res.json({
        wallet: await walletOf(ws),
        topUps: await topUpChoices(ws),
        history: await walletHistory(ws),
      });
    },
  );

  r.post(
    '/receptionist/wallet/top-up',
    requirePermission('billing.manage'),
    validate({ params: WS, body: z.object({ amount: z.number().int().positive() }) }),
    async (req, res) => {
      const r2 = await topUp(req.ctx.workspace, req.valid.body.amount);
      await audit(req, 'receptionist.wallet.topup', {
        targetType: 'invoice',
        targetId: r2.invoice.public_id,
      });
      res.status(201).json({ ...r2, invoice: { id: r2.invoice.public_id } });
    },
  );
}
