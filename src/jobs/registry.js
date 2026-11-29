/**
 * Job name → handler. Modules register their handlers at import time
 * (src/jobs/handlers.js imports every module's jobs).
 */
const handlers = new Map();

/**
 * @param {string} name
 * @param {(payload: any, job: any) => Promise<void>} handler
 */
export function registerJob(name, handler) {
  handlers.set(name, handler);
}

export function getHandler(name) {
  return handlers.get(name);
}

export function registeredJobs() {
  return [...handlers.keys()];
}
