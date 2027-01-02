/**
 * Recurring tasks. Each task only ENQUEUES a job, keyed by a time bucket, so
 * node-cron and the hPanel backup (POST /internal/cron/tick) can both fire
 * without duplicating work (D-013).
 */
import cron from 'node-cron';
import { enqueue } from './queue.js';
import { db } from '../db/knex.js';
import { logger } from '../lib/logger.js';

/** name → { every: minutes, job, queue } */
export const TASKS = {
  'system.prune': { every: 60, job: 'system.prune' },
  'system.heartbeat': { every: 1, job: 'system.heartbeat' },
  'kb.resync': { every: 30, job: 'kb.resync' },
  'trial.cleanup': { every: 60, job: 'trial.cleanup' },
  'auth.signup.cleanup': { every: 360, job: 'auth.signup.cleanup' },
  'auth.inactive.tick': { every: 360, job: 'auth.inactive.tick' },
  'inbox.wake': { every: 1, job: 'inbox.wake' },
  'social.tick': { every: 1, job: 'social.tick' },
  'ads.sync': { every: 30, job: 'ads.sync' },
  // AI phone calling (D-217): finished ElevenLabs calls, monthly number fees, provider health.
  'voice.el.sync': { every: 5, job: 'voice.el.sync' },
  'voice.lines.monthly': { every: 360, job: 'voice.lines.monthly' },
  'voice.providers.check': { every: 60, job: 'voice.providers.check' },
  'integrations.hubspot.tick': { every: 5, job: 'integrations.hubspot.tick' },
  'reviews.google.tick': { every: 30, job: 'reviews.google.tick' },
  'reviews.places.tick': { every: 60, job: 'reviews.places.tick' },
  'inbox.autoclose': { every: 15, job: 'inbox.autoclose' },
  'payments.reconcile': { every: 5, job: 'payments.reconcile' },
  'commerce.stores.tick': { every: 60, job: 'commerce.stores.tick' },
  // Unclaimed bank transfer requests past their time (D-114).
  'payments.transfers': { every: 15, job: 'payments.transfers.expire' },
  'domains.tick': { every: 15, job: 'domains.tick' },
  'platformKeys.notices': { every: 60, job: 'platformKeys.notices' },
  'crm.reminders': { every: 1, job: 'crm.reminders' },
  'messaging.templates': { every: 15, job: 'messaging.template.sync' },
  // Gupshup partner signups whose tab was closed: go live without the business coming back (D-085).
  'messaging.partner': { every: 5, job: 'messaging.partner.sync' },
  // Sender names requested through the platform SMS account: approved/blocked (D-127).
  'messaging.platformSms': { every: 30, job: 'messaging.platformSms.senders' },
  // SMS sending agent (D-214): the next batch of every running large send.
  'sms.blasts': { every: 1, job: 'sms.blasts.tick' },
  'commerce.followups': { every: 15, job: 'commerce.followups' },
  'bookings.reminders': { every: 5, job: 'bookings.reminders' },
  'bookings.holds': { every: 5, job: 'bookings.holds' },
  'calendar.sync': { every: 15, job: 'calendar.sync' },
  'drips.tick': { every: 1, job: 'drips.tick' },
  'reviews.send': { every: 5, job: 'reviews.send' },
  'billing.renewals': { every: 60, job: 'billing.renewals' },
  'privacy.retention': { every: 1440, job: 'privacy.retention' },
  'system.backup': { every: 1440, job: 'system.backup' },
  // Website Toolkit (Phase 9): due monitor checks, scheduled audits/scans, old check pruning.
  'toolkit.monitors': { every: 1, job: 'toolkit.monitors' },
  'toolkit.schedules': { every: 15, job: 'toolkit.schedules' },
  'toolkit.prune': { every: 1440, job: 'toolkit.prune' },
  'email.dns_check': { every: 5, job: 'email.dns_check' },
  'email.health': { every: 60, job: 'email.health' },
  'email.mailboxes': { every: 1, job: 'email.mailboxes.poll' },
  // Growth Agent (D-100): due emails, bounce checks and due discovery runs.
  'growth.tick': { every: 10, job: 'growth.tick' },
  // Funding Finder (D-211): grant deadline reminders 7 and 2 days before.
  'growth.funding.remind': { every: 360, job: 'growth.funding.remind' },
  'growth.funding.outreach': { every: 15, job: 'growth.funding.outreach' },
  // Phase 11: Monday-morning analytics digest (each workspace at most once a week).
  'analytics.digest': { every: 60, job: 'analytics.digest' },
  // D-136: monthly "what we earned you" report (from the 1st, 09:00 workspace time, once a month).
  'analytics.earnings': { every: 60, job: 'analytics.earnings' },
  // Owner alerts (D-131): own Voicebip accounts with a rejected key or a low balance.
  'owner.alerts.voicebip': { every: 360, job: 'owner.alerts.voicebip' },
  // WhatsApp calls waiting for the provider to finish provisioning the number (D-178).
  'voice.whatsapp.resume': { every: 30, job: 'voice.whatsapp.resume' },
  // Overdue invoice reminders + expired quotes (D-179).
  'invoicing.tick': { every: 60, job: 'invoicing.tick' },
  'automations.tick': { every: 5, job: 'automations.tick' },
};

function bucketKey(task, everyMin, now = new Date()) {
  const ms = everyMin * 60_000;
  const bucket = new Date(Math.floor(now.getTime() / ms) * ms).toISOString().slice(0, 16);
  return `cron:${task}:${bucket}`;
}

/** Enqueue every task due in the current bucket. Safe to call any number of times. */
export async function runDueTasks(source = 'scheduler', now = new Date()) {
  const enqueued = [];
  for (const [task, def] of Object.entries(TASKS)) {
    const id = await enqueue(
      def.job,
      { task },
      { queue: def.queue ?? 'default', uniqueKey: bucketKey(task, def.every, now), maxAttempts: 3 },
    );
    if (id) enqueued.push(task);
    await db.raw(
      `INSERT INTO cron_runs (task, source, last_run_at, runs) VALUES (?, ?, NOW(3), 1)
       ON DUPLICATE KEY UPDATE source = VALUES(source), last_run_at = NOW(3), runs = runs + 1`,
      [task, source],
    );
  }
  return enqueued;
}

let scheduled = null;

export function startScheduler() {
  if (scheduled) return;
  scheduled = cron.schedule('* * * * *', () => {
    runDueTasks('scheduler').catch((err) => logger.error({ err }, 'scheduler failed'));
  });
  logger.info('scheduler started');
}

export function stopScheduler() {
  scheduled?.stop();
  scheduled = null;
}
