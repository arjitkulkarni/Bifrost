import {
  ROLE_RANK,
  type ApprovalDTO,
  type ApprovalStateDTO,
  type RiskPolicy,
  type Role,
} from '@bifrost/shared';
import {
  Approval,
  Project,
  RiskAssessment,
  type IApproval,
  type IPullRequest,
  type IRiskAssessment,
} from '../../db/models';
import { currentResult, isPipelineWorking, isReady } from './current';
import { toApprovalDTO } from './mappers';
import { coversProblems, loadProblems } from './problems';

/**
 * The one place that decides whether a pull request is approved. Routes, the release record and the
 * commit status on GitHub all ask here, so they cannot disagree.
 *
 * Only actions for the current commit count, and only the latest one of each person. A ready
 * decision needs as many approvals as the policy says. Anything else, including no decision at all,
 * needs one override, and an override counts only while it covers every known problem.
 */

export interface ApprovalView {
  /** All recorded actions, newest first. Those for an earlier commit are marked as stale. */
  approvals: ApprovalDTO[];
  state: ApprovalStateDTO;
  /**
   * A counting override: who accepted the known problems. Null without one, and also while somebody
   * holds the commit back, because then the override releases nothing.
   */
  overriddenBy: string | null;
}

export interface Viewer {
  userId: string;
  role: Role;
}

export interface ApprovalFacts {
  pullRequest: Pick<IPullRequest, 'headSha' | 'latest' | 'githubState' | 'pipelineState'>;
  /** In any order. */
  approvals: readonly IApproval[];
  policy: RiskPolicy;
  /** What stands in the way of the current decision; null when its assessment is gone. */
  problems: readonly string[] | null;
  working: boolean;
  viewer: Viewer | null;
}

const newestFirst = (a: IApproval, b: IApproval): number =>
  b.createdAt.getTime() - a.createdAt.getTime() || String(b._id).localeCompare(String(a._id));

export function buildApprovalView(facts: ApprovalFacts): ApprovalView {
  const { pullRequest, policy } = facts;
  const { headSha } = pullRequest;
  const approvals = [...facts.approvals].sort(newestFirst);
  const result = currentResult(pullRequest);
  const decision = result?.decision ?? null;

  const byPerson = new Map<string, IApproval>();
  for (const approval of approvals) {
    const person = String(approval.userId);
    if (approval.headSha === headSha && !byPerson.has(person)) byPerson.set(person, approval);
  }
  const latest = [...byPerson.values()];
  const holding = latest.find((a) => a.action === 'block' || a.action === 'request_changes');
  const overrides = latest.filter((a) => a.action === 'override_approve');

  const accepts = (override: IApproval): boolean =>
    facts.problems === null
      ? // The details are gone after the retention period, but the same assessment has the same problems.
        override.assessmentId !== null &&
        String(override.assessmentId) === String(result?.assessmentId)
      : coversProblems(override.acceptedProblems, facts.problems);

  const counting = isReady(decision)
    ? latest.filter((a) => a.action === 'approve' || a.action === 'override_approve')
    : overrides.filter(accepts);
  const required = isReady(decision) ? policy.approvalsRequired[decision] : 1;
  const reason = whyNotApprove(facts, byPerson, counting.length === 0 ? overrides[0] : undefined);

  return {
    approvals: approvals.map((approval) => toApprovalDTO(approval, headSha)),
    state: {
      required,
      validApprovals: counting.length,
      blockedBy: holding ? toApprovalDTO(holding, headSha) : null,
      canApprove: reason === null,
      reason,
      approvedForRelease: !holding && counting.length >= required,
    },
    overriddenBy: isReady(decision) || holding ? null : (counting[0]?.userName ?? null),
  };
}

/** Why this person cannot record a plain approval at the moment. Null when they can. */
function whyNotApprove(
  { pullRequest, working, viewer }: ApprovalFacts,
  byPerson: ReadonlyMap<string, IApproval>,
  /** An override for this commit that covers the problems no longer. */
  outdated: IApproval | undefined,
): string | null {
  const decision = currentResult(pullRequest)?.decision ?? null;
  if (pullRequest.githubState !== 'open') return `This pull request is ${pullRequest.githubState}.`;
  if (working) return 'A validation run is in progress. Wait for its result.';
  if (!viewer) return 'Approving takes a signed-in person with the reviewer role or higher.';
  if (ROLE_RANK[viewer.role] < ROLE_RANK.reviewer) {
    return `Your role is ${viewer.role}. Approving takes the reviewer role or higher.`;
  }
  // Without this, a commit that somebody has released would seem to be held back for no reason.
  const before = outdated
    ? `The override by ${outdated.userName} does not cover what the checks say now. `
    : '';
  if (decision === 'BLOCKED') {
    return `${before}The decision is BLOCKED. Fix the cause, or ask an admin or owner to override it.`;
  }
  if (decision === 'INCOMPLETE') {
    return `${before}Required evidence is missing. Run the missing checks, or ask an admin or owner to override it.`;
  }
  if (decision === null) {
    return 'There is no decision for this commit yet. Run the analysis, or ask an admin or owner to override it.';
  }
  return byPerson.get(viewer.userId)?.action === 'approve'
    ? 'You already approved this commit.'
    : null;
}

/** The fields of an assessment that approvals depend on. */
export const ASSESSMENT_FIELDS =
  'organizationId validationRunId decision gates missingRequired policy';
export type AssessmentForApprovals = Pick<
  IRiskAssessment,
  '_id' | 'organizationId' | 'validationRunId' | 'decision' | 'gates' | 'missingRequired' | 'policy'
>;

/** Without a viewer, `canApprove` is false. */
export async function loadApprovalState(
  pullRequest: IPullRequest,
  viewer: Viewer | null = null,
): Promise<ApprovalView> {
  const { organizationId } = pullRequest;
  const assessmentId = currentResult(pullRequest)?.assessmentId ?? null;
  const [approvals, assessment, project, working] = await Promise.all([
    Approval.find({ organizationId, pullRequestId: pullRequest._id }).lean<IApproval[]>(),
    assessmentId
      ? RiskAssessment.findOne({ _id: assessmentId, organizationId })
          .select(ASSESSMENT_FIELDS)
          .lean<AssessmentForApprovals>()
      : null,
    Project.findOne({ _id: pullRequest.projectId, organizationId })
      .select('policy')
      .lean<{ policy: RiskPolicy }>(),
    isPipelineWorking(pullRequest),
  ]);
  return buildApprovalView({
    pullRequest,
    approvals,
    policy: policyInEffect(pullRequest, project?.policy, assessment?.policy),
    problems: await currentProblems(pullRequest, assessment),
    working,
    viewer,
  });
}

/** Open pull requests follow the current policy. Finished ones keep the one they were decided under. */
export function policyInEffect(
  pullRequest: Pick<IPullRequest, '_id' | 'githubState'>,
  ofProject: RiskPolicy | undefined,
  ofAssessment: RiskPolicy | undefined,
): RiskPolicy {
  const policy = pullRequest.githubState === 'open' ? ofProject : (ofAssessment ?? ofProject);
  // Guessing a policy could approve what the real one would hold back.
  if (!policy) throw new Error(`No risk policy for pull request ${String(pullRequest._id)}`);
  return policy;
}

/** No decision means no known problem. Null means that there are some and nobody can say which. */
export async function currentProblems(
  pullRequest: Pick<IPullRequest, 'headSha' | 'latest'>,
  assessment: AssessmentForApprovals | null,
): Promise<string[] | null> {
  if (!currentResult(pullRequest)?.decision) return [];
  return assessment ? loadProblems(assessment) : null;
}
