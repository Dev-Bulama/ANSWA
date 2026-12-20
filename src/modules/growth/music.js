/**
 * Artist promos (D-172): artists and music producers upload songs; the dashboard picks the strongest part
 * (the loudest, most sustained 30 seconds, usually the chorus) and uploads it as a short MP3 preview. The
 * Growth Agent then pitches the artist to churches, event venues, concert and conference organisers, and
 * every email's button opens a public page (/m/:token) where they can play the preview and, if the artist
 * allows it, download it or the full song.
 *
 * Email apps (Gmail, Outlook) don't play audio inside an email, so the email carries a "Listen" button to
 * that page instead of a player; that is also what keeps it out of spam folders.
 *
 * Only shown to artists: `isArtist()` reads the workspace's industry, profile and the agent's offer.
 */
import crypto from 'node:crypto';
import { z } from 'zod';
import { db } from '../../db/knex.js';
import { env } from '../../config/env.js';
import { scoped } from '../../lib/tenantRepo.js';
import { newPublicId } from '../../lib/ids.js';
import { AppError } from '../../lib/errors.js';
import { readStored, signedUrl } from '../../adapters/storage/index.js';
import { storeUpload } from '../system/files.service.js';
import { themesIn } from './icp.js';

const json = (v) => (typeof v === 'string' ? JSON.parse(v) : (v ?? null));

export const MAX_TRACKS = 10;
const SONG_TYPES = [
  'audio/mpeg',
  'audio/wav',
  'audio/x-wav',
  'audio/mp4',
  'audio/x-m4a',
  'audio/aac',
  'audio/ogg',
];
const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp'];

/** True when this workspace is an artist, band, DJ, minister or music producer. */
export function isArtistText(...texts) {
  return themesIn(texts.filter(Boolean).join(' \n ')).includes('music');
}

export async function isArtist(ws, settings = null) {
  // Business type “Music Artist” (artists, producers, bands, DJs) always counts (D-172).
  if (ws.industry === 'music_artist') return true;
  const onboarding = json(ws.onboarding) ?? {};
  const profile = onboarding.profile ?? onboarding.site ?? {};
  let s = settings;
  if (!s) {
    const agent = await db('growth_agents').where({ workspace_id: ws.id }).first('settings');
    s = json(agent?.settings) ?? {};
  }
  return isArtistText(
    ws.industry,
    profile.description,
    profile.summary,
    profile.industry,
    s.offer,
    s.service,
  );
}

export const trackSchema = z.object({
  title: z.string().trim().min(1).max(160),
  artist: z.string().trim().max(120).optional(),
  genre: z.string().trim().max(60).optional(),
  description: z.string().trim().max(600).optional(),
  downloads: z.enum(['none', 'preview', 'full']).optional(),
  featured: z.boolean().optional(),
  durationS: z.coerce
    .number()
    .int()
    .min(0)
    .max(4 * 3600)
    .optional(),
  previewStartS: z.coerce
    .number()
    .int()
    .min(0)
    .max(4 * 3600)
    .optional(),
  previewLengthS: z.coerce.number().int().min(5).max(90).optional(),
});

export function trackUrl(t) {
  return `${env.APP_URL}/m/${t.share_token}`;
}

export function serializeTrack(t) {
  return {
    id: t.public_id,
    title: t.title,
    artist: t.artist,
    genre: t.genre,
    description: t.description,
    downloads: t.downloads,
    featured: Boolean(t.featured),
    durationS: t.duration_s,
    previewStartS: t.preview_start_s,
    previewLengthS: t.preview_length_s,
    hasPreview: Boolean(t.preview_file_id),
    hasSong: Boolean(t.song_file_id),
    hasCover: Boolean(t.cover_file_id),
    plays: t.plays,
    downloadCount: t.download_count,
    url: trackUrl(t),
    createdAt: t.created_at,
  };
}

async function trackFor(ws, id) {
  const t = await scoped(db, ws.id).table('growth_tracks').where({ public_id: id }).first();
  if (!t) throw new AppError('NOT_FOUND', 'Song not found', 404);
  return t;
}

export async function listTracks(ws) {
  const rows = await scoped(db, ws.id).table('growth_tracks').orderBy('id', 'desc');
  return rows.map(serializeTrack);
}

const columns = (b) => ({
  ...(b.title !== undefined ? { title: b.title } : {}),
  ...(b.artist !== undefined ? { artist: b.artist || null } : {}),
  ...(b.genre !== undefined ? { genre: b.genre || null } : {}),
  ...(b.description !== undefined ? { description: b.description || null } : {}),
  ...(b.downloads !== undefined ? { downloads: b.downloads } : {}),
  ...(b.durationS !== undefined ? { duration_s: b.durationS } : {}),
  ...(b.previewStartS !== undefined ? { preview_start_s: b.previewStartS } : {}),
  ...(b.previewLengthS !== undefined ? { preview_length_s: b.previewLengthS } : {}),
});

