/**
 * D-222: what kitchen printers call (mounted at /print, no session or CSRF: the secret token in the
 * URL is the proof). Star CloudPRNT at /print/star/:token, Epson Server Direct Print at /print/epson/:token.
 */
import express from 'express';
import { db } from '../../db/knex.js';
import {
  epsonDocument,
  markDone,
  markSent,
  nextJob,
  parseEpsonResponse,
  printerByToken,
  seen,
} from './printers.js';

export const printRouter = express.Router();

const json = express.json({ limit: '32kb', type: () => true });
const form = express.urlencoded({ extended: false, limit: '64kb', type: () => true });

async function printer(req, res, kind) {
  const p = await printerByToken(kind, req.params.token);
  if (!p) res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Unknown printer' } });
  return p;
}

// ---- Star CloudPRNT ----
printRouter.post('/star/:token', json, async (req, res) => {
  const p = await printer(req, res, 'star');
  if (!p) return;
  await seen(p, req.body?.statusCode ?? req.body?.status ?? null);
  const job = await nextJob(p);
  res.json(
    job
      ? { jobReady: true, mediaTypes: ['text/plain'], jobToken: String(job.id) }
      : { jobReady: false },
  );
});

printRouter.get('/star/:token', async (req, res) => {
  const p = await printer(req, res, 'star');
  if (!p) return;
  const job = await nextJob(p);
  if (!job || (req.query.token && String(req.query.token) !== String(job.id)))
    return res.status(404).end();
  await markSent(job);
  res.type('text/plain; charset=utf-8').set('X-Star-Cut', 'full; feed=true').send(job.body);
});

printRouter.delete('/star/:token', async (req, res) => {
  const p = await printer(req, res, 'star');
  if (!p) return;
  const code = String(req.query.code ?? '200');
  // Without a job token (older firmware), the confirmation is for the job we last handed out.
  let jobId = req.query.token;
  if (!jobId) {
    jobId = (
      await db('print_jobs')
        .where({ printer_id: p.id, status: 'sent' })
        .orderBy('sent_at', 'desc')
        .first('id')
    )?.id;
  }
  await markDone(p, jobId, code.startsWith('2'), code);
  res.status(200).end();
});

// ---- Epson Server Direct Print ----
printRouter.post('/epson/:token', form, async (req, res) => {
  const p = await printer(req, res, 'epson');
  if (!p) return;
  const type = String(req.body?.ConnectionType ?? '');
  if (type === 'SetResponse') {
    await seen(p, 'ok');
    for (const r of parseEpsonResponse(req.body?.ResponseFile))
      if (r.jobId) await markDone(p, r.jobId, r.ok, r.code);
    return res.status(200).end();
  }
  await seen(p, req.body?.Name ? `ok (${String(req.body.Name).slice(0, 60)})` : 'ok');
  const job = await nextJob(p);
  if (!job) return res.status(200).end();
  await markSent(job);
  res.type('text/xml; charset=utf-8').send(epsonDocument(job));
});
