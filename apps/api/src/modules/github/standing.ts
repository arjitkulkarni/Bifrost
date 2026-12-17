import type { Decision } from '@bifrost/shared';
import { RiskAssessment, type IPullRequest, type IRiskAssessment } from '../../db/models';
import { explainFacts, type Explanation } from '../ai/explain';
import { loadFacts, type ExplanationFacts } from '../ai/facts';
import { dataText } from '../ai/safeText';
import { currentExplanation } from '../ai/store';
import { loadApprovalState } from '../pullRequests/approvalState';
import { WORKING_STATES, currentResult } from '../pullRequests/current';
import { textsOf, withoutRepositories } from './audience';

/** Where a commit stands, as far as people on GitHub are told. */
export interface Standing {
  /** Results are still being worked out, so whatever is known is about to change. */
  isWorking: boolean;
  /** Somebody holds the commit back. */
  hold: { name: string; action: 'block' | 'request_changes' } | null;
  /** Who accepted the known problems, when that counts. */
  overriddenBy: string | null;
  approvals: { required: number; counted: number };
  /** Why the last analysis gave up; null when it did not. */
  failure: string | null;
  decision: Decision | null;
  /** The decision in detail. Null without one, and when its details have been deleted. */
  explained: { facts: ExplanationFacts; explanation: Explanation } | null;
  /** What the language model wrote about this decision. */
  modelText: { summary: string; model: string } | null;
}

/** Decides which repositories may not be named, from everything that could be published. */
export type FindHidden = (material: unknown) => Promise<string[]>;

export async function loadStanding(
  pullRequest: IPullRequest,
  findHidden: FindHidden,
): Promise<Standing> {
  const isWorking = WORKING_STATES.includes(pullRequest.pipelineState);
  const { state, overriddenBy } = await loadApprovalState(pullRequest);
  const held = state.blockedBy;
  const base: Standing = {
    isWorking,
    hold: held && {
      name: nameOf(held.user.name),
      action: held.action === 'block' ? 'block' : 'request_changes',
    },
    overriddenBy: overriddenBy === null ? null : nameOf(overriddenBy),
    approvals: { required: state.required, counted: state.validApprovals },
    failure: null,
    decision: currentResult(pullRequest)?.decision ?? null,
    explained: null,
    modelText: null,
  };
  // The words are written when the result is there.
  if (isWorking) return base;

  const [facts, written] = await Promise.all([
    factsOf(pullRequest),
    currentExplanation(pullRequest),
  ]);
  const failure =
    pullRequest.pipelineState === 'failed'
      ? dataText(pullRequest.pipelineError ?? '', 600) || 'No reason was recorded.'
      : null;
  const modelText =
    written?.source === 'grok' ? { summary: written.summary, model: written.model ?? '' } : null;
  const hidden = await findHidden([facts && textsOf(facts), failure, modelText]);
  const shown = facts && withoutRepositories(facts, hidden);
  const isHidden = hidden.length > 0;
  return {
    ...base,
    failure: failure && isHidden ? 'The report says why.' : failure,
    explained: shown && { facts: shown, explanation: explainFacts(shown) },
    modelText: isHidden ? null : modelText,
  };
}

const nameOf = (value: string): string => dataText(value, 80) || 'somebody';

async function factsOf(pullRequest: IPullRequest): Promise<ExplanationFacts | null> {
  const assessmentId = currentResult(pullRequest)?.assessmentId;
  if (!assessmentId) return null;
  const assessment = await RiskAssessment.findOne({
    _id: assessmentId,
    organizationId: pullRequest.organizationId,
  }).lean<IRiskAssessment>();
  return assessment && loadFacts(pullRequest, assessment);
}
