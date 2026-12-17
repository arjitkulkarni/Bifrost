import { randomUUID } from 'node:crypto';
import type { Types } from 'mongoose';
import {
  Job,
  Repository,
  type IJob,
  type IPullRequest,
  type IValidationRun,
} from '../../db/models';
import { enqueue } from '../../jobs/queue';
import type { EnqueueOptions, JobPayloads, JobType } from '../../jobs/types';

/**
 * The steps of the pipeline as entries of the queue.
 *
 * The queue ignores an entry whose key is queued or running. That keeps a repeated step from being
 * done twice, and it would swallow a change that happens during a run. So a key names the cause of
 * the step and not only its target.
 */

type Run = Pick<IValidationRun, '_id' | 'organizationId'>;
type Pull = Pick<IPullRequest, '_id' | 'organizationId' | 'headSha'>;
type PublishedPull = Pull & Pick<IPullRequest, 'repositoryId'>;

const add = <T extends JobType>(
  type: T,
  payload: JobPayloads[T],
  organizationId: Types.ObjectId,
  dedupeKey: string,
  options: Pick<EnqueueOptions, 'delayMs' | 'maxAttempts'> = {},
): Promise<IJob | null> =>
  enqueue(type, payload, { organizationId: String(organizationId), dedupeKey, ...options });

// ── pr.analyse ─────────────────────────────────────────────────────────

/** Seven attempts bridge about a minute in which GitHub does not answer. */
const ANALYSIS_ATTEMPTS = 7;

const analysisKey = (pull: Pull): string => `analyse:${String(pull._id)}:${pull.headSha}`;

/**
 * `after` is an analysis of the same commit that is in its last steps: the normal key is still
 * taken, but nobody looks at the pull request again.
 */
export const queueAnalysis = (
  pull: Pull,
  trigger: JobPayloads['pr.analyse']['trigger'],
  after?: Types.ObjectId | string,
): Promise<IJob | null> =>
  add(
    'pr.analyse',
    { pullRequestId: String(pull._id), headSha: pull.headSha, trigger },
    pull.organizationId,
    after ? `${analysisKey(pull)}:after:${String(after)}` : analysisKey(pull),
    { maxAttempts: ANALYSIS_ATTEMPTS },
  );

/** Analyses of this commit that are waiting or at work, the first one first. */
export const findOpenAnalyses = (pull: Pull): Promise<IJob[]> =>
  Job.find({
    type: 'pr.analyse',
    status: { $in: ['queued', 'running'] },
    'payload.pullRequestId': String(pull._id),
    'payload.headSha': pull.headSha,
  })
    .sort({ createdAt: 1 })
    .lean<IJob[]>()
    .exec();

// ── validation.* ───────────────────────────────────────────────────────

export const queueDispatch = (run: Run) =>
  add(
    'validation.dispatch',
    { validationRunId: String(run._id) },
    run.organizationId,
    `dispatch:${String(run._id)}`,
  );

/** One poll job accompanies a run to its end; it goes back to the queue while the runner works. */
export const queuePoll = (run: Run, delayMs = 0) =>
  add(
    'validation.poll',
    { validationRunId: String(run._id) },
    run.organizationId,
    `poll:${String(run._id)}`,
    { delayMs, maxAttempts: 10 },
  );

export const queueIngest = (run: Run, externalRunId: string) =>
  add(
    'validation.ingest',
    { validationRunId: String(run._id), externalRunId },
    run.organizationId,
    `ingest:${String(run._id)}:${externalRunId}`,
  );

// ── risk.assess ────────────────────────────────────────────────────────

/** `cause` names what changed: the end of the run, or one preview check. */
export const queueAssessment = (run: Run, cause: string) =>
  add(
    'risk.assess',
    { validationRunId: String(run._id) },
    run.organizationId,
    `assess:${String(run._id)}:${cause}`,
  );

/** For causes without a name of their own, such as a new policy. The same inputs change nothing. */
export const queueReassessment = (run: Run) => queueAssessment(run, randomUUID());

// ── preview.check ──────────────────────────────────────────────────────

export interface CheckableDeployment {
  _id: Types.ObjectId;
  url: string | null;
}

/** `cause` keeps the report of a deployment apart from the analysis that finds it already there. */
export const queuePreviewCheck = (pull: Pull, deployment: CheckableDeployment, cause: string) =>
  add(
    'preview.check',
    {
      pullRequestId: String(pull._id),
      headSha: pull.headSha,
      deploymentUrl: deployment.url ?? '',
      deploymentId: String(deployment._id),
    },
    pull.organizationId,
    `preview:${String(deployment._id)}:${String(pull._id)}:${cause}`,
  );

// ── What follows a decision ────────────────────────────────────────────

export const queueExplanation = (assessmentId: Types.ObjectId, organizationId: Types.ObjectId) =>
  add(
    'ai.explain',
    { assessmentId: String(assessmentId) },
    organizationId,
    `explain:${String(assessmentId)}`,
  );

/** Null for local repositories, which have no place where a result could be published. */
export async function queuePublication(pull: PublishedPull, cause: string): Promise<IJob | null> {
  const { _id, organizationId, repositoryId, headSha } = pull;
  const isOnGithub = await Repository.exists({
    _id: repositoryId,
    organizationId,
    provider: 'github',
  });
  if (!isOnGithub) return null;
  return add(
    'github.publish',
    { pullRequestId: String(_id), headSha },
    organizationId,
    `publish:${String(_id)}:${cause}`,
  );
}
