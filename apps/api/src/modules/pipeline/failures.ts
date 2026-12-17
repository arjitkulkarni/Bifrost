import { PermanentJobError } from '../../jobs/types';
import { isAppError } from '../../lib/errors';
import { dataText } from '../ai/safeText';
import { explainRepositoryError, githubStatus } from '../projects/repositoryErrors';
import type { RepositoryRow } from '../projects/repoModels';

/** Why something did not work, in words that can be stored and shown. */

const MAX_REASON = 500;

/** Text from a runner, git, GitHub or an exception: one line, without secrets, of limited length. */
export function reasonOf(err: unknown): string {
  const text = dataText(err instanceof Error ? err.message : String(err), MAX_REASON);
  return text || 'An unknown error occurred';
}

/** Ends a text like a sentence, so that another one can follow it. */
export const sentence = (text: string): string => (/[.!?…]$/.test(text) ? text : `${text}.`);

/**
 * Whether the answer stays the same when it is asked for again: no access, gone, not accepted.
 * A used-up request limit is none of these, although GitHub reports it with the same status.
 */
export function isLasting(err: unknown): boolean {
  if (!isAppError(err)) return false;
  const status = githubStatus(err) ?? err.status;
  if (status === 403 && /rate limit/i.test(err.message)) return false;
  return status >= 400 && status < 500 && ![408, 425, 429].includes(status);
}

/**
 * An error about a repository, explained for the person who can repair it. When trying again cannot
 * help, the job ends at once instead of repeating the same question.
 */
export function repositoryFailure(repository: RepositoryRow, err: unknown): Error {
  const reason = explainRepositoryError(repository, err);
  return isLasting(err) ? new PermanentJobError(reason) : new Error(reason, { cause: err });
}

export const notConnected = ({ repoFullName }: { repoFullName: string }): PermanentJobError =>
  new PermanentJobError(
    `${repoFullName} is no longer connected. Connect the repository again to analyse its pull requests.`,
  );
