import { providers } from '../../context';
import { sweepJobs } from '../../jobs/queue';
import { runInBackground } from '../../lib/background';
import { logger } from '../../lib/logger';
import { expireOverdueRuns } from '../pipeline/service';
import { pruneExpiredData } from './retention';

/** Numbers for the whole server. They go to the log, never to an organisation. */
export interface MaintenanceResult {
  requeuedExpiredLeases: number;
  /** Validation runs that were still open after their deadline. */
  expiredRuns: number;
  /** Closed pull requests whose analysis data was deleted because the retention period is over. */
  prunedPullRequests: number;
}

const EVERY_MS = 5 * 60_000;

let underWay: Promise<MaintenanceResult> | null = null;

/**
 * One round of housekeeping for the whole server. Every step can run twice or at the same time in
 * another process without harm. Calls during a round share it, so nobody can pile up work by
 * asking often.
 */
export function runMaintenance(): Promise<MaintenanceResult> {
  underWay ??= round().finally(() => {
    underWay = null;
  });
  return underWay;
}

/** The steps do not depend on each other, so one that fails must not keep the others from running. */
async function round(): Promise<MaintenanceResult> {
  const failed: string[] = [];
  const step = async (name: string, work: () => Promise<number>): Promise<number> => {
    try {
      return await work();
    } catch (err) {
      logger.error({ err, step: name }, 'maintenance step failed');
      failed.push(name);
      return 0;
    }
  };
  const result: MaintenanceResult = {
    requeuedExpiredLeases: await step(
      'lost jobs',
      async () => (await sweepJobs()).requeuedExpiredLeases,
    ),
    expiredRuns: await step('overdue runs', () => expireOverdueRuns(providers().now())),
    prunedPullRequests: await step('retention', () => pruneExpiredData(providers().now())),
  };
  if (failed.length) throw new Error(`Maintenance failed for: ${failed.join(', ')}`);
  const idle = Object.values(result).every((n) => n === 0);
  logger[idle ? 'debug' : 'info'](result, 'maintenance finished');
  return result;
}

/**
 * Runs maintenance now and then regularly. For processes that stay alive: on serverless hosts a
 * schedule calls POST /jobs/sweep instead. A failed round is logged and the next one tries again.
 */
export function startMaintenance(everyMs = EVERY_MS): () => void {
  const start = () => runInBackground('maintenance', runMaintenance);
  start();
  const timer = setInterval(start, everyMs);
  return () => clearInterval(timer);
}
