import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { db, probeCapabilities, capabilities } from '../../src/db/knex.js';
import { enqueue, claim, fail, backoffMs, reapStale, retryJob } from '../../src/jobs/queue.js';
import { registerJob } from '../../src/jobs/registry.js';
import { createWorker } from '../../src/jobs/worker.js';
import { runDueTasks } from '../../src/jobs/scheduler.js';

describe('job queue', () => {
  beforeAll(async () => {
    await probeCapabilities();
  });
  beforeEach(async () => {
    await db('jobs').delete();
    await db('job_failures').delete();
  });

  it('computes exponential backoff with jitter and a 6h cap', () => {
    expect(backoffMs(1, () => 0.5)).toBe(30_000);
    expect(backoffMs(3, () => 0.5)).toBe(120_000);
    expect(backoffMs(30, () => 0.5)).toBe(6 * 3600_000);
    expect(backoffMs(2, () => 0)).toBe(48_000);
  });

  it('deduplicates by unique_key', async () => {
    expect(await enqueue('t.x', {}, { uniqueKey: 'same' })).toBeTruthy();
    expect(await enqueue('t.x', {}, { uniqueKey: 'same' })).toBeNull();
    expect(await db('jobs').count({ n: '*' }).first()).toEqual({ n: 1 });
  });

  it.each([true, false])('claims each due job exactly once (skipLocked=%s)', async (skip) => {
    const saved = capabilities.skipLocked;
    capabilities.skipLocked = skip;
    try {
      for (let i = 0; i < 6; i++) await enqueue('t.claim', { i }, { queue: 'q1' });
      await enqueue('t.claim', { later: true }, { queue: 'q1', delayMs: 60_000 });
      // Concurrent claimers must never get the same job…
      const [a, b] = await Promise.all([claim(['q1'], 4), claim(['q1'], 4)]);
      // …and whatever is left is picked up by the next poll; delayed jobs wait.
      const rest = await claim(['q1'], 10);
      const all = [...a, ...b, ...rest];
      const ids = all.map((j) => j.id);
      expect(new Set(ids).size).toBe(ids.length);
      expect(ids.length).toBe(6);
      expect(all.every((j) => j.status === 'running' && j.attempts === 1)).toBe(true);
    } finally {
      capabilities.skipLocked = saved;
    }
  });

  it('retries with backoff, then dead-letters after max_attempts', async () => {
    const id = await enqueue('t.fail', {}, { queue: 'q2', maxAttempts: 2 });
    let [job] = await claim(['q2']);
    expect(await fail(job, new Error('boom'))).toBe('retry');
    const after = await db('jobs').where({ id }).first();
    expect(after.status).toBe('pending');
    expect(new Date(after.run_at).getTime()).toBeGreaterThan(Date.now());
    await db('jobs')
      .where({ id })
      .update({ run_at: new Date(Date.now() - 1000) });
    [job] = await claim(['q2']);
    expect(await fail(job, new Error('boom again'))).toBe('dead');
    expect((await db('jobs').where({ id }).first()).status).toBe('dead');
    expect(await db('job_failures').where({ job_id: id }).count({ n: '*' }).first()).toEqual({
      n: 2,
    });
    expect(await retryJob(id)).toBe(1);
    expect((await db('jobs').where({ id }).first()).status).toBe('pending');
  });

  it('permanent errors skip retries', async () => {
    const id = await enqueue('t.perm', {}, { queue: 'q3' });
    const [job] = await claim(['q3']);
    expect(await fail(job, Object.assign(new Error('bad request'), { permanent: true }))).toBe(
      'dead',
    );
    expect((await db('jobs').where({ id }).first()).status).toBe('dead');
  });

  it('reaps jobs stuck in running past their timeout', async () => {
    const id = await enqueue('t.stuck', {}, { queue: 'q4', timeoutS: 1 });
    await claim(['q4']);
    await db('jobs')
      .where({ id })
      .update({ locked_at: new Date(Date.now() - 10_000) });
    expect(await reapStale()).toBe(1);
    expect((await db('jobs').where({ id }).first()).status).toBe('pending');
  });

  it('worker runs registered handlers and records results', async () => {
    const seen = [];
    registerJob('t.ok', async (p) => seen.push(p.n));
    registerJob('t.bad', async () => {
      throw new Error('nope');
    });
    await enqueue('t.ok', { n: 1 });
    await enqueue('t.ok', { n: 2 });
    await enqueue('t.bad', {}, { maxAttempts: 1 });
    await enqueue('t.unknown', {});
    const worker = createWorker({ queues: { default: 2 } });
    await worker.drain();
    expect(seen.sort()).toEqual([1, 2]);
    const statuses = Object.fromEntries(
      (await db('jobs').select('name', 'status')).map((j) => [j.name, j.status]),
    );
    expect(statuses['t.bad']).toBe('dead');
    expect(statuses['t.unknown']).toBe('dead');
  });

  it('wakes an idle worker as soon as a job is enqueued', async () => {
    let done;
    const ran = new Promise((r) => (done = r));
    registerJob('t.wake', async () => done(Date.now()));
    // Idle back-off of 5 s: without the wake-up the job would wait for the next poll.
    const worker = createWorker({ queues: { default: 1 }, minDelay: 5000, maxDelay: 5000 });
    worker.start();
    try {
      await new Promise((r) => setTimeout(r, 300)); // first (empty) tick done, now sleeping 5 s
      const t0 = Date.now();
      await enqueue('t.wake', {});
      const at = await Promise.race([ran, new Promise((r) => setTimeout(() => r(null), 3000))]);
      expect(at).not.toBeNull();
      expect(at - t0).toBeLessThan(1500);
    } finally {
      await worker.stop();
    }
  });

  it('scheduler enqueues each task once per time bucket', async () => {
    const now = new Date();
    const first = await runDueTasks('scheduler', now);
    const second = await runDueTasks('tick', now);
    expect(first).toContain('system.heartbeat');
    expect(second).toEqual([]);
    const row = await db('cron_runs').where({ task: 'system.heartbeat' }).first();
    expect(row.source).toBe('tick');
  });
});
