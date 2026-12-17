import type { Request } from 'express';
import type { Types } from 'mongoose';
import type { z } from 'zod';
import type { PullRequestSummaryDTO, analysePullRequestSchema } from '@bifrost/shared';
import { PullRequest, Repository, type IPullRequest, type IRepository } from '../../db/models';
import { conflict, unprocessable } from '../../lib/errors';
import { findOwnedLean } from '../../lib/tenancy';
import { getUser } from '../../middleware/auth';
import { recordAudit } from '../audit/service';
import { auditRequest } from '../auth/requestContext';
import { requestAnalysis } from '../pipeline/service';
import { isPipelineWorking } from './current';
import { shortSha } from './links';
import { upsertLocalPullRequest } from './local';
import { assertOpen, loadSummary, repositoryOf } from './rows';
import { readGithubPullRequest, readLocalBranches } from './sources';
import { upsertPullRequest, type UpsertPullRequestResult } from './upsert';

/** Starting an analysis by hand: for the first time, or again for a pull request that is known. */

type AnalyseInput = z.output<typeof analysePullRequestSchema>;

export async function startAnalysis(
  req: Request,
  input: AnalyseInput,
): Promise<PullRequestSummaryDTO> {
  const { organizationId } = getUser(req);
  const repository = await findOwnedLean<IRepository>(
    Repository,
    organizationId,
    input.repositoryId,
    'Repository',
  );
  const stored =
    repository.provider === 'github'
      ? await storeFromGithub(repository, input)
      : await storeFromBranch(repository, input, getUser(req).name);
  return begin(req, stored, 'manual');
}

async function storeFromGithub(
  repository: IRepository,
  { number }: AnalyseInput,
): Promise<UpsertPullRequestResult> {
  if (number === undefined) {
    throw unprocessable(
      `${repository.fullName} is on GitHub, so give the number of the pull request. The result is published to that number.`,
    );
  }
  const known = await PullRequest.findOne({
    organizationId: repository.organizationId,
    repositoryId: repository._id,
    number,
  }).lean<IPullRequest>();
  return upsertPullRequest(await readGithubPullRequest(repository, number, known));
}

async function storeFromBranch(
  repository: IRepository,
  input: AnalyseInput,
  author: string,
): Promise<UpsertPullRequestResult> {
  const { headRef, title, body } = input;
  if (headRef === undefined || title === undefined) {
    throw unprocessable(
      `${repository.fullName} is a local repository and has no numbered pull requests. Give a branch and a title.`,
    );
  }
  const baseBranch = input.baseRef ?? repository.defaultBranch;
  const { baseSha, headSha, readAt } = await readLocalBranches(repository, headRef, baseBranch);
  return upsertLocalPullRequest({
    repository,
    title,
    body,
    author,
    htmlUrl: null,
    baseBranch,
    baseSha,
    headBranch: headRef,
    headSha,
    fromFork: false,
    openedAt: readAt,
    eventAt: readAt,
  });
}

/** Reads the current commit first, so a missed webhook or a new local commit is picked up. */
export async function rerunAnalysis(
  req: Request,
  pullRequestId: Types.ObjectId,
): Promise<PullRequestSummaryDTO> {
  const { organizationId } = getUser(req);
  const pullRequest = await findOwnedLean<IPullRequest>(
    PullRequest,
    organizationId,
    pullRequestId,
    'Pull request',
  );
  assertOpen(pullRequest);
  const repository = await repositoryOf(pullRequest);
  const stored =
    repository.provider === 'github'
      ? await upsertPullRequest(
          await readGithubPullRequest(repository, pullRequest.number, pullRequest),
        )
      : await refreshFromBranch(repository, pullRequest);
  return begin(req, stored, 'rerun');
}

async function refreshFromBranch(
  repository: IRepository,
  pullRequest: IPullRequest,
): Promise<UpsertPullRequestResult> {
  const { headBranch, baseBranch } = pullRequest;
  const { baseSha, headSha, readAt } = await readLocalBranches(repository, headBranch, baseBranch);
  return upsertPullRequest({
    repository,
    number: pullRequest.number,
    title: pullRequest.title,
    body: pullRequest.body,
    author: pullRequest.author,
    htmlUrl: null,
    baseBranch,
    baseSha,
    headBranch,
    headSha,
    fromFork: false,
    openedAt: pullRequest.openedAt,
    eventAt: readAt,
  });
}

/**
 * Hands the stored commit to the pipeline. When something newer arrived in the meantime the row is
 * ahead of what was read here, and then that is what gets analysed.
 */
async function begin(
  req: Request,
  { pullRequest, created, headChanged }: UpsertPullRequestResult,
  trigger: 'manual' | 'rerun',
): Promise<PullRequestSummaryDTO> {
  assertOpen(pullRequest);
  const { organizationId, headSha } = pullRequest;
  if (!created && !headChanged && (await isPipelineWorking(pullRequest))) {
    throw conflict(
      `${shortSha(headSha)} is being analysed at the moment. Wait for the result before you start again.`,
    );
  }
  const target = { type: 'pull_request', id: String(pullRequest._id) };
  const metadata = { repository: pullRequest.repoFullName, number: pullRequest.number, headSha };
  if (headChanged) {
    // Whoever started the analysis did not push the commit, it was only noticed because of them.
    await recordAudit({
      organizationId,
      action: 'pull_request.synchronized',
      actor: { type: 'system', id: null, name: null },
      target,
      metadata,
    });
  }
  // The pipeline records validation.started without knowing who asked for it.
  await auditRequest(req, {
    organizationId,
    action: 'analysis.requested',
    target,
    metadata: { ...metadata, trigger },
  });
  await requestAnalysis({ pullRequestId: target.id, headSha, trigger });
  return loadSummary(pullRequest);
}
