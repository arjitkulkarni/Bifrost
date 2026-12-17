import { PullRequest, type IPullRequest } from '../../db/models';
import { getConfig } from '../../config/env';
import { providers } from '../../context';
import { PermanentJobError, type JobPayloads } from '../../jobs/types';
import { hmacSha256Hex } from '../../lib/crypto';
import { toObjectId } from '../../lib/validation';
import type { GitHubGateway } from '../../providers/types';
import type { LineLink } from '../ai/explain/markdown';
import { containsSensitive } from '../ai/redact';
import { withoutInvisible } from '../ai/safeText';
import { getGithubToken } from '../integrations/access';
import { isLasting } from '../pipeline/failures';
import { externalText, githubStatus } from '../projects/repositoryErrors';
import { reportUrl } from '../pullRequests/links';
import { hiddenRepositories, repositoriesOf, type RepositoryFacts } from './audience';
import { commentOf } from './comment';
import { code, link } from './markdown';
import { readinessOf } from './readiness';
import { loadStanding, type Standing } from './standing';

/**
 * Shows on GitHub where a commit stands: as a commit status, and as one comment on the pull
 * request that is updated in place.
 *
 * The job does not carry a result. It reads what is true now, so running it twice, late or in
 * another order ends in the same state.
 */

/** Branch protection on GitHub refers to this name, so it must never change. */
export const STATUS_CONTEXT = 'bifrost/readiness';

export type PublishResult = { skipped: string } | { state: string; commentId: number | null };

export async function publishReadiness({
  pullRequestId,
  headSha,
}: JobPayloads['github.publish']): Promise<PublishResult> {
  const pullRequest = await PullRequest.findById(toObjectId(pullRequestId)).lean<IPullRequest>();
  if (!pullRequest) return { skipped: 'The pull request was deleted.' };
  if (pullRequest.headSha !== headSha) {
    return { skipped: 'A newer commit has arrived, and it is published on its own.' };
  }
  const repositories = await repositoriesOf(pullRequest);
  const repository = repositories.find((r) => r._id.equals(pullRequest.repositoryId));
  if (!repository) return { skipped: 'The repository is no longer connected.' };
  if (repository.provider !== 'github') {
    return { skipped: 'A local repository has no pull requests on GitHub.' };
  }
  const token = await getGithubToken(pullRequest.organizationId);
  if (!token) return { skipped: 'GitHub is not connected.' };

  const gateway = providers().github(token);
  const standing = await loadStanding(pullRequest, (material) =>
    hiddenRepositories(gateway, repository, repositories, material),
  );
  return send({ gateway, pullRequest, repository, repositories, standing });
}

interface Outgoing {
  gateway: GitHubGateway;
  pullRequest: IPullRequest;
  repository: RepositoryFacts;
  repositories: readonly RepositoryFacts[];
  standing: Standing;
}

/**
 * The status goes first, because it can hold back a merge. A comment that cannot be written does
 * not undo it, and a status that cannot be set does not keep people from reading why.
 */
async function send(outgoing: Outgoing): Promise<PublishResult> {
  const { gateway, pullRequest, repository, standing } = outgoing;
  const { owner, name } = repository;
  const { number } = pullRequest;
  const { state, description } = readinessOf(standing);
  const problems: Problem[] = [];

  await gateway
    .setCommitStatus(owner, name, pullRequest.headSha, {
      state,
      context: STATUS_CONTEXT,
      description,
      targetUrl: reportUrl(pullRequest._id),
    })
    .catch((err: unknown) => problems.push({ task: 'status', err }));

  let commentId: number | null = null;
  if (hasNews(standing) && pullRequest.githubState === 'open') {
    const marker = markerOf(pullRequest, repository);
    const body = `${marker}\n${commentFor(outgoing)}`;
    await gateway
      .upsertPullRequestComment(owner, name, number, marker, body)
      .then((written) => (commentId = written.commentId))
      .catch((err: unknown) => problems.push({ task: 'comment', err }));
  }

  if (problems.length > 0) throw failureOf(problems, repository, number);
  return { state, commentId };
}

