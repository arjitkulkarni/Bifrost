import type { CommitState } from '../../providers/types';
import { groundsOf } from '../ai/explain/summary';
import { cite } from '../ai/explain/words';
import { clip } from '../ai/safeText';
import { isReady } from '../pullRequests/current';
import type { Standing } from './standing';

/** The commit status: one word that GitHub can act on, and one line that says why. */
export interface Readiness {
  state: CommitState;
  description: string;
}

/** GitHub refuses longer descriptions. */
const MAX_DESCRIPTION = 140;

/**
 * What comes first wins. A person who holds the commit back outweighs every result, an override
 * outweighs the decision and the failure it accepts, and a failure outweighs an older decision.
 */
export function readinessOf(standing: Standing): Readiness {
  const { isWorking, hold, overriddenBy, failure, decision } = standing;
  if (isWorking) return { state: 'pending', description: 'Analysing this commit' };
  if (hold) return { state: 'failure', description: holdText(hold) };
  if (overriddenBy !== null) {
    return { state: 'success', description: `Overridden by ${overriddenBy}` };
  }
  if (failure !== null) {
    return {
      state: 'error',
      description: clip(`The analysis failed: ${failure}`, MAX_DESCRIPTION),
    };
  }
  switch (decision) {
    case 'READY':
    case 'READY_WITH_WARNINGS':
      return { state: 'success', description: reasonOf(standing, 'Ready to merge') };
    case 'BLOCKED':
      return { state: 'failure', description: reasonOf(standing, 'Do not merge yet') };
    case 'INCOMPLETE':
      return { state: 'error', description: reasonOf(standing, 'Not enough evidence yet') };
    case null:
      return { state: 'pending', description: 'No result for this commit yet' };
  }
}

export const holdText = ({ name, action }: NonNullable<Standing['hold']>): string =>
  action === 'block' ? `Blocked by ${name}` : `Changes requested by ${name}`;

/** The headline of the report, with the ids to look up. What gets cut is never the ids. */
function reasonOf({ explained, approvals, decision }: Standing, withoutDetails: string): string {
  const open =
    isReady(decision) && approvals.counted < approvals.required
      ? `. Approvals: ${approvals.counted} of ${approvals.required}`
      : '';
  if (!explained) return `${withoutDetails}${open}`;
  const { facts, explanation } = explained;
  const { blocking, waiting, rest } = groundsOf(facts, explanation.points, explanation.gaps);
  const named =
    blocking[0]?.evidence ??
    (waiting[0] ? [waiting[0].evidence] : rest.length === 1 ? rest[0]!.evidence : []);
  const end = `${named.length > 0 ? ` ${cite(named, 2)}` : ''}${open}`;
  return `${clip(explanation.texts.headline, MAX_DESCRIPTION - end.length)}${end}`;
}
