import type { IRepository } from '../../db/models';
import { AppError, isAppError, unprocessable } from '../../lib/errors';
import { redact } from '../ai/redact';

/**
 * Failures of GitHub and git in words that tell an administrator what to do. The texts are stored
 * and shown, so whatever comes from outside is scrubbed and capped.
 */

export const NO_GITHUB_TOKEN =
  'GitHub is not connected. Add an access token under Integrations, then try again.';

const MAX_LENGTH = 500;

type Named = Pick<IRepository, 'fullName' | 'defaultBranch'>;

/** HTTP status that GitHub answered with; null when there was no answer or it was not GitHub. */
export function githubStatus(err: unknown): number | null {
  if (!isAppError(err) || err.code !== 'upstream_error') return null;
  const status = (err.details as { status?: unknown } | undefined)?.status;
  return typeof status === 'number' ? status : null;
}

/** Text from git, GitHub or the network, safe to store. */
export function externalText(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  return redact(message).slice(0, MAX_LENGTH);
}

/** GitHub answers 403 both for a missing permission and for too many requests. */
const isRateLimited = (err: unknown) =>
  githubStatus(err) === 429 || (githubStatus(err) === 403 && /rate limit/i.test(externalText(err)));

export function explainRepositoryError({ fullName, defaultBranch }: Named, err: unknown): string {
  const text = externalText(err);
  if (!isAppError(err) || err.code !== 'upstream_error') return text;
  if (isRateLimited(err)) {
    return 'The request limit of GitHub is used up for now. Try again in an hour.';
  }
  switch (githubStatus(err)) {
    case 401:
      return 'GitHub does not accept the access token any more. Connect GitHub again under Integrations.';
    case 403:
      return `The GitHub token may not read ${fullName}. Give it read access to the contents of the repository.`;
    case 404:
      return `GitHub does not show ${fullName} to this token. The repository was deleted, renamed or made private, or the token has lost access. Restore the access or disconnect the repository.`;
    case 409:
      return `${fullName} has no commits yet.`;
    case 422:
      return `The branch "${defaultBranch}" of ${fullName} cannot be read. Check the default branch on GitHub.`;
    default:
      return `GitHub could not be reached: ${text}`;
  }
}

/**
 * The same for someone who is waiting for an answer: 422 when it stays like this until a person
 * changes something, 502 when it may work in a minute. Everything that GitHub has not caused is
 * passed on, because a mistake of ours has to be logged and must not look like one of theirs.
 */
export function toRequestError(repository: Named, err: unknown): unknown {
  if (!isAppError(err) || err.code !== 'upstream_error') return err;
  const message = explainRepositoryError(repository, err);
  const status = githubStatus(err);
  return status !== null && [401, 403, 404].includes(status) && !isRateLimited(err)
    ? unprocessable(message)
    : new AppError(502, 'upstream_error', message);
}
