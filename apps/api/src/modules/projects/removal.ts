import { setTimeout as pause } from 'node:timers/promises';
import { Types } from 'mongoose';
import {
  AiAnalysis,
  Approval,
  ChangeAnalysis,
  Component,
  DependencyEdge,
  Deployment,
  EvidenceRecord,
  GraphNode,
  Job,
  Project,
  PullRequest,
  Release,
  Repository,
  RiskAssessment,
  ValidationRun,
  WebhookDelivery,
  type IJob,
  type IRepository,
} from '../../db/models';
import { runInBackground } from '../../lib/background';
import type { ProjectRef } from '../graph/store';
import type { Caller } from './caller';
import { findInterrupted, leaveGitHub } from './leaveGitHub';
import { findProject } from './service';

type Id = Types.ObjectId;

const LOOK_AGAIN_MS = 1_000;

interface Collection {
  deleteMany(filter: ProjectRef): PromiseLike<unknown>;
}

/**
 * Everything that is stored below a project. Pull requests and repositories come last: the rest is
 * found through them, so a clean-up that was interrupted can be started again.
 */
const CONTENTS: Collection[] = [
  AiAnalysis,
  RiskAssessment,
  EvidenceRecord,
  ValidationRun,
  ChangeAnalysis,
  Approval,
  Deployment,
  Release,
  GraphNode,
  DependencyEdge,
  Component,
  PullRequest,
  Repository,
];

/**
 * Deletes a project for good. Only the audit log keeps its name. The project itself goes last, so
 * that after a failure it is still there and can be deleted again.
 */
export async function deleteProject(caller: Caller, projectId: Id): Promise<void> {
  const { organizationId } = caller;
  const { name } = await findProject(organizationId, projectId);
  const ref = { organizationId, projectId };
  const repositories = await Repository.find(ref).lean<IRepository[]>();
  const interrupted = await findInterrupted(ref);
  // Before the last status is set, because one of the jobs could replace it with an older one.
  const atWork = await deleteQueuedJobs(ref);
  const left = await leaveGitHub(organizationId, repositories, interrupted);
  await deleteContents(ref);
  const removed = await Project.deleteOne({ _id: projectId, organizationId });
  // A job that is at work may have written something after its turn in the list had passed.
  await deleteContents(ref);
  if (atWork.length > 0) {
    runInBackground('clean-up of a deleted project', () => deleteAfterJobs(ref, atWork));
  }
  if (removed.deletedCount === 0) return;
  await caller.audit('project.deleted', { type: 'project', id: projectId }, { name, ...left });
}

async function deleteContents(ref: ProjectRef): Promise<void> {
  const { organizationId } = ref;
  const repositories = await Repository.distinct('_id', ref);
  await WebhookDelivery.deleteMany({ organizationId, repositoryId: { $in: repositories } });
  for (const collection of CONTENTS) await collection.deleteMany(ref);
}

/**
 * Once more when the jobs that were at work have ended. They look at their pull request before they
 * store anything, so this only finds what one of them was writing at that very moment.
 */
async function deleteAfterJobs(ref: ProjectRef, jobIds: Id[]): Promise<void> {
  const isAtWork = () =>
    Job.exists({
      ...jobsOf(ref),
      _id: { $in: jobIds },
      status: 'running',
      // The lease of a job whose process has died comes to an end as well.
      lockedUntil: { $gt: new Date() },
    });
  while (await isAtWork()) await pause(LOOK_AGAIN_MS);
  await deleteContents(ref);
}

const jobsOf = ({ organizationId }: ProjectRef) => ({
  organizationId: { $in: [organizationId, null] },
});

/**
 * Jobs that still wait would find nothing to work on. Their payloads only name ids, so those are
 * compared with the rows of the project. Events for other systems are not in here: what has
 * happened is still delivered. Returns the jobs that are at work, which nobody can stop.
 */
async function deleteQueuedJobs(ref: ProjectRef): Promise<Id[]> {
  const { projectId } = ref;
  const own = jobsOf(ref);
  const jobs = await Job.find({ ...own, status: { $in: ['queued', 'running'] } })
    .select('payload')
    .lean<Pick<IJob, '_id' | 'payload'>[]>();
  const named = (key: string) => [
    ...new Set(jobs.map((job) => String(job.payload?.[key])).filter(Types.ObjectId.isValid)),
  ];
  const [pulls, runs, assessments] = await Promise.all([
    PullRequest.distinct('_id', { ...ref, _id: { $in: named('pullRequestId') } }),
    ValidationRun.distinct('_id', { ...ref, _id: { $in: named('validationRunId') } }),
    RiskAssessment.distinct('_id', { ...ref, _id: { $in: named('assessmentId') } }),
  ]);
  const gone = new Set([projectId, ...pulls, ...runs, ...assessments].map(String));
  const keys = ['projectId', 'pullRequestId', 'validationRunId', 'assessmentId'];
  const ids = jobs
    .filter((job) => keys.some((key) => gone.has(String(job.payload?.[key]))))
    .map((job) => job._id);
  await Job.deleteMany({ ...own, _id: { $in: ids }, status: 'queued' });
  // Looked up again, because a job can have been started since it was read.
  return Job.distinct('_id', { ...own, _id: { $in: ids }, status: 'running' });
}
