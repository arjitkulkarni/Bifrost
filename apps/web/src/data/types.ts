import type {
  ApiKeyDTO,
  ApprovalAction,
  AuditLogDTO,
  ChangedFileDTO,
  ComponentDTO,
  Criticality,
  Decision,
  DependencyGraph,
  DeploymentDTO,
  EvidenceDraft,
  EvidenceRecordDTO,
  EvidenceStatus,
  ImpactAnalysis,
  MemberDTO,
  OrganizationDTO,
  OutboundWebhookDTO,
  PlannedCheck,
  PrGithubState,
  ProjectDTO,
  PullRequestReportDTO,
  ReleaseOutcome,
  RepositoryDTO,
  RiskPolicy,
  Role,
  TimelineEventDTO,
  ValidationRunDTO,
} from '@bifrost/shared';

/**
 * Types of the in-browser sample workspace. Hooks return the shared DTOs; the `Stored*` shapes
 * below hold only facts (evidence, approvals, outcomes). Anything that can be derived, such as
 * decisions, scores, coverage, approval state or analytics, is computed on read and never stored.
 */

// ── evidence details, by category (EvidenceDraft.details is untyped in the contract) ──

export interface ContractDetails {
  endpoint: string;
  producer: { repoKey: string; file: string; line: number };
  /** Response shapes as compact type text. */
  before: string;
  after: string;
  removedFields: string[];
  addedFields: string[];
  typeChanges: Array<{ field: string; from: string; to: string }>;
  possibleRenames: Array<{ from: string; to: string }>;
  consumers: Array<{ repoKey: string; file: string; line: number; reads: string; code?: string }>;
}
export interface RunnerDetails {
  command: string;
  exitCode: number | null;
  total?: number;
  passed?: number;
  failed?: number;
  skipped?: number;
  failures?: Array<{ file: string; line?: number; name: string; message: string }>;
  logExcerpt?: string;
}
export interface MigrationDetails {
  file: string;
  operations: Array<{
    kind: string;
    collection: string;
    field?: string;
    to?: string;
    destructive: boolean;
    line: number;
  }>;
  hasDown: boolean;
  destructive: boolean;
  up: { status: EvidenceStatus; documents: number; durationMs: number } | null;
  down: {
    status: EvidenceStatus;
    documents: number;
    durationMs: number;
    mismatches?: number;
  } | null;
}
export interface EnvironmentDetails {
  required: string[];
  environments: Record<string, string[]>;
  missing: Array<{ environment: string; key: string }>;
}
export interface PreviewDetails {
  deployment: string | null;
  routes: Array<{
    path: string;
    expectStatus: number;
    status: number | null;
    durationMs: number | null;
    missingKeys?: string[];
  }>;
}
export interface SecurityDetails {
  scannedFiles: number;
  findings: Array<{ file: string; line: number; rule: string; message: string }>;
}
export interface ImpactDetails {
  changedNodes: number;
  affectedNodes: number;
  unresolved: Array<{ file: string; line: number; message: string }>;
}

// ── stored state ──

export interface StoredProject {
  id: string;
  name: string;
  slug: string;
  description: string;
  policy: RiskPolicy;
  createdAt: string;
  updatedAt: string;
}

export interface StoredGraph {
  graph: DependencyGraph;
  generatedAt: string | null;
  snapshots: Record<string, string>;
  limitations: string[];
}

export interface StoredApproval {
  id: string;
  headSha: string;
  action: ApprovalAction;
  comment: string;
  user: { id: string; name: string };
  role: Role;
  decisionAtTime: Decision | null;
  createdAt: string;
}

/** A fix commit the app can push to a sample pull request. `results` is what validation finds afterwards. */
export interface StoredFix {
  title: string;
  commitMessage: string;
  description: string;
  files: ChangedFileDTO[];
  results: EvidenceDraft[];
}

export interface StoredPull {
  id: string;
  projectId: string;
  repositoryId: string;
  repoKey: string;
  number: number;
  title: string;
  body: string;
  author: string;
  baseBranch: string;
  headBranch: string;
  baseSha: string;
  headSha: string;
  githubState: PrGithubState;
  openedAt: string;
  updatedAt: string;
  /** When the first decision for the pull request was available. */
  decidedAt: string;
  assessedAt: string;
  mergedAt: string | null;
  mergedBy: string | null;
  changes: ChangedFileDTO[];
  impact: ImpactAnalysis;
  runs: ValidationRunDTO[];
  /** What the checks found at headSha. Manual overrides and active runs are layered on top on read. */
  evidence: EvidenceRecordDTO[];
  overrides: Record<string, { status: EvidenceStatus; by: string; at: string }>;
  /** Evidence keys that have reported back in the active run; null when no run is active. */
  arrived: string[] | null;
  fix: StoredFix | null;
  /** A contract check failed on an earlier commit. Fixing the break does not undo having caught it. */
  contractBreakCaught?: boolean;
  approvals: StoredApproval[];
  events: TimelineEventDTO[];
  /** Policy and criticality at merge or close. Null while open, when the current ones apply. */
  frozen: { policy: RiskPolicy; criticality: Record<string, Criticality> } | null;
}

