import { Router } from 'express';
import { getUser, getAuth, requireRole, requireRoleOrScope } from '../../middleware/auth';
import { kickWorker } from '../../jobs/queue';
import { AppError } from '../../lib/errors';
import { jobsHealth } from './health';
import { runMaintenance } from './maintenance';

/** /api/v1/jobs: the background work of an organisation, and the call that keeps the queue going. */
export const jobsRouter: Router = Router();

jobsRouter.get('/health', requireRole('admin'), async (req, res) => {
  res.json(await jobsHealth(getUser(req).organizationId));
});

/**
 * Meant for a schedule (cron, n8n) on hosts without a process that stays alive. It does the
 * housekeeping of the whole server but tells the caller only about its own jobs. It is not written
 * to the audit log: it changes nothing an organisation owns, and a call every few minutes would
 * bury the entries that matter.
 */
jobsRouter.post('/sweep', requireRoleOrScope('admin', 'jobs:sweep'), async (req, res) => {
  try {
    await runMaintenance();
  } catch {
    throw new AppError(
      500,
      'maintenance_failed',
      'Waiting jobs were started, but the maintenance did not finish. The log of the server says why.',
    );
  } finally {
    kickWorker();
  }
  res.json(await jobsHealth(getAuth(req).organizationId));
});