async function feature(ws, id) {
  await db('growth_tracks').where({ workspace_id: ws.id }).update({ featured: false });
  await db('growth_tracks').where({ workspace_id: ws.id, id }).update({ featured: true });
}

export async function createTrack(ws, body) {
  const repo = scoped(db, ws.id);
  const [{ n }] = await repo.table('growth_tracks').count({ n: '*' });
  if (Number(n) >= MAX_TRACKS)
    throw new AppError(
      'TOO_MANY_TRACKS',
      `You can keep up to ${MAX_TRACKS} songs. Delete one first.`,
      422,
    );
  const id = await repo.insert('growth_tracks', {
    public_id: newPublicId(),
    share_token: crypto.randomBytes(12).toString('base64url'),
    downloads: 'preview',
    ...columns(body),
    title: body.title,
  });
  const rowId = Array.isArray(id) ? id[0] : id;
  // The first song (or one marked) is the one the emails link to.
  if (body.featured !== false && (body.featured || Number(n) === 0)) await feature(ws, rowId);
  return serializeTrack(await db('growth_tracks').where({ id: rowId }).first());
}

export async function updateTrack(ws, id, body) {
  const t = await trackFor(ws, id);
  const patch = columns(body);
  if (Object.keys(patch).length) await db('growth_tracks').where({ id: t.id }).update(patch);
  if (body.featured) await feature(ws, t.id);
  return serializeTrack(await db('growth_tracks').where({ id: t.id }).first());
}

export async function deleteTrack(ws, id) {
  const t = await trackFor(ws, id);
  await db('growth_tracks').where({ id: t.id }).delete();
  if (t.featured) {
    const next = await scoped(db, ws.id).table('growth_tracks').orderBy('id', 'desc').first('id');
    if (next) await feature(ws, next.id);
  }
}

const KINDS = {
  preview: { column: 'preview_file_id', allowed: ['audio/mpeg'], maxBytes: 4 * 1024 * 1024 },
  song: { column: 'song_file_id', allowed: SONG_TYPES, maxBytes: 30 * 1024 * 1024 },
  cover: { column: 'cover_file_id', allowed: IMAGE_TYPES, maxBytes: 5 * 1024 * 1024 },
};

/** Attach the preview MP3, the full song or the cover picture. */
export async function uploadTrackFile(ws, user, id, kind, { buffer, filename }) {
  const k = KINDS[kind];
  if (!k) throw new AppError('BAD_KIND', 'Unknown file', 400);
  const t = await trackFor(ws, id);
  const stored = await storeUpload({
    buffer,
    filename: filename || `${kind}`,
    allowed: k.allowed,
    maxBytes: k.maxBytes,
    workspaceId: ws.id,
    userId: user?.id ?? null,
    purpose: `music:${kind}`,
  });
  const file = await db('files').where({ public_id: stored.id }).first('id');
  await db('growth_tracks')
    .where({ id: t.id })
    .update({ [k.column]: file.id });
  return serializeTrack(await db('growth_tracks').where({ id: t.id }).first());
}

/** The featured song's page for a prospect (the email button's destination), or null. */
export async function featuredTrackUrl(workspaceId, prospectToken = null) {
  const t = await db('growth_tracks')
    .where({ workspace_id: workspaceId, featured: true })
    .whereNotNull('preview_file_id')
    .first();
  if (!t) return null;
  return `${trackUrl(t)}${prospectToken ? `?r=${encodeURIComponent(prospectToken)}` : ''}`;
}

/** The featured song, for the email writer ("Listen to <title>"). */
export async function featuredTrack(workspaceId) {
  return db('growth_tracks')
    .where({ workspace_id: workspaceId, featured: true })
    .whereNotNull('preview_file_id')
    .first();
}

// ---------------------------------------------------------------- public page helpers

export async function trackByToken(token) {
  if (!/^[A-Za-z0-9_-]{10,40}$/.test(String(token))) return null;
  return db('growth_tracks').where({ share_token: token }).first();
}

export async function fileOf(fileId) {
  if (!fileId) return null;
  const f = await db('files').where({ id: fileId }).first();
  if (!f) return null;
  const data = await readStored(f.storage_key, f.driver);
  return data ? { data, mime: f.mime, filename: f.filename, key: f.storage_key } : null;
}

export async function countPlay(t) {
  await db('growth_tracks').where({ id: t.id }).increment('plays', 1);
}
export async function countDownload(t) {
  await db('growth_tracks').where({ id: t.id }).increment('download_count', 1);
}

export { signedUrl };
