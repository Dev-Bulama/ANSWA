import { Router } from 'express';
import path from 'node:path';
import {
  readStored,
  verifySignedUrl,
  assertKey,
  parseFilesPath,
} from '../../adapters/storage/index.js';
import { logger } from '../../lib/logger.js';
import { db } from '../../db/knex.js';
import { AppError, notFound } from '../../lib/errors.js';

/** GET /files/<key>: serves stored files; private keys need a valid signature. */
export const filesRouter = Router();

filesRouter.get('/*key', async (req, res) => {
  const { key, e, s } = parseFilesPath([].concat(req.params.key).join('/'), req.query);
  try {
    assertKey(key);
  } catch {
    throw notFound('File');
  }
  if (!verifySignedUrl(key, e, s)) {
    throw new AppError('LINK_EXPIRED', 'This file link has expired', 403);
  }
  const meta = await db('files').where({ storage_key: key }).first('mime', 'filename', 'driver');
  let data;
  try {
    data = await readStored(key, meta?.driver ?? null);
  } catch (err) {
    logger.error({ err: err.message, key, driver: meta?.driver }, 'stored file could not be read');
    throw new AppError(
      'STORAGE_READ_FAILED',
      `The file couldn’t be read from storage (${meta?.driver ?? 'unknown'}): ${err.message}`,
      502,
    );
  }
  if (!data) {
    logger.warn({ key, driver: meta?.driver }, 'stored file is missing');
    throw new AppError(
      'FILE_MISSING',
      meta
        ? 'This file is no longer in storage. It was probably deleted by an update before cloud storage was set up: upload or generate it again.'
        : 'File not found',
      404,
    );
  }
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
