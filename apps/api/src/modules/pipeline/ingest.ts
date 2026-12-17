import type { EvidenceDraft, PlannedCheck } from '@bifrost/shared';
import type { IValidationRun } from '../../db/models';
import { webAddress } from './runnerAccess';
import { missingEvidence, resultEvidence } from './runnerEvidence';
import { matchResults } from './runnerResults';
import { endAndAssess } from './runs';

/**
 * Ends a run with the answer of its runner. An answer for another run or commit is refused, and then
 * the run ends without any result instead of with the wrong ones.
 */
export async function ingestResults(
  run: IValidationRun,
  answer: unknown,
  runUrl: string | null,
): Promise<void> {
  const matched = matchResults(run, answer);
  if ('refused' in matched) {
    return endAndAssess(run, { status: 'failed', error: matched.refused });
  }
  const { checks, notes } = matched;
  const draftOf = (check: PlannedCheck): EvidenceDraft => {
    const result = checks.get(check.checkId);
    if (result) return resultEvidence(check, run.headSha, result, webAddress(runUrl));
    return missingEvidence(
      check,
      run.headSha,
      result === null
        ? 'The runner sent more than one result for this check, so none of them counts'
        : 'The runner sent no result for this check',
    );
  };
  await endAndAssess(run, { status: 'completed', error: null, notes, draftOf });
}
