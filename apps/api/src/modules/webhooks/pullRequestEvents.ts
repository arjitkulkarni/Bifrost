import { providers } from '../../context';
import { AuditLog, PullRequest, Repository, type IPullRequest } from '../../db/models';
import { recordAudit } from '../audit/service';
import { handlePullRequestClosed, requestAnalysis } from '../pipeline/service';
import {
  upsertPullRequest,
  type UpsertPullRequestInput,
  type UpsertPullRequestResult,
} from '../pullRequests/upsert';
import { GITHUB, ignored, processed, type Outcome } from './outcome';
import type { PullRequestEvent } from './payloads';
import type { ConnectedRepository } from './sender';

/**
 * Everything GitHub reports about a pull request.
 *
 * Events arrive late, twice and in the wrong order, and an attempt can fail halfway. So nothing here
 * relies on being the first: every step looks at what is stored and does what is still missing.
 * Several can arrive at the same moment as well: a bot that pushes and edits the title causes two
 * events about the same new commit.
 */

const FOLLOWED = new Set(['opened', 'reopened', 'synchronize', 'edited', 'ready_for_review']);
const OUTDATED = 'Something newer is already known about this pull request';
const DISCONNECTED = 'The repository is no longer connected';

export async function handlePullRequest(
  event: PullRequestEvent,
  repository: ConnectedRepository,
  isRetry: boolean,
): Promise<Outcome> {
  if (event.action === 'closed') return close(event, repository);
  if (!FOLLOWED.has(event.action)) return ignored('This action does not change what is analysed');
  // A title can be edited after the end. Storing that would look like a reopened pull request.
  if (event.pull_request.state !== 'open') return ignored('The pull request is closed');

  const { sha: headSha } = event.pull_request.head;
  const known = await findKnown(event, repository);
  // Nothing comes before `opened`. Whoever knows another commit has heard of a later event, also
  // when both happened within the same second, which is as exact as GitHub's times are.
  if (event.action === 'opened' && known && known.headSha !== headSha) return ignored(OUTDATED);

  const result = await store(toInput(event, repository));
  if (!result) return ignored(DISCONNECTED);
  const { pullRequest, stale } = result;
  if (pullRequest.githubState !== 'open' || pullRequest.headSha !== headSha) {
    return ignored(OUTDATED);
  }
  if (isPush(event, result) || (isRetry && (await isUnrecordedPush(event, result)))) {
    await recordPush(pullRequest);
  }
  if (!needsAnalysis(event, known, result)) {
    return stale ? ignored(OUTDATED) : processed;
  }
  await requestAnalysis({ pullRequestId: String(pullRequest._id), headSha, trigger: 'webhook' });
  return processed;
}

/**
 * Null when the repository was removed after the signature had been checked. Whoever removes it
 * closes or deletes the pull requests that are there. One that appears later would stay open for
 * ever, so this looks again after it has written: one of the two always sees what the other did.
 */
async function store(input: UpsertPullRequestInput): Promise<UpsertPullRequestResult | null> {
  const { _id, organizationId } = input.repository;
  const result = await upsertPullRequest(input);
  if (await Repository.exists({ _id, organizationId })) return result;

  const { pullRequest, created } = result;
  if (created) await PullRequest.deleteOne({ _id: pullRequest._id, organizationId });
  else if (pullRequest.githubState === 'open') {
    await handlePullRequestClosed({
      pullRequestId: String(pullRequest._id),
      merged: false,
      mergeSha: null,
      closedAt: providers().now(),
      actor: GITHUB,
    });
  }
  return null;
}

/**
 * A new title or the end of a draft leaves the code as it is. Starting over for those would cancel
 * the checks that are running for this commit, and cost the team their result.
 */
function needsAnalysis(
  event: PullRequestEvent,
  known: KnownPullRequest | null,
  { pullRequest, created, headChanged }: UpsertPullRequestResult,
): boolean {
  if (created || headChanged) return true;
  // `received` is also what an earlier attempt leaves behind that failed before this step.
  if (['received', 'failed'].includes(pullRequest.pipelineState)) return true;
  // The code is compared with something else from now on. That counts even when later news were
  // faster, because those did not say so.
  if (event.action === 'reopened' || event.changes?.base !== undefined) return true;
  // The event that should have said it can be lost. The next one still brings the new state.
  if (!known) return false;
  return known.githubState !== 'open' || known.baseBranch !== pullRequest.baseBranch;
}

