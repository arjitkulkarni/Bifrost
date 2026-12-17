import { runnerResultsSchema, type RunnerRequest, type RunnerResults } from '@bifrost/shared';

/**
 * Checks a results file. It was written next to code of a pull request, which could have put
 * anything into it: the content is data with a fixed form that belongs to one run, or it is refused.
 */

/** Results that cannot be used. The message is shown to people and contains nothing from the file. */
export class UnusableResults extends Error {}

/** More than the runner ever writes. Larger files are not read at all. */
export const MAX_RESULTS_BYTES = 5 * 1024 * 1024;
/** Validation reports every wrong element, which would take long for a list of a million zeros. */
const MAX_CHECKS = 100;
const MAX_FAILURES_PER_CHECK = 500;

export function parseResults(text: string, request: RunnerRequest): RunnerResults {
  let content: unknown;
  try {
    content = JSON.parse(text);
  } catch {
    throw new UnusableResults('The results of the runner are not valid JSON.');
  }
  if (hasOverlongList(content)) {
    throw new UnusableResults('The results of the runner contain far more entries than expected.');
  }
  const parsed = runnerResultsSchema.safeParse(content);
  if (!parsed.success) {
    const place = parsed.error.issues[0]?.path.map(String).join('.') || 'the file';
    throw new UnusableResults(
      `The results of the runner do not have the expected form (first problem: ${place}). The copy of bifrost-runner.mjs in the repository may be from another version of Bifröst.`,
    );
  }
  const results = parsed.data;
  for (const key of ['runId', 'repoKey', 'headSha'] as const) {
    if (results[key] !== request[key]) {
      throw new UnusableResults(`The results belong to another run, because ${key} is different.`);
    }
  }
  if (new Set(results.checks.map((check) => check.checkId)).size !== results.checks.length) {
    throw new UnusableResults('The results contain two answers for the same check.');
  }
  return results;
}

function hasOverlongList(content: unknown): boolean {
  const checks = (content as { checks?: unknown } | null)?.checks;
  if (!Array.isArray(checks)) return false;
  return (
    checks.length > MAX_CHECKS ||
    checks.some((check: { tests?: { failures?: unknown } } | null) => {
      const failures = check?.tests?.failures;
      return Array.isArray(failures) && failures.length > MAX_FAILURES_PER_CHECK;
    })
  );
}
