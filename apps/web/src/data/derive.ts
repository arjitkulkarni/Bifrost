import type {
  ApprovalDTO,
  ApprovalStateDTO,
  Criticality,
  Decision,
  EvidenceForRisk,
  EvidenceRecordDTO,
  ProjectDTO,
  PullRequestSummaryDTO,
  ReleaseDTO,
  RepositoryDTO,
  RiskPolicy,
} from '@bifrost/shared';
import { scoreRisk, type RiskScore } from '@bifrost/engine/risk';
import { hasRole, type Actor } from './actor';
import type { StoredPull, StoredRelease, WorkspaceState } from './types';

/**
 * Everything the screens show that is not a stored fact: the evidence in effect, the risk
 * assessment, the approval state, and the list rows built from them.
 */

const criticalityCache = new WeakMap<object, Record<string, Criticality>>();

/** Component node id -> criticality, for the components as they are now. */
export function criticalityMap(state: WorkspaceState): Record<string, Criticality> {
  let map = criticalityCache.get(state.components);
  if (!map) {
    map = Object.fromEntries(state.components.map((c) => [c.nodeId, c.criticality]));
    criticalityCache.set(state.components, map);
  }
  return map;
}

/** Open pull requests follow the current policy. Finished ones keep the one they were decided under. */
export function policyFor(state: WorkspaceState, pull: StoredPull): RiskPolicy {
  return pull.frozen?.policy ?? state.projects.find((p) => p.id === pull.projectId)!.policy;
}

export const isRunActive = (pull: StoredPull) => pull.arrived !== null;

export const isContractBreak = (e: EvidenceRecordDTO) =>
  e.category === 'api_contract' && e.status === 'failed';

/** Stored results with the two things layered on top that can hide them: an active run and manual overrides. */
export function effectiveEvidence(pull: StoredPull): EvidenceRecordDTO[] {
  const { arrived, overrides } = pull;
  if (!arrived && Object.keys(overrides).length === 0) return pull.evidence;
  return pull.evidence.map((e) => {
    if (arrived && !arrived.includes(e.key)) {
      const { startedAt: _s, finishedAt: _f, durationMs: _d, ...rest } = e;
      return {
        ...rest,
        status: 'not_run',
        severity: 'info',
        title: `${e.checkName}: waiting for a result`,
        summary: 'This run has not reported the check yet.',
        details: {},
      };
    }
    const override = overrides[e.key];
    if (!override) return e;
    return {
      ...e,
      status: override.status,
      executor: 'manual',
      severity:
        override.status === 'failed' ? 'high' : override.status === 'warning' ? 'medium' : 'info',
      title: `${e.checkName} set to ${override.status.replace('_', ' ')} by hand`,
      summary: `${override.by} set this result. The check itself reported: ${e.title}.`,
    };
  });
}

export const toRiskEvidence = (e: EvidenceRecordDTO): EvidenceForRisk => ({
  evidenceId: e.evidenceId,
  key: e.key,
  category: e.category,
  status: e.status,
  severity: e.severity,
  required: e.required,
  executor: e.executor,
  relatedNodeIds: e.relatedNodeIds,
  details: e.details,
});

interface Derived {
  policy: RiskPolicy;
  criticality: Record<string, Criticality>;
  evidence: EvidenceRecordDTO[];
  assessment: RiskScore;
}

const derivedCache = new WeakMap<StoredPull, Derived>();

/** Cached per pull request object. State is immutable, so a change always brings a new object. */
export function derivePull(state: WorkspaceState, pull: StoredPull): Derived {
  const policy = policyFor(state, pull);
  const criticality = pull.frozen?.criticality ?? criticalityMap(state);
  const cached = derivedCache.get(pull);
  if (cached && cached.policy === policy && cached.criticality === criticality) return cached;
  const evidence = effectiveEvidence(pull);
  const assessment = scoreRisk({
    evidence: evidence.map(toRiskEvidence),
    impact: pull.impact,
    componentCriticality: criticality,
    policy,
  });
  const derived = { policy, criticality, evidence, assessment };
  derivedCache.set(pull, derived);
  return derived;
}

export function deriveAll(state: WorkspaceState): void {
  for (const pull of Object.values(state.pulls)) {
    derivePull(state, pull);
    toApprovals(pull);
  }
  for (const project of state.projects) toProject(state, project.id);
  for (const release of state.releases) toRelease(state, release);
}

