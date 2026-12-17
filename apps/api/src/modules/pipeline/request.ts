import type { Types } from 'mongoose';
import {
  AuditLog,
  PullRequest,
  ValidationRun,
  type IJob,
  type IPullRequest,
} from '../../db/models';
import { toObjectId } from '../../lib/validation';
import { recordAudit } from '../audit/service';
import { GITHUB, READING, SYSTEM, atHead, commitOf, isOpenRun } from './heads';
import { cancelRuns } from './runs';
import { findOpenAnalyses, queueAnalysis, queuePublication } from './steps';
import type { RequestAnalysisInput } from './types';

/** Far longer than it takes to note down that an analysis was started. */
const TIME_TO_RECORD_MS = 10_000;
const REPLACED = 'Stopped, because a newer analysis of this pull request was started';

/**
 * Starts the analysis of the current commit, also when the commit has been analysed before. Asking
 * again while the commit is still being read changes nothing: that analysis answers both.
 */
export async function requestAnalysis(input: RequestAnalysisInput): Promise<void> {
  const start = await resetState(input);
  // Something newer arrived between the caller's look and this one, and it brings its own request.
  if (!start) return;
  const { pullRequest, runs, analyses } = start;
  // One that still waits reads everything after this request. One that is at work looks at the pull
  // request a last time before it moves it on, and here it has not done that yet.
  const isBeingRead = READING.includes(pullRequest.pipelineState);
  const answering = analyses.find((job) => isBeingRead || job.status === 'queued');
  if (answering) return completeStart(pullRequest, answering);

  await cancelRuns(pullRequest, runs, REPLACED);
  const job = await queueAnalysis(pullRequest, input.trigger, analyses.at(-1)?._id);
  // Null when two requests came at the same moment. Then the other one was faster.
  if (job) await recordStart(pullRequest, job);
}

interface Start {
  /** As it was before this request. */
  pullRequest: IPullRequest;
  /** Runs that are not over, and analyses that are waiting or at work, at that same moment. */
  runs: Types.ObjectId[];
  analyses: IJob[];
}

/**
 * Sets the state back and tells what was at work until then. Somebody who looks at one moment and
 * writes at another can rely on an analysis that has finished in between, and the request would be
 * lost. So this starts over when the pull request has changed since it was read.
 */
async function resetState(input: RequestAnalysisInput): Promise<Start | null> {
  const commit = { _id: toObjectId(input.pullRequestId), headSha: input.headSha };
  for (;;) {
    const pullRequest = await PullRequest.findOne({
      ...commit,
      githubState: 'open',
    }).lean<IPullRequest>();
    if (!pullRequest) return null;
    const runs = await openRunsOf(pullRequest);
    const analyses = await findOpenAnalyses(pullRequest);
    const { pipelineState, updatedAt } = pullRequest;
    const { matchedCount } = await PullRequest.updateOne(
      { ...atHead(commitOf(pullRequest)), pipelineState, updatedAt },
      { $set: { pipelineState: 'received', pipelineError: null } },
    );
    if (matchedCount > 0) return { pullRequest, runs, analyses };
  }
}

async function recordStart(pullRequest: IPullRequest, job: IJob): Promise<void> {
  const { trigger } = job.payload as { trigger: RequestAnalysisInput['trigger'] };
  await recordAudit({
    organizationId: pullRequest.organizationId,
    action: 'validation.started',
    actor: trigger === 'webhook' ? GITHUB : SYSTEM,
    target: { type: 'pull_request', id: String(pullRequest._id) },
    metadata: {
      repository: pullRequest.repoFullName,
      number: pullRequest.number,
      headSha: pullRequest.headSha,
      trigger,
      jobId: String(job._id),
    },
  });
  await queuePublication(pullRequest, `received:${String(job._id)}`);
}

/** For a process that died right after it had put the analysis into the queue. */
async function completeStart(pullRequest: IPullRequest, job: IJob): Promise<void> {
  // Rows get this time from the clock of a server and not from the one of the rules.
  if (Date.now() - job.createdAt.getTime() < TIME_TO_RECORD_MS) return;
  const isRecorded = await AuditLog.exists({
    organizationId: pullRequest.organizationId,
    action: 'validation.started',
    'metadata.jobId': String(job._id),
  });
  if (!isRecorded) await recordStart(pullRequest, job);
}

async function openRunsOf(pullRequest: IPullRequest): Promise<Types.ObjectId[]> {
  const runs = await ValidationRun.find({
    organizationId: pullRequest.organizationId,
    pullRequestId: pullRequest._id,
    ...isOpenRun,
  })
    .select('_id')
    .lean<Array<{ _id: Types.ObjectId }>>();
  return runs.map((run) => run._id);
}
