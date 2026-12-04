/**
 * In-process worker loop. Each queue has its own concurrency. Polling adapts:
 * fast while jobs are flowing, slow when idle.
 */
import { claim, complete, fail, reapStale, onJobDue } from './queue.js';
import { getHandler } from './registry.js';
import { logger } from '../lib/logger.js';

export const QUEUE_CONCURRENCY = { default: 4, ai: 4, crawl: 2, scan: 2, email: 4, campaign: 2 };

export function createWorker({ queues = QUEUE_CONCURRENCY, minDelay = 250, maxDelay = 5000 } = {}) {
  const active = Object.fromEntries(Object.keys(queues).map((q) => [q, 0]));
  let running = false;
  let timer = null;
  let delay = minDelay;
  let lastReap = 0;
  const inflight = new Set();

  async function runJob(job) {
    const handler = getHandler(job.name);
    const payload = typeof job.payload === 'string' ? JSON.parse(job.payload) : job.payload;
    try {
      if (!handler)
        throw Object.assign(new Error(`No handler for job ${job.name}`), { permanent: true });
      await handler(payload ?? {}, job);
      await complete(job.id);
    } catch (err) {
      const outcome = await fail(job, err).catch(() => 'error');
      logger.warn(
        { jobId: job.id, name: job.name, attempt: job.attempts, outcome, err: err?.message },
        'job failed',
      );
    }
  }

  /** Run one polling cycle. Returns the number of jobs started. */
  async function tick() {
    if (Date.now() - lastReap > 60_000) {
      lastReap = Date.now();
      await reapStale().catch((err) => logger.error({ err }, 'reap failed'));
    }
    let started = 0;
    for (const [queue, max] of Object.entries(queues)) {
      const free = max - active[queue];
      if (free <= 0) continue;
      const jobs = await claim([queue], free);
      for (const job of jobs) {
        started++;
        active[queue]++;
        const p = runJob(job).finally(() => {
          active[queue]--;
          inflight.delete(p);
        });
        inflight.add(p);
      }
    }
    return started;
  }

  let looping = false;
  let woken = false;
  let unsubscribe = null;

  async function loop() {
    if (!running) return;
    looping = true;
    woken = false;
    try {
      const n = await tick();
      // A job enqueued during the tick (e.g. inside a transaction that just committed) runs soon.
      delay = n > 0 || woken ? minDelay : Math.min(maxDelay, delay * 2);
    } catch (err) {
      logger.error({ err }, 'worker tick failed');
      delay = maxDelay;
    }
    looping = false;
    if (running) timer = setTimeout(loop, delay);
  }

  /** A job is due now: run a tick straight away instead of waiting out the idle back-off. */
  function wake() {
    if (!running) return;
    if (looping) {
      woken = true;
      return;
    }
    clearTimeout(timer);
    delay = minDelay;
    timer = setTimeout(loop, 0);
  }

  return {
    start() {
      if (running) return;
      running = true;
      unsubscribe = onJobDue(wake);
      loop();
      logger.info({ queues }, 'job worker started');
    },
    async stop() {
      running = false;
      unsubscribe?.();
      clearTimeout(timer);
      await Promise.allSettled([...inflight]);
    },
    tick,
    /** Run ticks until the queue is drained (tests / cron tick). */
    async drain(maxRounds = 50) {
      for (let i = 0; i < maxRounds; i++) {
        const n = await tick();
        await Promise.allSettled([...inflight]);
        if (n === 0) return;
      }
    },
  };
}
