/**
 * Background image generations (D-122). A detailed flyer (art-direction brief, then a high-quality
 * image) can take a minute or two, longer than the hosting proxy keeps one request open; it then
 * answers with its own HTML error page. So the dashboard starts a generation, gets an id at once,
 * and checks back until the images are ready. Credits are spent and refunded inside the image
 * functions exactly as before.
 */
import { db } from '../../db/knex.js';
import { enqueue } from '../../jobs/queue.js';
import { registerJob } from '../../jobs/registry.js';
import { AppError, notFound } from '../../lib/errors.js';
import { newPublicId } from '../../lib/ids.js';
import { logger } from '../../lib/logger.js';
import * as images from './images.js';

const json = (v) => (typeof v === 'string' ? JSON.parse(v) : (v ?? null));
/** A generation still "running" after this long was interrupted (server restart). */
const STALE_MS = 12 * 60_000;

/** Arguments for "more like this": same prompt, design type, references and contact choice. */
export function variationArgs(item, n) {
  const {
    baseFileId: _b,
    brief: _br,
    designed: _d,
    copy: _c,
    references = [],
    useLogo = false,
    contact,
    ...o
  } = json(item.overlay) ?? {};
  return {
    prompt: item.prompt,
    preset: item.preset,
    style: item.style,
    format: item.format,
    overlay: o.headline ? o : null,
    references,
    useLogo,
    contact,
    n,
    parent: item,
  };
}

/** Do the work of one generation (also used by the synchronous API routes). Returns items. */
export async function runGeneration(ws, user, kind, request) {
  if (kind === 'generate') return images.generateImages(ws, user, request);
  const item = await db('content_items')
    .where({ public_id: request.itemId, workspace_id: ws.id, kind: 'image' })
    .first();
  if (!item) throw notFound('Image');
  if (kind === 'variations') return images.generateImages(ws, user, variationArgs(item, request.n));
  if (kind === 'edit') return [await images.editImage(ws, user, item, request.prompt)];
  throw new AppError('BAD_KIND', 'Unknown generation kind', 400);
}

/** Queue a generation and return its id straight away. */
export async function startGeneration(ws, user, kind, request) {
  const publicId = newPublicId();
  const [id] = await db('content_generations').insert({
    public_id: publicId,
    workspace_id: ws.id,
    user_id: user?.id ?? null,
    kind,
    status: 'pending',
    request: JSON.stringify(request),
  });
  // One attempt only: a retry would spend credits twice.
  await enqueue(
    'content.images.generate',
    { id },
    { queue: 'ai', maxAttempts: 1, timeoutS: 600, workspaceId: ws.id },
  );
  return { id: publicId, status: 'pending' };
}

function errorOf(err) {
  if (err instanceof AppError)
    return {
      code: err.code,
      message: err.message,
      status: err.status,
      details: err.details ?? null,
      cta: err.cta ?? null,
    };
  return {
    code: 'IMAGE_FAILED',
    message: 'Something went wrong while creating the image. Your credits were not used.',
    status: 500,
  };
}

registerJob('content.images.generate', async ({ id }) => {
  const gen = await db('content_generations').where({ id }).first();
  if (!gen) return;
  if (gen.status !== 'pending') {
    // Picked up again after a restart: don't run (and charge) twice.
    if (gen.status === 'running')
      await db('content_generations')
        .where({ id })
        .update({
          status: 'failed',
          finished_at: new Date(),
          error: JSON.stringify({
            code: 'INTERRUPTED',
            message: 'The server restarted while creating this image. Please try again.',
            status: 503,
          }),
        });
    return;
  }
  await db('content_generations')
    .where({ id })
    .update({ status: 'running', started_at: new Date() });
  try {
    const ws = await db('workspaces').where({ id: gen.workspace_id }).first();
    const user = gen.user_id ? await db('users').where({ id: gen.user_id }).first() : null;
    const items = await runGeneration(ws, user, gen.kind, json(gen.request));
    await db('content_generations')
      .where({ id })
      .update({
        status: 'done',
        finished_at: new Date(),
        item_ids: JSON.stringify(items.map((i) => i.public_id)),
      });
  } catch (err) {
    if (!(err instanceof AppError) || err.status >= 500)
      logger.warn({ err: err?.message, generation: gen.public_id }, 'image generation failed');
    await db('content_generations')
      .where({ id })
      .update({ status: 'failed', finished_at: new Date(), error: JSON.stringify(errorOf(err)) });
  }
});

/** Where a generation is: { id, status, items?, error? } (items as content_items rows). */
export async function getGeneration(ws, publicId) {
  const gen = await db('content_generations')
    .where({ public_id: publicId, workspace_id: ws.id })
    .first();
  if (!gen) throw notFound('Generation');
  const since = new Date(gen.started_at ?? gen.created_at).getTime();
  if ((gen.status === 'running' || gen.status === 'pending') && Date.now() - since > STALE_MS) {
    const error = {
      code: 'INTERRUPTED',
      message: 'Creating this image took too long. Please try again.',
      status: 504,
    };
    await db('content_generations')
      .where({ id: gen.id })
      .update({ status: 'failed', finished_at: new Date(), error: JSON.stringify(error) });
    return { id: publicId, kind: gen.kind, status: 'failed', items: [], error };
  }
  const ids = json(gen.item_ids) ?? [];
  const items = ids.length
    ? await db('content_items').where({ workspace_id: ws.id }).whereIn('public_id', ids)
    : [];
  items.sort((a, b) => ids.indexOf(a.public_id) - ids.indexOf(b.public_id));
  return { id: publicId, kind: gen.kind, status: gen.status, items, error: json(gen.error) };
}
