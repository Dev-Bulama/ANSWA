/**
 * MySQL-backed job queue (ARCHITECTURE.md §7).
 * - claim with SELECT … FOR UPDATE SKIP LOCKED, or an optimistic UPDATE fallback
 * - exponential backoff with jitter, dead-letter after max_attempts
 * - unique_key for idempotent enqueues
 */
import os from 'node:os';
import { db, capabilities } from '../db/knex.js';

export const WORKER_ID = `${os.hostname()}:${process.pid}`.slice(0, 64);

/**
 * Enqueue a job. Returns the job id, or null if a job with the same unique_key exists.
 * @param {string} name
 * @param {object} payload
 * @param {{queue?: string, runAt?: Date, delayMs?: number, priority?: number, maxAttempts?: number,
 *   uniqueKey?: string, workspaceId?: number, timeoutS?: number, trx?: import('knex').Knex}} [opts]
 */
/** In-process listeners told when a job is due now (the worker wakes instead of waiting to poll). */
const dueListeners = new Set();
/** @param {() => void} fn @returns {() => void} unsubscribe */
export function onJobDue(fn) {
  dueListeners.add(fn);
  return () => dueListeners.delete(fn);
}
function announce(runAt) {
  if (runAt.getTime() > Date.now() + 1000) return;
  for (const fn of dueListeners) fn();
}

export async function enqueue(name, payload = {}, opts = {}) {
  const k = opts.trx ?? db;
  const runAt = opts.runAt ?? new Date(Date.now() + (opts.delayMs ?? 0));
  const row = {
    name,
    queue: opts.queue ?? 'default',
    payload: JSON.stringify(payload),
    run_at: runAt,
    priority: opts.priority ?? 5,
    max_attempts: opts.maxAttempts ?? 5,
    timeout_s: opts.timeoutS ?? 300,
    unique_key: opts.uniqueKey ?? null,
    workspace_id: opts.workspaceId ?? null,
  };
  if (row.unique_key) {
    const [res] = await k.raw(
      `INSERT IGNORE INTO jobs (name, queue, payload, run_at, priority, max_attempts, timeout_s, unique_key, workspace_id)
       VALUES (?,?,?,?,?,?,?,?,?)`,
      [
        row.name,
        row.queue,
        row.payload,
        row.run_at,
        row.priority,
        row.max_attempts,
        row.timeout_s,
        row.unique_key,
        row.workspace_id,
      ],
    );
    if (res.affectedRows) announce(runAt);
    return res.affectedRows ? res.insertId : null;
  }
  const [id] = await k('jobs').insert(row);
  announce(runAt);
  return id;
}

/** Claim up to `limit` due jobs from the given queues. */
export async function claim(queues, limit = 1) {
  if (capabilities.skipLocked) {
    return db.transaction(async (trx) => {
      const rows = await trx('jobs')
        .select('id')
        .where('status', 'pending')
        .where('run_at', '<=', db.raw('NOW(3)'))
        .whereIn('queue', queues)
        .orderBy([{ column: 'priority' }, { column: 'run_at' }])
        .limit(limit)
        .forUpdate()
        .skipLocked();
      if (!rows.length) return [];
      const ids = rows.map((r) => r.id);
      await trx('jobs')
        .whereIn('id', ids)
        .update({
          status: 'running',
          locked_at: db.raw('NOW(3)'),
          locked_by: WORKER_ID,
          attempts: db.raw('attempts + 1'),
        });
      return trx('jobs').whereIn('id', ids);
    });
  }
  // Fallback: optimistic claim, one row at a time.
  const candidates = await db('jobs')
    .select('id')
    .where('status', 'pending')
    .where('run_at', '<=', db.raw('NOW(3)'))
    .whereIn('queue', queues)
    .orderBy([{ column: 'priority' }, { column: 'run_at' }])
    .limit(limit * 3);
  const claimed = [];
  for (const { id } of candidates) {
    if (claimed.length >= limit) break;
    const n = await db('jobs')
      .where({ id, status: 'pending' })
      .update({
        status: 'running',
        locked_at: db.raw('NOW(3)'),
        locked_by: WORKER_ID,
        attempts: db.raw('attempts + 1'),
      });
    if (n === 1) claimed.push(id);
  }
  return claimed.length ? db('jobs').whereIn('id', claimed) : [];
}

export function complete(id) {
  return db('jobs')
    .where({ id })
    .update({ status: 'done', finished_at: db.raw('NOW(3)'), locked_at: null, last_error: null });
}

/** Backoff: min(2^attempts × 15 s, 6 h) ± 20 % jitter. */
export function backoffMs(attempts, random = Math.random) {
  const base = Math.min(2 ** attempts * 15_000, 6 * 3600_000);
  return Math.round(base * (0.8 + random() * 0.4));
}

export async function fail(job, err) {
  const message = String(err?.stack || err?.message || err).slice(0, 60_000);
  await db('job_failures').insert({
    job_id: job.id,
    name: job.name,
    attempt: job.attempts,
    error: message,
  });
  const permanent = err?.permanent === true;
  if (permanent || job.attempts >= job.max_attempts) {
    await db('jobs')
      .where({ id: job.id })
      .update({
        status: 'dead',
        last_error: message.slice(0, 10_000),
        locked_at: null,
        finished_at: db.raw('NOW(3)'),
      });
    return 'dead';
  }
  await db('jobs')
    .where({ id: job.id })
    .update({
      status: 'pending',
      last_error: message.slice(0, 10_000),
      locked_at: null,
      locked_by: null,
      run_at: new Date(Date.now() + backoffMs(job.attempts)),
    });
  return 'retry';
}

/** Return jobs stuck in `running` past their timeout to `pending` (process crashed/restarted). */
export function reapStale() {
  return db('jobs')
    .where('status', 'running')
    .whereRaw('locked_at < NOW(3) - INTERVAL timeout_s SECOND')
    .update({ status: 'pending', locked_at: null, locked_by: null });
}

/** Admin: retry a dead/failed job now. */
export function retryJob(id) {
  return db('jobs')
    .where({ id })
    .whereIn('status', ['dead', 'failed'])
    .update({
      status: 'pending',
      attempts: 0,
      run_at: db.raw('NOW(3)'),
      last_error: null,
      finished_at: null,
    });
}

/** Delete finished jobs older than `days`; dead jobs are kept for 30 days. */
export function pruneJobs(days = 7) {
  return db('jobs')
    .where((q) =>
      q
        .where('status', 'done')
        .where('finished_at', '<', db.raw('NOW(3) - INTERVAL ? DAY', [days]))
        .orWhere((q2) =>
          q2.where('status', 'dead').where('finished_at', '<', db.raw('NOW(3) - INTERVAL 30 DAY')),
        ),
    )
    .delete();
}

/** Permanent failure: no retries. */
export class PermanentJobError extends Error {
  constructor(message) {
    super(message);
    this.permanent = true;
  }
}
