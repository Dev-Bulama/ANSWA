/**
 * In-process domain event bus. Modules emit facts ("member.invited",
 * "order.paid"); listeners in other modules react, usually by enqueuing jobs.
 * Listener errors are logged, never thrown back to the emitter.
 */
import { logger } from './logger.js';

const listeners = new Map();

export function on(event, handler) {
  if (!listeners.has(event)) listeners.set(event, new Set());
  listeners.get(event).add(handler);
  return () => listeners.get(event)?.delete(handler);
}

export async function emit(event, payload) {
  const handlers = [...(listeners.get(event) ?? []), ...(listeners.get('*') ?? [])];
  await Promise.all(
    handlers.map(async (h) => {
      try {
        await h(payload, event);
      } catch (err) {
        logger.error({ err, event }, 'event listener failed');
      }
    }),
  );
}
