/**
 * Upload handling: magic-byte MIME detection, allow-list, size limit, random
 * names. Files are stored through the storage adapter (outside the web root)
 * and recorded in `files`.
 */
import { fileTypeFromBuffer } from 'file-type';
import { resolveStorage, signedUrl } from '../../adapters/storage/index.js';
import { db } from '../../db/knex.js';
import { newPublicId } from '../../lib/ids.js';
import { randomToken } from '../../lib/crypto.js';
import { AppError } from '../../lib/errors.js';

export const IMAGE_TYPES = [
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
  'image/x-icon',
  'image/svg+xml',
];

function looksLikeSafeSvg(buf) {
  const s = buf.toString('utf8', 0, Math.min(buf.length, 200_000));
  if (!/^\s*(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*<svg[\s>]/i.test(s)) return false;
  // Reject active content in SVGs (script, event handlers, external refs).
  return !/<script|on[a-z]+\s*=|javascript:|<foreignObject|xlink:href\s*=\s*["']?(?!#)/i.test(s);
}

/**
 * @param {{buffer: Buffer, filename: string, allowed: string[], maxBytes: number,
 *   workspaceId?: number|null, userId?: number|null, purpose?: string, visibility?: 'public'|'private'}} input
 */
export async function storeUpload({
  buffer,
  filename,
  allowed,
  maxBytes,
  workspaceId = null,
  userId = null,
  purpose = null,
  visibility = 'private',
  forceMime = null,
}) {
  if (!buffer?.length) throw new AppError('EMPTY_FILE', 'The file is empty', 400);
  if (buffer.length > maxBytes) {
    throw new AppError(
      'FILE_TOO_LARGE',
      `Files must be under ${Math.round(maxBytes / 1024 / 1024)} MB`,
      413,
    );
  }
  let mime = (await fileTypeFromBuffer(buffer))?.mime;
  // Callers that already validated the content (e.g. text/CSV, Office files) pass the final type.
  if (forceMime && (!mime || allowed.includes(mime))) mime = forceMime;
  if (!mime && allowed.includes('image/svg+xml') && looksLikeSafeSvg(buffer))
    mime = 'image/svg+xml';
  if (!mime || (!allowed.includes(mime) && mime !== forceMime)) {
    throw new AppError('FILE_TYPE', 'That file type is not allowed', 415, { details: { allowed } });
  }
  const ext =
    {
      'image/png': 'png',
      'image/jpeg': 'jpg',
      'image/webp': 'webp',
      'image/gif': 'gif',
      'image/x-icon': 'ico',
      'image/svg+xml': 'svg',
      'application/pdf': 'pdf',
      'audio/mpeg': 'mp3',
      'audio/wav': 'wav',
      'audio/x-wav': 'wav',
      'audio/mp4': 'm4a',
      'audio/x-m4a': 'm4a',
      'audio/aac': 'aac',
      'audio/ogg': 'ogg',
      'audio/webm': 'webm',
    }[mime] ?? 'bin';
  const scope = workspaceId ? `w${workspaceId}` : 'platform';
  const folder =
    String(purpose ?? 'misc')
      .split(':')[0]
      .replace(/[^a-z0-9_-]/gi, '-') || 'misc';
  const key = `${visibility === 'public' ? 'public/' : ''}${scope}/${folder}/${randomToken(16)}.${ext}`;
  const storage = await resolveStorage();
  await storage.put(key, buffer, { contentType: mime });
  const publicId = newPublicId();
  await db('files').insert({
    public_id: publicId,
    workspace_id: workspaceId,
    driver: storage.name,
    storage_key: key,
    filename: String(filename || `upload.${ext}`).slice(0, 255),
    mime,
    size: buffer.length,
    purpose,
    created_by: userId,
  });
  return { id: publicId, key, mime, size: buffer.length, url: signedUrl(key) };
}
