import type { IPullRequest, IRepository } from '../../db/models';
import { providers } from '../../context';
import { AppError, conflict, isAppError, unprocessable, upstreamError } from '../../lib/errors';
import type { PullRequestInfo } from '../../providers/types';
import { redact } from '../ai/redact';
import { getGithubToken } from '../integrations/access';
import { handlePullRequestClosed } from '../pipeline/service';
import { sourceFor } from '../projects/repoModels';
import { upsertPullRequest, type UpsertPullRequestInput } from './upsert';

/** Reads what a pull request looks like right now, where it really lives: on GitHub or on disk. */

/** The providers explain their own failures. Anything unexpected gets a sentence and no secrets. */
async function ask<T>(provider: string, call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (err) {
    if (isAppError(err)) throw err;
    const message = err instanceof Error ? err.message : String(err);
    throw upstreamError(provider, redact(message).slice(0, 300));
  }
}

const fromGithub = (repository: IRepository, info: PullRequestInfo): UpsertPullRequestInput => ({
  repository,
  number: info.number,
  title: info.title,
  body: info.body,
  author: info.author,
  htmlUrl: info.htmlUrl,
  baseBranch: info.baseBranch,
  baseSha: info.baseSha,
  headBranch: info.headBranch,
  headSha: info.headSha,
  fromFork: info.fromFork,
  openedAt: new Date(info.createdAt),
  // Not the time of reading: a push in the same second would then look older than this and be ignored.
  eventAt: new Date(info.updatedAt),
});

/** An open pull request as GitHub has it. `stored` is our row, when there is one. */
export async function readGithubPullRequest(
  repository: IRepository,
  number: number,
  stored: IPullRequest | null,
): Promise<UpsertPullRequestInput> {
  const token = await getGithubToken(repository.organizationId);
  if (!token) {
    throw unprocessable(
      `There is no access to GitHub, so ${repository.fullName} cannot be read. Connect GitHub under Settings, Integrations.`,
    );
  }
  const info = await ask('GitHub', () =>
    providers().github(token).getPullRequest(repository.owner, repository.name, number),
  );
  if (!info) {
    throw new AppError(
      404,
      'not_found',
      `GitHub has no pull request #${number} in ${repository.fullName}, or the connected token cannot read it.`,
    );
  }
  if (info.state === 'open') return fromGithub(repository, info);
  if (stored?.githubState === 'open') await recordMissedClosing(repository, info);
  throw conflict(
    `Pull request #${number} is ${info.state} on GitHub. Only open pull requests can be analysed.`,
  );
}

/** The webhook that reports the end was never received, and nothing else would close the row. */
async function recordMissedClosing(repository: IRepository, info: PullRequestInfo): Promise<void> {
  // The last push may have been missed as well. The release takes over the decision of the commit in
  // the row, and that must not be the decision of an older commit.
  const { pullRequest } = await upsertPullRequest(fromGithub(repository, info));
  await handlePullRequestClosed({
    pullRequestId: String(pullRequest._id),
    merged: info.state === 'merged',
    mergeSha: info.mergeSha,
    closedAt: new Date(info.mergedAt ?? info.closedAt ?? info.updatedAt),
    actor: { type: 'system', id: null, name: null },
  });
}

export interface LocalComparison {
  baseSha: string;
  headSha: string;
  /** Taken before the branches were read, so of two readings the later one wins. */
  readAt: Date;
}

/** Both sides of a comparison in a local repository. */
export async function readLocalBranches(
  repository: IRepository,
  headRef: string,
  baseRef: string,
): Promise<LocalComparison> {
  const readAt = providers().now();
  return ask(repository.fullName, async () => {
    const { source, ref } = await sourceFor(repository);
    const headSha = await source.resolveRef(ref, headRef);
    const baseSha = await source.resolveRef(ref, baseRef);
    if ((await source.mergeBase(ref, baseSha, headSha)) === headSha) {
      throw unprocessable(
        `"${baseRef}" already contains every commit of "${headRef}", so there is nothing to compare. If it was merged, close the pull request as merged.`,
      );
    }
    return { baseSha, headSha, readAt };
  });
}

/** The commit that holds a merged result in a local repository. */
export async function readLocalCommit(repository: IRepository, wanted: string): Promise<string> {
  return ask(repository.fullName, async () => {
    const { source, ref } = await sourceFor(repository);
    return source.resolveRef(ref, wanted);
  });
}
