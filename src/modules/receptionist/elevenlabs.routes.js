/**
 * ElevenLabs webhooks (D-217), mounted at /voice/el before /voice:
 *
 *   POST /voice/el/:token/tool/:name   tool calls during a call (token = the business's agent secret)
 *   POST /voice/el/events              post-call webhook (ElevenLabs-Signature, platform secret)
 */
import express from 'express';
import { logger } from '../../lib/logger.js';
import { getSecret } from '../platform/settings.service.js';
import { verifyElevenLabsSignature } from '../../adapters/voice/elevenlabs.js';
import { handleTool, postCallEvent } from './ai-phone.js';

export const elevenLabsRouter = express.Router();
const body = express.json({
  limit: '2mb',
  verify: (req, res, buf) => {
    req.rawBody = buf.toString('utf8');
  },
});

elevenLabsRouter.post('/:token/tool/:name', body, async (req, res) => {
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(req.params.token)) return res.status(404).json({});
  try {
    res.json(await handleTool(req.params.token, req.params.name, req.body ?? {}, req.headers));
  } catch (err) {
    if (err.status === 404) return res.status(404).json({ result: { error: 'Unknown tool' } });
    logger.warn({ err: err.message }, 'elevenlabs tool webhook failed');
    res.json({ result: { error: 'That didn’t work. Apologise and offer to take a message.' } });
  }
});

elevenLabsRouter.post('/events', body, async (req, res) => {
  const secret = await getSecret('voice.elevenlabs.webhookSecret');
  if (!verifyElevenLabsSignature(req.rawBody ?? '', req.get('elevenlabs-signature'), secret))
    return res.status(401).json({ error: 'bad signature' });
  try {
    await postCallEvent(req.body);
  } catch (err) {
    // Answer 200 anyway: the 5-minute sync picks the conversation up.
    logger.warn({ err: err.message }, 'elevenlabs post-call event failed');
  }
  res.json({ ok: true });
});