export function toSummary(state: WorkspaceState, pull: StoredPull): PullRequestSummaryDTO {
  const { assessment } = derivePull(state, pull);
  return {
    id: pull.id,
    projectId: pull.projectId,
    repositoryId: pull.repositoryId,
    repoFullName: pull.repoKey,
    number: pull.number,
    title: pull.title,
    author: pull.author,
    htmlUrl: null,
    baseBranch: pull.baseBranch,
    headBranch: pull.headBranch,
    headSha: pull.headSha,
    githubState: pull.githubState,
    pipelineState: isRunActive(pull) ? 'validating' : 'reported',
    decision: assessment.decision,
    riskScore: assessment.score,
    riskBand: assessment.band,
    impactCoveragePercent: assessment.impactCoverage.percent,
    affectedComponents: pull.impact.affectedComponents.length,
    openedAt: pull.openedAt,
    updatedAt: pull.updatedAt,
  };
}

/** Newest first. An approval is stale when it was given for another commit. */
export const toApprovals = (pull: StoredPull): ApprovalDTO[] =>
  pull.approvals
    .map((a) => ({ ...a, pullRequestId: pull.id, stale: a.headSha !== pull.headSha }))
    // Stored oldest first. Reversing keeps two actions in the same millisecond in the right order.
    .reverse()
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

export const isReady = (d: Decision) => d === 'READY' || d === 'READY_WITH_WARNINGS';

/**
 * Only approvals for the current commit count, one per person, and a person's latest action
 * replaces their earlier ones. BLOCKED and INCOMPLETE need an override by an admin or owner.
 */
export function approvalState(
  pull: StoredPull,
  decision: Decision,
  policy: RiskPolicy,
  actor: Actor,
): ApprovalStateDTO {
  const latestByUser = new Map<string, ApprovalDTO>();
  for (const a of toApprovals(pull))
    if (!a.stale && !latestByUser.has(a.user.id)) latestByUser.set(a.user.id, a);
  const latest = [...latestByUser.values()];
  const blockedBy =
    latest.find((a) => a.action === 'block' || a.action === 'request_changes') ?? null;
  const overrides = latest.filter((a) => a.action === 'override_approve');
  const ready = isReady(decision);
  const required = ready
    ? policy.approvalsRequired[decision as 'READY' | 'READY_WITH_WARNINGS']
    : 1;
  const valid = ready
    ? latest.filter((a) => a.action === 'approve' || a.action === 'override_approve')
    : overrides;

  let reason: string | null = null;
  if (pull.githubState !== 'open') reason = `This pull request is ${pull.githubState}.`;
  else if (isRunActive(pull)) reason = 'A validation run is in progress. Wait for its result.';
  else if (!hasRole(actor, 'reviewer'))
    reason = `Your role is ${actor.role}. Approving takes the reviewer role or higher.`;
  else if (decision === 'BLOCKED')
    reason = 'The decision is BLOCKED. Fix the cause, or ask an admin or owner to override it.';
  else if (decision === 'INCOMPLETE')
    reason =
      'Required evidence is missing. Run the missing checks, or ask an admin or owner to override it.';
  else if (latestByUser.get(actor.id)?.action === 'approve')
    reason = 'You already approved this commit.';

  return {
    required,
    validApprovals: valid.length,
    blockedBy,
    canApprove: reason === null,
    reason,
    approvedForRelease: !blockedBy && valid.length >= required,
  };
}

export function toProject(state: WorkspaceState, projectId: string): ProjectDTO {
  const project = state.projects.find((p) => p.id === projectId)!;
  const pulls = Object.values(state.pulls).filter((p) => p.projectId === projectId);
  const latest = pulls.reduce<StoredPull | null>(
    (best, p) => (!best || p.assessedAt > best.assessedAt ? p : best),
    null,
  );
  return {
    ...project,
    repositoryCount: state.repositories.filter((r) => r.projectId === projectId).length,
    componentCount: state.components.filter((c) => c.projectId === projectId).length,
    openPullRequests: pulls.filter((p) => p.githubState === 'open').length,
    lastDecision: latest ? derivePull(state, latest).assessment.decision : null,
  };
}

export const toRepository = (
  state: WorkspaceState,
  repo: WorkspaceState['repositories'][number],
): RepositoryDTO => ({
  ...repo,
  componentCount: state.components.filter((c) => c.repositoryId === repo.id).length,
});

const NO_ACTOR: Actor = { id: '', name: '', email: '', role: 'viewer', sample: true };

export function toRelease(state: WorkspaceState, release: StoredRelease): ReleaseDTO {
  const pull = state.pulls[release.pullRequestId]!;
  const { assessment, policy } = derivePull(state, pull);
  const approvals = approvalState(pull, assessment.decision, policy, NO_ACTOR);
  return {
    ...release,
    projectId: pull.projectId,
    prNumber: pull.number,
    repoFullName: pull.repoKey,
    title: pull.title,
    mergedAt: pull.mergedAt!,
    decisionAtMerge: assessment.decision,
    riskScoreAtMerge: assessment.score,
    riskBandAtMerge: assessment.band,
    approvedForRelease: approvals.approvedForRelease,
    approvals: approvals.validApprovals,
  };
}
