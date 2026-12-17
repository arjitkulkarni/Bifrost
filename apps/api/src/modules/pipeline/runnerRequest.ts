import { runnerRequestSchema, type RunnerRequest } from '@bifrost/shared';
import type { IValidationRun } from '../../db/models';

/** Builds what a runner is asked to do. It is stored with the run, so it can be asked again. */

/** The whole request has to fit into one input of a GitHub workflow. */
const MAX_LENGTH = 60_000;
const MAX_TEST_FILES = 200;

export function buildRunnerRequest(run: Pick<IValidationRun, '_id' | 'headSha' | 'runnerChecks'>): {
  request: RunnerRequest;
  notes: string[];
} {
  const complete = requestOf(run, MAX_TEST_FILES);
  const isTooLong = JSON.stringify(complete).length > MAX_LENGTH;
  const request = isTooLong ? requestOf(run, 0) : complete;
  const named = isTooLong ? 0 : MAX_TEST_FILES;
  const longest = Math.max(0, ...run.runnerChecks.map((check) => check.testFiles?.length ?? 0));
  return {
    request,
    // The runner executes every test in any case. The names decide which failures it lists first.
    notes:
      longest > named
        ? [
            `${longest} test files reach this change. ${named > 0 ? `Only ${named} of them were` : 'None of them was'} named to the runner, so failures in the others are not listed first.`,
          ]
        : [],
  };
}

const requestOf = (
  { _id, headSha, runnerChecks }: Pick<IValidationRun, '_id' | 'headSha' | 'runnerChecks'>,
  maxTestFiles: number,
): RunnerRequest =>
  runnerRequestSchema.parse({
    protocolVersion: 1,
    runId: String(_id),
    repoKey: runnerChecks[0]?.repoKey,
    headSha,
    checks: runnerChecks.map((check) => {
      const testFiles = (check.testFiles ?? []).slice(0, maxTestFiles);
      return {
        checkId: check.checkId,
        kind: check.runnerKind,
        command: check.command,
        ...(check.downCommand ? { downCommand: check.downCommand } : {}),
        // Left out rather than empty: an empty list could be read as "run no tests".
        ...(testFiles.length > 0 ? { testFiles } : {}),
        required: check.required,
        ...(check.timeoutSeconds ? { timeoutSeconds: check.timeoutSeconds } : {}),
      };
    }),
  });
