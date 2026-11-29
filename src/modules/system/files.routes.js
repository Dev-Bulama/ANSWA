import { Router } from 'express';
import path from 'node:path';
import { resolveStorage, verifySignedUrl, assertKey } from '../../adapters/storage/index.js';
import { db } from '../../db/knex.js';
import { AppError, notFound } from '../../lib/errors.js';

/** GET /files/<key>: serves stored files; private keys need a valid signature. */
export const filesRouter = Router();

filesRouter.get('/*key', async (req, res) => {
  const key = [].concat(req.params.key).join('/');
  try {
    assertKey(key);
  } catch {
    throw notFound('File');
  }
  if (!verifySignedUrl(key, req.query.e, req.query.s)) {
    throw new AppError('LINK_EXPIRED', 'This file link has expired', 403);
  }
  const storage = await resolveStorage();
  const data = await storage.get(key);
  if (!data) throw notFound('File');
  const meta = await db('files').where({ storage_key: key }).first('mime', 'filename');
  res.set('Content-Type', meta?.mime ?? 'application/octet-stream');
  res.set('X-Content-Type-Options', 'nosniff');
  res.set(
    'Content-Security-Policy',
    "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox",
  );
  res.set(
    'Cache-Control',
    key.startsWith('public/') ? 'public, max-age=86400' : 'private, max-age=300',
  );
  if (meta?.filename && !/^image\//.test(meta.mime)) {
    res.set(
      'Content-Disposition',
      `attachment; filename="${path.basename(meta.filename).replace(/"/g, '')}"`,
    );
  }
  res.send(data);
});
