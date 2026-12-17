import { runnerResultsSchema } from '@bifrost/shared';
import type { IValidationRun } from '../../db/models';
import { dataText, quotable } from '../ai/safeText';
import { shortSha } from '../pullRequests/links';
import type { CheckResult } from './runnerEvidence';

/**
 * Accepts or refuses the results file of a runner.
 *
 * Results are only worth something for the run and the commit they were made for. A file that names
 * another one is refused as a whole, because nothing in it can be trusted then.
 */

export type MatchedResults =
  | { refused: string }
  | {
      /** By check id. Null when the runner answered more than once, so that no answer counts. */
      checks: ReadonlyMap<string, CheckResult | null>;
      notes: string[];
    };

const MAX_LISTED = 3;

export function matchResults(
  run: Pick<IValidationRun, '_id' | 'headSha' | 'runnerChecks' | 'runnerRequest'>,
  raw: unknown,
): MatchedResults {
  const parsed = runnerResultsSchema.safeParse(raw);
  if (!parsed.success) {
    const problems = parsed.error.issues
      .slice(0, MAX_LISTED)
      .map((issue) => `${issue.path.join('.') || 'the file'}: ${issue.message}`);
    return refuse(`they do not have the expected form (${dataText(problems.join('; '), 300)})`);
  }
  const { runId, repoKey, headSha, checks } = parsed.data;
  const repository = run.runnerRequest?.repoKey ?? run.runnerChecks[0]?.repoKey;
  if (runId !== String(run._id)) return refuse('they belong to another run');
  if (repoKey !== repository) {
    return refuse(`they are for the repository ${quotable(repoKey)} and not for ${repository}`);
  }
  if (headSha !== run.headSha) {
    return refuse(
      `they are for commit ${quotable(shortSha(headSha))} and not for ${shortSha(run.headSha)}`,
    );
  }

  const requested = new Set(run.runnerChecks.map((check) => check.checkId));
  const found = new Map<string, CheckResult | null>();
  const unknown = new Set<string>();
  for (const check of checks) {
    if (!requested.has(check.checkId)) unknown.add(check.checkId);
    else found.set(check.checkId, found.has(check.checkId) ? null : check);
  }
  return { checks: found, notes: unknown.size > 0 ? [describeUnknown([...unknown])] : [] };
}

const refuse = (reason: string): MatchedResults => ({
  refused: `The results of the runner were not accepted: ${reason}`,
});

function describeUnknown(ids: string[]): string {
  const listed = ids.slice(0, MAX_LISTED).map((id) => quotable(id, 120));
  const rest = ids.length - listed.length;
  return `The runner also sent results that nobody asked for. They were ignored: ${listed.join(', ')}${rest > 0 ? ` and ${rest} more` : ''}.`;
}