export interface StoredRelease {
  id: string;
  pullRequestId: string;
  mergeSha: string;
  outcome: ReleaseOutcome;
  outcomeNote: string;
  incidentUrl: string | null;
  outcomeRecordedAt: string | null;
  deployments: DeploymentDTO[];
}

export interface WorkspaceState {
  /** Moment the sample dates are relative to. */
  anchor: string;
  organization: OrganizationDTO;
  projects: StoredProject[];
  repositories: Array<Omit<RepositoryDTO, 'componentCount'>>;
  components: ComponentDTO[];
  graphs: Record<string, StoredGraph>;
  pulls: Record<string, StoredPull>;
  releases: StoredRelease[];
  members: MemberDTO[];
  webhooks: OutboundWebhookDTO[];
  apiKeys: ApiKeyDTO[];
  audit: AuditLogDTO[];
  /** The untouched original of an entry changed by the tamper demonstration. */
  tampered: AuditLogDTO | null;
}

/** An audit entry before it is numbered and hashed. */
export interface AuditDraft {
  action: string;
  actor: AuditLogDTO['actor'];
  target: AuditLogDTO['target'];
  metadata?: Record<string, unknown>;
  createdAt?: string;
}

// ── hook inputs and results that the REST contract does not define ──

/** Accepts "" and null, so values from search params and selects can be passed straight in. */
type Optional<T> = T | '' | null;

export interface PageFilters {
  page?: number;
  pageSize?: number;
}
export interface PullRequestFilters extends PageFilters {
  projectId?: Optional<string>;
  decision?: Optional<Decision>;
  state?: Optional<PrGithubState>;
  q?: Optional<string>;
  sort?: 'updatedAt' | 'openedAt' | 'riskScore' | 'number';
  order?: 'asc' | 'desc';
}
export interface ReleaseFilters extends PageFilters {
  projectId?: Optional<string>;
  outcome?: Optional<ReleaseOutcome>;
  q?: Optional<string>;
}
export interface AuditFilters extends PageFilters {
  action?: Optional<string>;
  targetType?: Optional<string>;
  targetId?: Optional<string>;
  q?: Optional<string>;
}

export interface SuggestedFix {
  title: string;
  commitMessage: string;
  description: string;
  files: ChangedFileDTO[];
}

/** Where a run is on its way to a decision. */
export interface RunProgress {
  /**
   * waiting: nothing has started yet. reading: the two sides of the change are being compared.
   * checking: checks are out. deciding: every check has answered or given up.
   */
  stage: 'waiting' | 'reading' | 'checking' | 'deciding';
  headSha: string;
  /** Checks with a result as the run counts them. `planned` is null until the change has been read. */
  done: number;
  planned: number | null;
  runner: ValidationRunDTO['runner'] | null;
  /** The run on GitHub, when there is one. */
  runUrl: string | null;
  /** Nothing has picked the commit up for a while. It can then be asked for again. */
  stalled: boolean;
}

/** The report of one pull request as the screens read it, from either workspace. */
export interface PullRequestReport extends PullRequestReportDTO {
  /**
   * Null once the newest commit has a decision, or when its analysis failed. Together with a `risk`
   * that is not provisional it means a rerun: everything else in the report is then still the last
   * complete result of the same commit, which stays in place until there is a new one.
   */
  progress: RunProgress | null;
  /** Sample only: `risk` counts the checks that are still out as missing, so it moves with them. */
  provisional: boolean;
  /** Checks of the run in progress that have not answered yet, in plan order. */
  waiting: PlannedCheck[];
  /** Sample only: a fix commit that useApplyFix can push, or null when there is nothing to fix. */
  suggestedFix: SuggestedFix | null;
  /** Sample only: evidence ids whose status was set by hand through useSetEvidenceOutcome. */
  overriddenEvidenceIds: string[];
}

/** The audit log as a chain, oldest entry first. */
export interface AuditChain {
  organizationId: string;
  entries: AuditLogDTO[];
  /** How many entries come before the first one here. Only the API has checked those. */
  earlier: number;
  /** Sample only: the untouched original of the entry that the tamper demonstration altered. */
  original: AuditLogDTO | null;
}

export interface PolicyUpdateResult {
  project: ProjectDTO;
  /** Open pull requests whose decision changed under the new policy. */
  changed: Array<{
    pullRequestId: string;
    number: number;
    title: string;
    from: Decision;
    to: Decision;
  }>;
  /** How many open pull requests were assessed again. */
  reassessed: number;
}