const isPush = (event: PullRequestEvent, { created, headChanged }: UpsertPullRequestResult) =>
  headChanged || (created && event.action === 'synchronize');

/**
 * An earlier attempt stored the commit and failed before it got into the audit log. This is only
 * asked for a retry: otherwise another event has stored the commit and is about to record it.
 */
async function isUnrecordedPush(
  event: PullRequestEvent,
  { pullRequest }: UpsertPullRequestResult,
): Promise<boolean> {
  if (event.action !== 'synchronize') return false;
  const recorded = await AuditLog.exists({
    organizationId: pullRequest.organizationId,
    action: 'pull_request.synchronized',
    'target.type': 'pull_request',
    'target.id': String(pullRequest._id),
    'metadata.headSha': pullRequest.headSha,
  });
  return recorded === null;
}

const recordPush = (pullRequest: IPullRequest) =>
  recordAudit({
    organizationId: pullRequest.organizationId,
    action: 'pull_request.synchronized',
    actor: GITHUB,
    target: { type: 'pull_request', id: String(pullRequest._id) },
    metadata: {
      repository: pullRequest.repoFullName,
      number: pullRequest.number,
      headSha: pullRequest.headSha,
    },
  });

async function close(event: PullRequestEvent, repository: ConnectedRepository): Promise<Outcome> {
  const pull = event.pull_request;
  const closedAt = pull.merged_at ?? pull.closed_at ?? pull.updated_at;
  const known = await findKnown(event, repository);
  let pullRequestId = known?._id;
  // Once this very end is stored, only the steps after it can be missing.
  if (known?.closedAt?.getTime() !== closedAt.getTime()) {
    // A pull request nobody has heard of yet is stored too. Otherwise its `opened` event, if it
    // arrives after this one, would leave it open for ever. The last push can be new as well.
    // The time that counts is that of the end. GitHub's last change can be later, and would make a
    // second or a late report of the same end look like news.
    const result = await store({ ...toInput(event, repository), eventAt: closedAt });
    if (!result) return ignored(DISCONNECTED);
    if (result.stale) return ignored(OUTDATED);
    if (result.headChanged) await recordPush(result.pullRequest);
    pullRequestId = result.pullRequest._id;
  }
  await handlePullRequestClosed({
    pullRequestId: String(pullRequestId),
    merged: pull.merged === true,
    // For anything but a merge this is a commit that only GitHub's test merge has made.
    mergeSha: pull.merged ? (pull.merge_commit_sha ?? null) : null,
    closedAt,
    actor: GITHUB,
  });
  return processed;
}

type KnownPullRequest = Pick<
  IPullRequest,
  '_id' | 'githubState' | 'closedAt' | 'headSha' | 'baseBranch'
>;

/** What is stored before the event changes it. */
const findKnown = (event: PullRequestEvent, { organizationId, _id }: ConnectedRepository) =>
  PullRequest.findOne({ organizationId, repositoryId: _id, number: event.number })
    .select('githubState closedAt headSha baseBranch')
    .lean<KnownPullRequest>();

function toInput(event: PullRequestEvent, repository: ConnectedRepository): UpsertPullRequestInput {
  const { base, head, ...pull } = event.pull_request;
  return {
    repository,
    number: event.number,
    title: pull.title,
    body: pull.body ?? '',
    author: pull.user?.login ?? 'unknown',
    htmlUrl: pull.html_url,
    baseBranch: base.ref,
    baseSha: base.sha,
    headBranch: head.ref,
    headSha: head.sha,
    // Without a repository it was a fork that is gone. Its code is as foreign as before.
    fromFork: head.repo?.id !== event.repository.id,
    openedAt: pull.created_at,
    eventAt: pull.updated_at,
  };
}
