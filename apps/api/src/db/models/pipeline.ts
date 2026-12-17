import mongoose, { Schema, Types, model, type Model } from 'mongoose';
import {
  DECISIONS,
  EVIDENCE_CATEGORIES,
  EVIDENCE_STATUSES,
  EXECUTORS,
  PR_GITHUB_STATES,
  PR_PIPELINE_STATES,
  RISK_BANDS,
  RUN_STATUSES,
  SEVERITIES,
  type AiAnalysisDTO,
  type Criticality,
  type Decision,
  type DependencyGraph,
  type EvidenceCategory,
  type EvidenceStatus,
  type Executor,
  type FactorScore,
  type GateResult,
  type ImpactAnalysis,
  type ImpactCoverage,
  type PlannedCheck,
  type PrGithubState,
  type PrPipelineState,
  type RiskBand,
  type RiskPolicy,
  type RunStatus,
  type RunnerRequest,
  type Severity,
  type ValidationPlan,
} from '@bifrost/shared';

/** The pull-request pipeline: PR → analysis → validation run → evidence → risk → AI explanation. */

const getModel = <T>(name: string, schema: Schema<T>): Model<T> =>
  (mongoose.models[name] as Model<T> | undefined) ?? model<T>(name, schema);

// ── PullRequest ────────────────────────────────────────────────────────
export interface IPullRequest {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  projectId: Types.ObjectId;
  repositoryId: Types.ObjectId;
  repoKey: string;
  repoFullName: string;
  number: number;
  title: string;
  body: string;
  author: string;
  htmlUrl: string | null;
  baseBranch: string;
  baseSha: string;
  headBranch: string;
  headSha: string;
  /** The head lives in someone else's repository, so its code must not be executed. */
  fromFork: boolean;
  githubState: PrGithubState;
  pipelineState: PrPipelineState;
  pipelineError: string | null;
  /** Denormalised "latest result for the current head" for fast lists and analytics. */
  latest: {
    headSha: string | null;
    analysisId: Types.ObjectId | null;
    validationRunId: Types.ObjectId | null;
    assessmentId: Types.ObjectId | null;
    aiAnalysisId: Types.ObjectId | null;
    decision: Decision | null;
    riskScore: number | null;
    riskBand: RiskBand | null;
    impactCoveragePercent: number | null;
    affectedComponents: number;
    decidedAt: Date | null;
  };
  openedAt: Date;
  closedAt: Date | null;
  mergedAt: Date | null;
  mergeSha: string | null;
  lastEventAt: Date;
  createdAt: Date;
  updatedAt: Date;
}
const pullRequestSchema = new Schema<IPullRequest>(
  {
    organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
    projectId: { type: Schema.Types.ObjectId, ref: 'Project', required: true },
    repositoryId: { type: Schema.Types.ObjectId, ref: 'Repository', required: true },
    repoKey: { type: String, required: true },
    repoFullName: { type: String, required: true },
    number: { type: Number, required: true },
    title: { type: String, required: true, maxlength: 500 },
    body: { type: String, default: '', maxlength: 65_536 },
    author: { type: String, default: 'unknown' },
    htmlUrl: { type: String, default: null },
    baseBranch: { type: String, required: true },
    baseSha: { type: String, required: true },
    headBranch: { type: String, required: true },
    headSha: { type: String, required: true },
    fromFork: { type: Boolean, default: false },
    githubState: { type: String, enum: PR_GITHUB_STATES, default: 'open' },
    pipelineState: { type: String, enum: PR_PIPELINE_STATES, default: 'received' },
    pipelineError: { type: String, default: null },
    latest: {
      headSha: { type: String, default: null },
      analysisId: { type: Schema.Types.ObjectId, default: null },
      validationRunId: { type: Schema.Types.ObjectId, default: null },
      assessmentId: { type: Schema.Types.ObjectId, default: null },
      aiAnalysisId: { type: Schema.Types.ObjectId, default: null },
      decision: { type: String, enum: [...DECISIONS, null], default: null },
      riskScore: { type: Number, default: null },
      riskBand: { type: String, enum: [...RISK_BANDS, null], default: null },
      impactCoveragePercent: { type: Number, default: null },
      affectedComponents: { type: Number, default: 0 },
      decidedAt: { type: Date, default: null },
    },
    openedAt: { type: Date, required: true },
    closedAt: { type: Date, default: null },
    mergedAt: { type: Date, default: null },
    mergeSha: { type: String, default: null },
    lastEventAt: { type: Date, required: true },
  },
  { timestamps: true },
);
pullRequestSchema.index({ repositoryId: 1, number: 1 }, { unique: true });
pullRequestSchema.index({ organizationId: 1, projectId: 1, updatedAt: -1 });
pullRequestSchema.index({ organizationId: 1, 'latest.decision': 1 });
export const PullRequest = getModel('PullRequest', pullRequestSchema);

