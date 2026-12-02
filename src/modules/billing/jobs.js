/** Billing jobs: the hourly renewals / dunning / reminders run. */
import { registerJob } from '../../jobs/registry.js';
import { logger } from '../../lib/logger.js';
import { runRenewals } from './service.js';

registerJob('billing.renewals', async () => {
  const stats = await runRenewals();
  if (stats.renewed || stats.failed || stats.downgraded) logger.info({ stats }, 'billing renewals');
});