/**
 * While the checks run, the comment keeps the last result, which names its commit. A first comment
 * without a result would only send everybody an e-mail that says nothing. A finished pull request
 * still needs its status to end, but nobody waits for a comment there.
 */
const hasNews = ({ isWorking, hold, overriddenBy, failure, decision }: Standing): boolean =>
  !isWorking && (hold ?? overriddenBy ?? failure ?? decision) !== null;

const commentFor = ({ pullRequest, repositories, standing }: Outgoing): string =>
  commentOf({
    standing,
    headSha: pullRequest.headSha,
    reportUrl: reportUrl(pullRequest._id),
    lineLink: lineLinks(repositories, standing),
  });

/**
 * Finds the comment again. Whoever could guess this text could put it into a comment of their own
 * first; Bifröst would then update that one, and its author could rewrite the result afterwards.
 */
function markerOf(
  { organizationId, projectId, number }: IPullRequest,
  { fullName }: RepositoryFacts,
): string {
  const identity = [organizationId, projectId, `${fullName.toLowerCase()}#${number}`];
  const key = getConfig().encryptionKey.toString('hex');
  const name = hmacSha256Hex(key, `github-comment:${identity.map(String).join(':')}`);
  return `<!-- bifrost:readiness:${name.slice(0, 24)} -->`;
}

/** Links to a line as it was when it was checked. Only repositories on GitHub have an address. */
function lineLinks(repositories: readonly RepositoryFacts[], { explained }: Standing): LineLink {
  return ({ repoKey, file, line }) => {
    const repository = repositories.find((r) => r.repoKey === repoKey);
    const commit = explained?.facts.commits[repoKey];
    const isPlain = !containsSensitive(file) && withoutInvisible(file) === file;
    if (repository?.provider !== 'github' || !commit || !isPlain) return null;
    const path = file.split('/').map(encodeURIComponent).join('/');
    const address = `${homeOf(repository)}/blob/${encodeURIComponent(commit)}/${path}`;
    return line === undefined
      ? link(code(file), address)
      : link(code(`${file}:${line}`), `${address}#L${line}`);
  };
}

const homeOf = ({ htmlUrl, fullName }: RepositoryFacts): string =>
  htmlUrl && /^https:\/\/[^/]+\/./.test(htmlUrl)
    ? htmlUrl.replace(/\/+$/, '')
    : `https://github.com/${fullName}`;

// ── Failures ───────────────────────────────────────────────────────────

interface Problem {
  task: 'status' | 'comment';
  err: unknown;
}

/** No answer, or a request to slow down. The same request can work later. */
export class GitHubUnavailable extends Error {
  override readonly name = 'GitHubUnavailable';
}

function failureOf(
  problems: readonly Problem[],
  repository: RepositoryFacts,
  number: number,
): Error {
  const message = problems
    .map(({ task, err }) => {
      const what =
        task === 'status'
          ? `The commit status of ${repository.fullName}#${number} could not be set.`
          : `The comment on ${repository.fullName}#${number} could not be written.`;
      return `${what} ${whyRefused(task, repository, err)}`;
    })
    .join(' ');
  return problems.every(({ err }) => isLasting(err))
    ? new PermanentJobError(message)
    : new GitHubUnavailable(message);
}

const PERMISSION: Record<Problem['task'], string> = {
  status: '"Commit statuses"',
  comment: '"Pull requests"',
};

function whyRefused(task: Problem['task'], { fullName }: RepositoryFacts, err: unknown): string {
  if (!isLasting(err)) return `GitHub could not be reached: ${externalText(err)}`;
  switch (githubStatus(err)) {
    case 401:
      return 'GitHub does not accept the access token any more. Connect GitHub again under Integrations.';
    case 403:
      return `The GitHub token may not do that. Give it write access to ${PERMISSION[task]} of ${fullName}. GitHub says: ${externalText(err)}`;
    case 404:
    case 410:
      return `GitHub does not show ${fullName} or this commit to the token, or the token may only read it. Give it write access to ${PERMISSION[task]}, or disconnect the repository if it no longer exists.`;
    default:
      return `GitHub did not accept the request: ${externalText(err)}`;
  }
}
