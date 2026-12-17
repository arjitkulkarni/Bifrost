import type { Request } from 'express';
import type { Types } from 'mongoose';
import type { ClosePullRequestInput, PullRequestSummaryDTO } from '@bifrost/shared';
import { PullRequest, type IPullRequest } from '../../db/models';
import { providers } from '../../context';
import { conflict } from '../../lib/errors';
import { findOwnedLean } from '../../lib/tenancy';
import { getUser } from '../../middleware/auth';
import { handlePullRequestClosed } from '../pipeline/service';
import { assertOpen, loadSummary, repositoryOf } from './rows';
import { readLocalCommit } from './sources';
import {
  insertPullRequest,
  upsertPullRequest,
  type UpsertPullRequestInput,
  type UpsertPullRequestResult,
} from './upsert';

/** Pull requests of local repositories. Nobody else numbers, reports or closes them. */

const MAX_ATTEMPTS = 50;

/**
 * Stores an analysed branch. An open pull request of the same branch gets the new commit, otherwise
 * the next free number is taken.
 *
 * Two people can ask for the same branch at once. The highest number is read before the search for
 * an open pull request: whoever appears in between takes the number this one was going to use, so
 * the unique index refuses the second insert, and the next round finds the row of the first.
 */
export async function upsertLocalPullRequest(
  input: Omit<UpsertPullRequestInput, 'number'>,
): Promise<UpsertPullRequestResult> {
  const { organizationId, _id: repositoryId } = input.repository;
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const last = await PullRequest.findOne({ organizationId, repositoryId })
      .sort({ number: -1 })
      .select('number')
      .lean<Pick<IPullRequest, 'number'>>();
    const open = await PullRequest.findOne({
      organizationId,
      repositoryId,
      headBranch: input.headBranch,
      githubState: 'open',
    }).lean<IPullRequest>();
    if (open) {
      return upsertPullRequest({
        ...input,
        number: open.number,
        // Whoever analyses again is not the author, and an empty description was just not repeated.
        author: open.author,
        body: input.body || open.body,
      });
    }
    const pullRequest = await insertPullRequest({ ...input, number: (last?.number ?? 0) + 1 });
    if (pullRequest) return { pullRequest, created: true, headChanged: false, stale: false };
  }
  throw new Error(`No free pull request number in ${input.repository.fullName}`);
}

/** A person reports the end, because a local repository sends no webhook. */
export async function closeLocalPullRequest(
  req: Request,
  pullRequestId: Types.ObjectId,
  input: ClosePullRequestInput,
): Promise<PullRequestSummaryDTO> {
  const user = getUser(req);
  const pullRequest = await findOwnedLean<IPullRequest>(
    PullRequest,
    user.organizationId,
    pullRequestId,
    'Pull request',
  );
  const repository = await repositoryOf(pullRequest);
  if (repository.provider === 'github') {
    throw conflict(
      `Pull request #${pullRequest.number} lives on GitHub. Close or merge it there, and the webhook reports it here.`,
    );
  }
  assertOpen(pullRequest);
  // The audit entry is written by the pipeline, which records every closing in the same place.
  await handlePullRequestClosed({
    pullRequestId: String(pullRequest._id),
    merged: input.merged,
    mergeSha: input.merged
      ? await readLocalCommit(repository, input.mergeRef ?? pullRequest.baseBranch)
      : null,
    closedAt: providers().now(),
    actor: { type: 'user', id: String(user.userId), name: user.name },
  });
  return loadSummary(pullRequest);
}
