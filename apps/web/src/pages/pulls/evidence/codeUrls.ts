import type { Place } from '@/components/domain/evidence/readings';
import type { PullRequestReport } from '@/data/types';

/**
 * Addresses of the code a report talks about. Evidence belongs to commits, so a link never goes to
 * a branch that has moved on since. Null where the code cannot be opened in a browser: repositories
 * on the API's own computer and the sample have no address.
 */

export type CodeOwner = Pick<PullRequestReport, 'comparedWith'> & {
  pullRequest: Pick<PullRequestReport['pullRequest'], 'htmlUrl' | 'repoFullName' | 'headSha'>;
};

const REPOSITORY = /^[\w.-]+\/[\w.-]+$/;

/** "https://github.com/acme/customer-api", or null. The address comes from outside. */
function homeOf(report: CodeOwner, repoKey: string): string | null {
  const { htmlUrl } = report.pullRequest;
  if (!htmlUrl || !URL.canParse(htmlUrl) || !REPOSITORY.test(repoKey)) return null;
  const { protocol, origin } = new URL(htmlUrl);
  return protocol === 'https:' || protocol === 'http:' ? `${origin}/${repoKey}` : null;
}

/** The file at the commit that was read. `sha` is the commit in the pull request's repository. */
export function fileUrl(report: CodeOwner, place: Place, sha?: string | null): string | null {
  const { repoFullName, headSha } = report.pullRequest;
  const repoKey = place.repoKey ?? repoFullName;
  const home = homeOf(report, repoKey);
  const commit =
    repoKey === repoFullName
      ? (sha ?? headSha)
      : report.comparedWith?.find((other) => other.repoFullName === repoKey)?.sha;
  if (!home || !commit) return null;
  const path = place.file.split('/').map(encodeURIComponent).join('/');
  return `${home}/blob/${commit}/${path}${place.line ? `#L${place.line}` : ''}`;
}

export function commitUrl(report: CodeOwner, sha: string, repoKey?: string): string | null {
  const home = homeOf(report, repoKey ?? report.pullRequest.repoFullName);
  return home && `${home}/commit/${sha}`;
}

export function compareUrl(report: CodeOwner, base: string, head: string): string | null {
  const home = homeOf(report, report.pullRequest.repoFullName);
  return home && `${home}/compare/${base}...${head}`;
}