// ── ChangeAnalysis ─────────────────────────────────────────────────────
export interface IChangeAnalysis {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  projectId: Types.ObjectId;
  pullRequestId: Types.ObjectId;
  baseSha: string;
  headSha: string;
  changes: Array<{
    repoKey: string;
    path: string;
    status: 'added' | 'modified' | 'removed' | 'renamed';
    previousPath?: string;
    additions: number;
    deletions: number;
    componentNodeId: string | null;
  }>;
  impact: ImpactAnalysis;
  impactGraph: DependencyGraph;
  plan: ValidationPlan;
  contractChanges: unknown[];
  limitations: string[];
  /**
   * Commits the analysis read, one per repository of the project. `sha` is null when a repository
   * could not be read. Together with the stored evidence this makes a decision reproducible.
   */
  snapshots: Array<{
    repositoryId: Types.ObjectId;
    repoKey: string;
    branch: string;
    sha: string | null;
  }>;
  /** Criticality declared at the head commit. Stored components, which people can edit, win over it. */
  declaredCriticality: Array<{ nodeId: string; criticality: Criticality }>;
  stats: { filesAnalysed: number; repositories: number; durationMs: number };
  createdAt: Date;
}
const changeAnalysisSchema = new Schema<IChangeAnalysis>(
  {
    organizationId: { type: Schema.Types.ObjectId, required: true },
    projectId: { type: Schema.Types.ObjectId, required: true },
    pullRequestId: { type: Schema.Types.ObjectId, ref: 'PullRequest', required: true },
    baseSha: { type: String, required: true },
    headSha: { type: String, required: true },
    changes: { type: Schema.Types.Mixed, default: [] },
    impact: { type: Schema.Types.Mixed, required: true },
    impactGraph: { type: Schema.Types.Mixed, required: true },
    plan: { type: Schema.Types.Mixed, required: true },
    contractChanges: { type: Schema.Types.Mixed, default: [] },
    limitations: { type: [String], default: [] },
    snapshots: { type: Schema.Types.Mixed, default: [] },
    declaredCriticality: { type: Schema.Types.Mixed, default: [] },
    stats: { type: Schema.Types.Mixed, default: {} },
  },
  { timestamps: { createdAt: true, updatedAt: false }, minimize: false },
);
changeAnalysisSchema.index({ pullRequestId: 1, createdAt: -1 });
export const ChangeAnalysis = getModel('ChangeAnalysis', changeAnalysisSchema);

// ── ValidationRun ──────────────────────────────────────────────────────
export interface IValidationRun {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  projectId: Types.ObjectId;
  pullRequestId: Types.ObjectId;
  analysisId: Types.ObjectId;
  headSha: string;
  status: RunStatus;
  trigger: 'webhook' | 'manual' | 'rerun';
  runner: 'github_actions' | 'local' | 'static_only';
  /** Planned runner checks (subset of the analysis plan executed in isolation). */
  runnerChecks: PlannedCheck[];
  runnerRequest: RunnerRequest | null;
  /** Unique id embedded in the GitHub Actions run name so the run can be found and verified. */
  correlationId: string;
  externalRunId: string | null;
  externalRunUrl: string | null;
  checksPlanned: number;
  checksCompleted: number;
  /** Atomic counter used to assign E-001, E-002, … within this run. */
  evidenceSeq: number;
  startedAt: Date | null;
  finishedAt: Date | null;
  deadlineAt: Date | null;
  error: string | null;
  /** Things a reader of the results should know, such as results that were not asked for. */
  notes: string[];
  createdAt: Date;
  updatedAt: Date;
}
const validationRunSchema = new Schema<IValidationRun>(
  {
    organizationId: { type: Schema.Types.ObjectId, required: true },
    projectId: { type: Schema.Types.ObjectId, required: true },
    pullRequestId: { type: Schema.Types.ObjectId, ref: 'PullRequest', required: true },
    analysisId: { type: Schema.Types.ObjectId, ref: 'ChangeAnalysis', required: true },
    headSha: { type: String, required: true },
    status: { type: String, enum: RUN_STATUSES, default: 'queued' },
    trigger: { type: String, enum: ['webhook', 'manual', 'rerun'], default: 'webhook' },
    runner: { type: String, enum: ['github_actions', 'local', 'static_only'], required: true },
    runnerChecks: { type: Schema.Types.Mixed, default: [] },
    runnerRequest: { type: Schema.Types.Mixed, default: null },
    correlationId: { type: String, required: true, unique: true },
    externalRunId: { type: String, default: null },
    externalRunUrl: { type: String, default: null },
    checksPlanned: { type: Number, default: 0 },
    checksCompleted: { type: Number, default: 0 },
    evidenceSeq: { type: Number, default: 0 },
    startedAt: { type: Date, default: null },
    finishedAt: { type: Date, default: null },
    deadlineAt: { type: Date, default: null },
    error: { type: String, default: null },
    notes: { type: [String], default: [] },
  },
  { timestamps: true, minimize: false },
);
validationRunSchema.index({ pullRequestId: 1, createdAt: -1 });
validationRunSchema.index({ status: 1, deadlineAt: 1 });
export const ValidationRun = getModel('ValidationRun', validationRunSchema);

