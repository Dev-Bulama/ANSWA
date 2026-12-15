/**
 * Profile pictures (people and AI assistants): any photo (PNG, JPG, WebP, GIF, up to 8 MB) is turned
 * upright, cropped square around the most interesting part, shrunk to 256 px and re-encoded as WebP,
 * which also drops EXIF data such as GPS location. Stored as a public file so the link never expires.
 */
import express from 'express';
import sharp from 'sharp';
import { AppError } from './errors.js';
import { storeUpload } from '../modules/system/files.service.js';

/** Body parser for a raw photo upload. */
export const rawPhoto = express.raw({ type: () => true, limit: '8mb' });

/** Square, shrink and store a photo; returns the public URL (/files/public/...). */
export async function storeAvatar(buffer, { userId = null, workspaceId = null } = {}) {
  if (!Buffer.isBuffer(buffer) || !buffer.length)
    throw new AppError('EMPTY_FILE', 'Choose a photo to upload', 400);
  let square;
  try {
    square = await sharp(buffer, { failOn: 'error', limitInputPixels: 40_000_000 })
      .rotate()
      .resize(256, 256, { fit: 'cover', position: 'attention' })
      .webp({ quality: 85 })
      .toBuffer();
  } catch {
    throw new AppError('FILE_TYPE', 'That doesn’t look like a photo. Try a PNG or JPG.', 415);
  }
  const stored = await storeUpload({
    buffer: square,
    filename: 'avatar.webp',
    allowed: ['image/webp'],
    maxBytes: 2 * 1024 * 1024,
    userId,
    workspaceId,
    purpose: 'avatar',
    visibility: 'public',
  });
  return stored.url;
}
