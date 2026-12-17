import type { IJob } from '../db/models';
import type { JobHandler, JobType } from './types';

/**
 * Job handler registry. Handlers are registered at startup by `jobs/handlers.ts`
 * (imported for its side effects by server.ts, worker.ts, vercel.ts and the test setup).
 */
const handlers = new Map<JobType, JobHandler<JobType>>();
type DeadHook = (job: IJob, error: string) => Promise<void>;
const deadHooks: DeadHook[] = [];

export function registerJobHandler<T extends JobType>(type: T, handler: JobHandler<T>): void {
  handlers.set(type, handler as unknown as JobHandler<JobType>);
}

export function getJobHandler(type: JobType): JobHandler<JobType> | undefined {
  return handlers.get(type);
}

/** Called when a job is marked dead, e.g. to move a pull request into `failed` state. */
export function registerDeadJobHook(hook: DeadHook): void {
  deadHooks.push(hook);
}

export async function onJobDead(job: IJob, error: string): Promise<void> {
  for (const hook of deadHooks) await hook(job, error);
}

export const registeredJobTypes = () => [...handlers.keys()];