// ── EvidenceRecord ─────────────────────────────────────────────────────
export interface IEvidenceRecord {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  projectId: Types.ObjectId;
  pullRequestId: Types.ObjectId;
  validationRunId: Types.ObjectId;
  headSha: string;
  evidenceId: string;
  sequence: number;
  key: string;
  category: EvidenceCategory;
  checkName: string;
  status: EvidenceStatus;
  severity: Severity;
  required: boolean;
  title: string;
  summary: string;
  executor: Executor;
  source: {
    repoKey?: string;
    file?: string;
    line?: number;
    baseSha?: string;
    headSha?: string;
  } | null;
  details: Record<string, unknown>;
  relatedNodeIds: string[];
  reproduce: { command?: string; description: string } | null;
  startedAt: string | null;
  finishedAt: string | null;
  durationMs: number | null;
  runUrl: string | null;
  createdAt: Date;
}
const evidenceRecordSchema = new Schema<IEvidenceRecord>(
  {
    organizationId: { type: Schema.Types.ObjectId, required: true },
    projectId: { type: Schema.Types.ObjectId, required: true },
    pullRequestId: { type: Schema.Types.ObjectId, ref: 'PullRequest', required: true },
    validationRunId: { type: Schema.Types.ObjectId, ref: 'ValidationRun', required: true },
    headSha: { type: String, required: true },
    evidenceId: { type: String, required: true },
    sequence: { type: Number, required: true },
    key: { type: String, required: true },
    category: { type: String, enum: EVIDENCE_CATEGORIES, required: true },
    checkName: { type: String, required: true },
    status: { type: String, enum: EVIDENCE_STATUSES, required: true },
    severity: { type: String, enum: SEVERITIES, required: true },
    required: { type: Boolean, required: true },
    title: { type: String, required: true },
    summary: { type: String, default: '' },
    executor: { type: String, enum: EXECUTORS, required: true },
    source: { type: Schema.Types.Mixed, default: null },
    details: { type: Schema.Types.Mixed, default: {} },
    relatedNodeIds: { type: [String], default: [] },
    reproduce: { type: Schema.Types.Mixed, default: null },
    startedAt: { type: String, default: null },
    finishedAt: { type: String, default: null },
    durationMs: { type: Number, default: null },
    runUrl: { type: String, default: null },
  },
  { timestamps: { createdAt: true, updatedAt: false }, minimize: false },
);
evidenceRecordSchema.index({ validationRunId: 1, evidenceId: 1 }, { unique: true });
evidenceRecordSchema.index({ validationRunId: 1, key: 1 }, { unique: true });
evidenceRecordSchema.index({ pullRequestId: 1, headSha: 1 });
evidenceRecordSchema.index({ organizationId: 1, projectId: 1, createdAt: -1 });
evidenceRecordSchema.index({ organizationId: 1, category: 1, status: 1 });
export const EvidenceRecord = getModel('EvidenceRecord', evidenceRecordSchema);

