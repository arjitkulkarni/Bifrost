import type {
  ApprovalDTO,
  ChangedFileDTO,
  EvidenceRecordDTO,
  PullRequestSummaryDTO,
  RiskAssessmentDTO,
  ValidationRunDTO,
} from '@bifrost/shared';
import type {
  IApproval,
  IChangeAnalysis,
  IEvidenceRecord,
  IPullRequest,
  IRiskAssessment,
  IValidationRun,
} from '../../db/models';
import { iso } from '../../lib/validation';

/** Stored documents to the shapes of the API contract. Every field is named, so nothing else leaks. */

export function toPullRequestSummaryDTO(pr: IPullRequest): PullRequestSummaryDTO {
  return {
    id: String(pr._id),
    projectId: String(pr.projectId),
    repositoryId: String(pr.repositoryId),
    repoFullName: pr.repoFullName,
    number: pr.number,
    title: pr.title,
    author: pr.author,
    htmlUrl: pr.htmlUrl ?? null,
    baseBranch: pr.baseBranch,
    headBranch: pr.headBranch,
    headSha: pr.headSha,
    githubState: pr.githubState,
    pipelineState: pr.pipelineState,
    decision: pr.latest.decision ?? null,
    riskScore: pr.latest.riskScore ?? null,
    riskBand: pr.latest.riskBand ?? null,
    impactCoveragePercent: pr.latest.impactCoveragePercent ?? null,
    affectedComponents: pr.latest.affectedComponents ?? 0,
    openedAt: pr.openedAt.toISOString(),
    updatedAt: pr.updatedAt.toISOString(),
    pipelineError: pr.pipelineError ?? null,
  };
}

export const toChangedFileDTO = (change: IChangeAnalysis['changes'][number]): ChangedFileDTO => ({
  repoKey: change.repoKey,
  path: change.path,
  status: change.status,
  ...(change.previousPath ? { previousPath: change.previousPath } : {}),
  additions: change.additions,
  deletions: change.deletions,
  componentNodeId: change.componentNodeId ?? null,
});

/** The fields toValidationRunDTO reads. The request sent to the runner is large and stays inside. */
export type RunForReport = Omit<IValidationRun, 'runnerChecks' | 'runnerRequest'>;

export const toValidationRunDTO = (run: RunForReport): ValidationRunDTO => ({
  id: String(run._id),
  pullRequestId: String(run.pullRequestId),
  headSha: run.headSha,
  status: run.status,
  trigger: run.trigger,
  runner: run.runner,
  externalRunId: run.externalRunId ?? null,
  externalRunUrl: run.externalRunUrl ?? null,
  checksPlanned: run.checksPlanned,
  checksCompleted: run.checksCompleted,
  startedAt: iso(run.startedAt),
  finishedAt: iso(run.finishedAt),
  error: run.error ?? null,
  createdAt: run.createdAt.toISOString(),
  notes: run.notes ?? [],
});

/** What was never recorded is left out and not sent as null, because the contract has it optional. */
export const toEvidenceDTO = (e: IEvidenceRecord): EvidenceRecordDTO => ({
  id: String(e._id),
  evidenceId: e.evidenceId,
  projectId: String(e.projectId),
  pullRequestId: String(e.pullRequestId),
  validationRunId: String(e.validationRunId),
  headSha: e.headSha,
  key: e.key,
  category: e.category,
  checkName: e.checkName,
  status: e.status,
  severity: e.severity,
  required: e.required,
  title: e.title,
  summary: e.summary ?? '',
  executor: e.executor,
  details: e.details ?? {},
  relatedNodeIds: e.relatedNodeIds ?? [],
  ...(e.source ? { source: e.source } : {}),
  ...(e.reproduce ? { reproduce: e.reproduce } : {}),
  ...(e.startedAt ? { startedAt: e.startedAt } : {}),
  ...(e.finishedAt ? { finishedAt: e.finishedAt } : {}),
  ...(typeof e.durationMs === 'number' ? { durationMs: e.durationMs } : {}),
  ...(e.runUrl ? { runUrl: e.runUrl } : {}),
  createdAt: e.createdAt.toISOString(),
});

export const toRiskAssessmentDTO = (a: IRiskAssessment): RiskAssessmentDTO => ({
  id: String(a._id),
  pullRequestId: String(a.pullRequestId),
  headSha: a.headSha,
  score: a.score,
  band: a.band,
  decision: a.decision,
  decisionReasons: a.decisionReasons,
  factors: a.factors,
  gates: a.gates,
  impactCoverage: a.impactCoverage,
  missingRequired: a.missingRequired,
  unknowns: a.unknowns,
  policyVersion: a.policyVersion,
  calculationVersion: a.calculationVersion,
  inputHash: a.inputHash,
  weights: a.policy.weights,
  createdAt: a.createdAt.toISOString(),
});

/** An approval is for one commit. It stays on record when the head moves and no longer counts. */
export const toApprovalDTO = (approval: IApproval, headSha: string): ApprovalDTO => ({
  id: String(approval._id),
  pullRequestId: String(approval.pullRequestId),
  headSha: approval.headSha,
  action: approval.action,
  comment: approval.comment ?? '',
  user: { id: String(approval.userId), name: approval.userName },
  role: approval.role,
  decisionAtTime: approval.decisionAtTime ?? null,
  stale: approval.headSha !== headSha,
  createdAt: approval.createdAt.toISOString(),
});
