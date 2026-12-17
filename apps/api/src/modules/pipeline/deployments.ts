import type { Types } from 'mongoose';
import { Deployment, PullRequest, Release, Repository } from '../../db/models';
import type { IDeployment, IPullRequest, IRepository } from '../../db/models';
import { isDuplicateKeyError } from '../../lib/errors';
import { toObjectId } from '../../lib/validation';
import { commitOf, findNewestRun } from './heads';
import { describeWaitingPreview } from './previewWaiting';
import { webAddress } from './runnerAccess';
import { queuePreviewCheck } from './steps';
import type { PreviewDeploymentInput } from './types';

/**
 * Deployments that GitHub reports. They arrive before, during and after the analysis of their
 * commit. The row is stored first, so whichever of the two comes second finds the other one.
 */

const PRODUCTION = /^(?:prod|live$)/i;
export const isProduction = (environment: string): boolean => PRODUCTION.test(environment.trim());

type ReportedRepository = Pick<IRepository, '_id' | 'organizationId' | 'projectId'>;

export async function handlePreviewDeployment(input: PreviewDeploymentInput): Promise<void> {
  const repository = await Repository.findById(toObjectId(input.repositoryId))
    .select('organizationId projectId')
    .lean<ReportedRepository>();
  if (!repository) return;
  const deployment = await storeDeployment(repository, input);
  const pullRequests = await linkDeployment(deployment);
  if (isProduction(deployment.environment)) return;
  for (const pullRequest of pullRequests) {
    if (deployment.state === 'success' && deployment.url) {
      await queuePreviewCheck(pullRequest, deployment, 'deployed');
    } else {
      const run = await findNewestRun(commitOf(pullRequest));
      if (run) await describeWaitingPreview(run, deployment);
    }
  }
}

async function storeDeployment(
  { _id: repositoryId, organizationId, projectId }: ReportedRepository,
  input: PreviewDeploymentInput,
): Promise<IDeployment> {
  const { externalId, sha, environment, state, provider } = input;
  const key = { organizationId, repositoryId, externalId };
  const url = webAddress(input.url);
  const write = () =>
    Deployment.findOneAndUpdate(
      key,
      {
        // An address that was reported once stays, because later reports often come without it.
        $set: { state, environment: environment.slice(0, 200), ...(url ? { url } : {}) },
        $setOnInsert: { projectId, sha, provider },
      },
      { upsert: true, returnDocument: 'after' },
    ).lean<IDeployment>();
  // Reports overtake each other: "pending" after an end is old news.
  if (state === 'pending') {
    const ended = await Deployment.findOne({
      ...key,
      state: { $ne: 'pending' },
    }).lean<IDeployment>();
    if (ended) return ended;
  }
  // Two reports at the same moment both try to insert. The second attempt finds the row.
  const stored = await write().catch((err: unknown) => {
    if (!isDuplicateKeyError(err)) throw err;
    return write();
  });
  return stored!;
}

/** Connects the deployment with the release or the open pull requests that its commit belongs to. */
async function linkDeployment(deployment: IDeployment): Promise<IPullRequest[]> {
  const { organizationId, repositoryId, sha } = deployment;
  const [release, pullRequests] = await Promise.all([
    Release.findOne({ organizationId, repositoryId, mergeSha: sha })
      .select('_id')
      .lean<{ _id: Types.ObjectId }>(),
    PullRequest.find({ organizationId, repositoryId, headSha: sha, githubState: 'open' })
      .sort({ _id: 1 })
      .lean<IPullRequest[]>(),
  ]);
  const links = {
    ...(release ? { releaseId: release._id } : {}),
    ...(pullRequests[0] ? { pullRequestId: pullRequests[0]._id } : {}),
  };
  if (Object.keys(links).length > 0) {
    await Deployment.updateOne({ _id: deployment._id, organizationId }, { $set: links });
  }
  return pullRequests;
}

/**
 * The preview of the current commit that can be asked. GitHub calls a deployment inactive as soon
 * as another one of the same environment succeeds, which includes those of other pull requests. Its
 * address usually still works, so it is the second choice and not out of the question.
 */
export async function findPreviewDeployment(
  pullRequest: Pick<IPullRequest, 'organizationId' | 'repositoryId' | 'headSha'>,
): Promise<IDeployment | null> {
  const found = await previewsOf(pullRequest, { state: { $in: ['success', 'inactive'] } });
  const usable = found.filter((deployment) => deployment.url !== null);
  return usable.find((deployment) => deployment.state === 'success') ?? usable[0] ?? null;
}

/** The newest report about a preview that has not succeeded, to tell why a check is waiting. */
export const findUnfinishedPreview = async (
  pullRequest: Pick<IPullRequest, 'organizationId' | 'repositoryId' | 'headSha'>,
): Promise<IDeployment | null> =>
  (await previewsOf(pullRequest, { state: { $in: ['pending', 'failure', 'error'] } }))[0] ?? null;

async function previewsOf(
  {
    organizationId,
    repositoryId,
    headSha,
  }: Pick<IPullRequest, 'organizationId' | 'repositoryId' | 'headSha'>,
  filter: { state: { $in: IDeployment['state'][] } },
): Promise<IDeployment[]> {
  const rows = await Deployment.find({ organizationId, repositoryId, sha: headSha, ...filter })
    .sort({ createdAt: -1, _id: -1 })
    .lean<IDeployment[]>();
  return rows.filter((deployment) => !isProduction(deployment.environment));
}

/**
 * For the end of an analysis: a deployment that was reported while nobody could use it yet. The
 * cause keeps this check apart from one that the report itself has asked for.
 */
export async function useReportedDeployment(
  pullRequest: IPullRequest,
  run: { _id: Types.ObjectId; organizationId: Types.ObjectId },
): Promise<void> {
  const deployment = await findPreviewDeployment(pullRequest);
  if (deployment) {
    await queuePreviewCheck(pullRequest, deployment, `run:${String(run._id)}`);
    return;
  }
  const unfinished = await findUnfinishedPreview(pullRequest);
  if (unfinished) await describeWaitingPreview(run, unfinished);
}