// ── RiskAssessment ─────────────────────────────────────────────────────
export interface IRiskAssessment {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  projectId: Types.ObjectId;
  pullRequestId: Types.ObjectId;
  validationRunId: Types.ObjectId;
  headSha: string;
  score: number;
  band: RiskBand;
  decision: Decision;
  decisionReasons: string[];
  factors: FactorScore[];
  gates: GateResult[];
  impactCoverage: ImpactCoverage;
  missingRequired: string[];
  unknowns: string[];
  policyVersion: string;
  calculationVersion: string;
  inputHash: string;
  /** Full policy used, so the decision can be recomputed later. */
  policy: RiskPolicy;
  createdAt: Date;
}
const riskAssessmentSchema = new Schema<IRiskAssessment>(
  {
    organizationId: { type: Schema.Types.ObjectId, required: true },
    projectId: { type: Schema.Types.ObjectId, required: true },
    pullRequestId: { type: Schema.Types.ObjectId, ref: 'PullRequest', required: true },
    validationRunId: { type: Schema.Types.ObjectId, ref: 'ValidationRun', required: true },
    headSha: { type: String, required: true },
    score: { type: Number, required: true, min: 0, max: 100 },
    band: { type: String, enum: RISK_BANDS, required: true },
    decision: { type: String, enum: DECISIONS, required: true },
    decisionReasons: { type: [String], default: [] },
    factors: { type: Schema.Types.Mixed, required: true },
    gates: { type: Schema.Types.Mixed, required: true },
    impactCoverage: { type: Schema.Types.Mixed, required: true },
    missingRequired: { type: [String], default: [] },
    unknowns: { type: [String], default: [] },
    policyVersion: { type: String, required: true },
    calculationVersion: { type: String, required: true },
    inputHash: { type: String, required: true },
    policy: { type: Schema.Types.Mixed, required: true },
  },
  { timestamps: { createdAt: true, updatedAt: false }, minimize: false },
);
riskAssessmentSchema.index({ pullRequestId: 1, createdAt: -1 });
riskAssessmentSchema.index({ organizationId: 1, createdAt: -1 });
export const RiskAssessment = getModel('RiskAssessment', riskAssessmentSchema);

// ── AiAnalysis ─────────────────────────────────────────────────────────
export interface IAiAnalysis extends Omit<AiAnalysisDTO, 'id' | 'pullRequestId' | 'createdAt'> {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  projectId: Types.ObjectId;
  pullRequestId: Types.ObjectId;
  validationRunId: Types.ObjectId;
  assessmentId: Types.ObjectId;
  /** Fingerprint of the exact model input; identical input reuses a stored analysis. */
  inputHash: string;
  createdAt: Date;
}
const aiAnalysisSchema = new Schema<IAiAnalysis>(
  {
    organizationId: { type: Schema.Types.ObjectId, required: true },
    projectId: { type: Schema.Types.ObjectId, required: true },
    pullRequestId: { type: Schema.Types.ObjectId, ref: 'PullRequest', required: true },
    validationRunId: { type: Schema.Types.ObjectId, ref: 'ValidationRun', required: true },
    assessmentId: { type: Schema.Types.ObjectId, ref: 'RiskAssessment', required: true },
    headSha: { type: String, required: true },
    inputHash: { type: String, required: true, index: true },
    source: { type: String, enum: ['grok', 'deterministic'], required: true },
    model: { type: String, default: null },
    promptVersion: { type: String, required: true },
    decisionAtGeneration: { type: String, enum: DECISIONS, required: true },
    headline: { type: String, required: true },
    summary: { type: String, required: true },
    overallSeverity: { type: String, enum: SEVERITIES, required: true },
    findings: { type: Schema.Types.Mixed, default: [] },
    hypotheses: { type: Schema.Types.Mixed, default: [] },
    remediationPlan: { type: [String], default: [] },
    reviewerChecklist: { type: [String], default: [] },
    unknowns: { type: [String], default: [] },
    prSummaryMarkdown: { type: String, default: '' },
    validation: { type: Schema.Types.Mixed, required: true },
    usage: { type: Schema.Types.Mixed, default: null },
    error: { type: String, default: null },
  },
  { timestamps: { createdAt: true, updatedAt: false }, minimize: false },
);
aiAnalysisSchema.index({ pullRequestId: 1, createdAt: -1 });
aiAnalysisSchema.index({ organizationId: 1, createdAt: -1 });
export const AiAnalysis = getModel('AiAnalysis', aiAnalysisSchema);
