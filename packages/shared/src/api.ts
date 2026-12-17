import { z } from 'zod';
import {
  API_KEY_SCOPES,
  APPROVAL_ACTIONS,
  COMPONENT_KINDS,
  CRITICALITIES,
  DECISIONS,
  EVIDENCE_CATEGORIES,
  EVIDENCE_STATUSES,
  OUTBOUND_EVENT_TYPES,
  RELEASE_OUTCOMES,
  ROLES,
  type ApiKeyScope,
  type ApprovalAction,
  type ComponentKind,
  type Criticality,
  type Decision,
  type EvidenceCategory,
  type OutboundEventType,
  type PrGithubState,
  type PrPipelineState,
  type ReleaseOutcome,
  type RiskBand,
  type Role,
  type RunStatus,
} from './enums';
import type { AiAnalysisDTO } from './ai';
import type { EvidenceForRisk, EvidenceRecordDTO } from './evidence';
import type { DependencyGraph, ImpactAnalysis } from './graph';
import { riskPolicySchema, type RiskAssessmentResult, type RiskPolicy } from './risk';
import type { ValidationPlan } from './validation';

/**
 * REST contract between the web app and the API (base path /api/v1).
 * Request schemas are Zod (validated server-side, reused client-side for forms);
 * response DTOs are plain interfaces.
 */

// ───────────────────────────── common ─────────────────────────────

export interface ApiErrorBody {
  error: {
    code: string;
    message: string;
    requestId?: string;
    details?: unknown;
  };
}

export const paginationQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  sort: z.string().max(40).optional(),
  order: z.enum(['asc', 'desc']).default('desc'),
});
export type PaginationQuery = z.infer<typeof paginationQuerySchema>;

export interface Paginated<T> {
  items: T[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

const objectId = z.string().regex(/^[a-f0-9]{24}$/i, 'invalid id');
export const objectIdSchema = objectId;

/**
 * A branch, tag or commit given by a person. Anything git could read as an option, a range, a
 * `ref:path` expression or a reflog entry is refused before it gets near a git command.
 */
export const gitRefSchema = z
  .string()
  .trim()
  .min(1)
  .max(255)
  .refine(
    (ref) =>
      !ref.startsWith('-') &&
      !ref.includes('..') &&
      !ref.includes('@{') &&
      !/[\s\u0000-\u001f\u007f:\\~^?*[]/.test(ref),
    'not a valid branch, tag or commit',
  );

/** What GET /meta tells the web app about this server. Never contains a secret. */
export interface MetaDTO {
  version: string;
  environment: string;
  features: {
    grokConfigured: boolean;
    /** The operator's own token may be used by the signed-in organisation. */
    githubServerToken: boolean;
    vercelServerToken: boolean;
    localRepositories: boolean;
    localRunner: boolean;
    inMemoryDatabase: boolean;
    workerMode: string;
  };
}

// ───────────────────────────── auth ─────────────────────────────

const password = z
  .string()
  .min(10, 'at least 10 characters')
  .max(128)
  .regex(/[a-z]/i, 'must contain a letter')
  .regex(/\d/, 'must contain a digit');

export const registerSchema = z.object({
  name: z.string().trim().min(1).max(100),
  email: z.string().trim().toLowerCase().email().max(254),
  password,
  organizationName: z.string().trim().min(2).max(100),
});
export type RegisterInput = z.infer<typeof registerSchema>;

export const loginSchema = z.object({
  email: z.string().trim().toLowerCase().email(),
  password: z.string().min(1).max(128),
});
export type LoginInput = z.infer<typeof loginSchema>;

export const switchOrgSchema = z.object({ organizationId: objectId });

export interface MembershipDTO {
  organizationId: string;
  organizationName: string;
  organizationSlug: string;
  role: Role;
}

export interface MeDTO {
  user: { id: string; name: string; email: string; createdAt: string };
  memberships: MembershipDTO[];
  activeOrganizationId: string;
  role: Role;
  csrfToken: string;
}

// ───────────────────────────── organisation & members ─────────────────────────────

export interface MemberDTO {
  userId: string;
  name: string;
  email: string;
  role: Role;
  joinedAt: string;
}

export const addMemberSchema = z.object({
  email: z.string().trim().toLowerCase().email(),
  role: z.enum(ROLES).refine((r) => r !== 'owner', 'owner cannot be assigned'),
});
export const updateMemberRoleSchema = z.object({
  role: z.enum(ROLES).refine((r) => r !== 'owner', 'owner cannot be assigned'),
});

export interface OrganizationDTO {
  id: string;
  name: string;
  slug: string;
  settings: { aiEnabled: boolean; aiModel: string | null; dataRetentionDays: number };
  createdAt: string;
}

export const updateOrgSettingsSchema = z.object({
  name: z.string().trim().min(2).max(100).optional(),
  aiEnabled: z.boolean().optional(),
  aiModel: z.string().trim().min(1).max(80).nullable().optional(),
  dataRetentionDays: z.number().int().min(7).max(3650).optional(),
});

// ───────────────────────────── projects, repositories, components ─────────────────────────────

export interface ProjectDTO {
  id: string;
  name: string;
  slug: string;
  description: string;
  policy: RiskPolicy;
  repositoryCount: number;
  componentCount: number;
  openPullRequests: number;
  lastDecision: Decision | null;
  createdAt: string;
  updatedAt: string;
}

export const createProjectSchema = z.object({
  name: z.string().trim().min(2).max(100),
  description: z.string().trim().max(1000).default(''),
});
export const updateProjectSchema = z.object({
  name: z.string().trim().min(2).max(100).optional(),
  description: z.string().trim().max(1000).optional(),
  policy: z.unknown().optional(),
});

export const policyPreviewSchema = z.object({ policy: riskPolicySchema });

/** An open pull request whose decision or score differs under another policy. */
export interface PolicyChangeDTO {
  pullRequestId: string;
  number: number;
  title: string;
  repoFullName: string;
  from: Decision;
  to: Decision;
  fromScore: number;
  toScore: number;
}
export interface PolicyPreviewDTO {
  /** Only pull requests whose decision changes. */
  changes: PolicyChangeDTO[];
  /** How many open pull requests with a decision were calculated again. */
  assessed: number;
}

/**
 * What the decision of one open pull request is calculated from. The web app runs the same scoring
 * function on it, so that moving a weight shows its effect at once and before anything is saved.
 */
export interface DecisionInputDTO {
  pullRequestId: string;
  number: number;
  title: string;
  repoFullName: string;
  /** A run is in progress, so part of the evidence has not arrived yet. */
  running: boolean;
  evidence: EvidenceForRisk[];
  impact: ImpactAnalysis;
  /** Component node id → criticality in effect, including what people changed. */
  componentCriticality: Record<string, Criticality>;
}

/** Answer of PATCH /projects/:id. */
export interface UpdatedProjectDTO extends ProjectDTO {
  /** What a new policy does to open pull requests; null when the policy was not changed. */
  policyImpact: PolicyPreviewDTO | null;
}

export type RepositoryProvider = 'github' | 'local';

export interface RepositoryDTO {
  id: string;
  projectId: string;
  provider: RepositoryProvider;
  repoKey: string;
  fullName: string;
  defaultBranch: string;
  htmlUrl: string | null;
  configStatus: 'valid' | 'missing' | 'invalid' | 'unknown';
  configIssues: string[];
  webhookStatus: 'active' | 'missing' | 'error' | 'not_applicable';
  runnerStatus: 'github_actions' | 'local' | 'not_configured';
  componentCount: number;
  lastSyncedAt: string | null;
  createdAt: string;
  /** What is wrong with the webhook and how to repair it. */
  webhookError?: string | null;
  /** Why checks cannot be executed for this repository at the moment. */
  runnerNote?: string | null;
  /** Why the last synchronisation failed. The dependency graph then lacks this repository's changes. */
  syncError?: string | null;
}

export const connectRepositorySchema = z.discriminatedUnion('provider', [
  z.object({
    provider: z.literal('github'),
    fullName: z
      .string()
      .trim()
      .regex(/^[\w.-]+\/[\w.-]+$/, 'expected owner/name'),
    installWebhook: z.boolean().default(true),
  }),
  z.object({
    provider: z.literal('local'),
    /** Absolute path of a local git repository (development mode only). */
    localPath: z.string().trim().min(1),
    fullName: z
      .string()
      .trim()
      .regex(/^[\w.-]+\/[\w.-]+$/, 'expected owner/name'),
  }),
]);
export type ConnectRepositoryInput = z.infer<typeof connectRepositorySchema>;

/**
 * A git repository on the computer the API runs on, offered for connecting. Only a server with
 * ALLOW_LOCAL_REPOS lists any, and only those in LOCAL_REPOS_ROOT that are stored as owner/name.
 */
export interface LocalRepositoryDTO {
  fullName: string;
  localPath: string;
}

/** Something that can be analysed by hand: an open pull request (GitHub) or a branch (local). */
export interface AnalysisCandidateDTO {
  /** Pull request number on GitHub; null for a local branch. */
  number: number | null;
  title: string;
  headRef: string;
  headSha: string;
  baseRef: string;
  author: string | null;
  updatedAt: string | null;
  /** Set when exactly this commit has been analysed already. */
  pullRequestId: string | null;
}

export interface ComponentDTO {
  id: string;
  projectId: string;
  repositoryId: string;
  repoKey: string;
  componentKey: string;
  /** Graph node id, e.g. component:owner/api:api. */
  nodeId: string;
  name: string;
  kind: ComponentKind;
  paths: string[];
  criticality: Criticality;
  source: 'config' | 'manual';
}

export const createComponentSchema = z.object({
  repositoryId: objectId,
  componentKey: z
    .string()
    .trim()
    .regex(/^[a-z0-9][a-z0-9-_]*$/)
    .max(64),
  name: z.string().trim().min(1).max(120),
  kind: z.enum(COMPONENT_KINDS),
  paths: z.array(z.string().trim().min(1)).min(1).max(50),
  criticality: z.enum(CRITICALITIES).default('medium'),
});
export const updateComponentSchema = createComponentSchema.partial().omit({ repositoryId: true });

export interface ProjectGraphDTO {
  graph: DependencyGraph;
  generatedAt: string | null;
  /** repoKey → sha the graph was built from. */
  snapshots: Record<string, string>;
  stats: { nodes: number; edges: number; byKind: Record<string, number>; inferredEdges: number };
  limitations: string[];
}

// ───────────────────────────── pull requests ─────────────────────────────

export const listPullRequestsQuerySchema = paginationQuerySchema.extend({
  projectId: objectId.optional(),
  decision: z.enum(DECISIONS).optional(),
  state: z.enum(['open', 'closed', 'merged']).optional(),
  q: z.string().trim().max(100).optional(),
});

export interface PullRequestSummaryDTO {
  id: string;
  projectId: string;
  repositoryId: string;
  repoFullName: string;
  number: number;
  title: string;
  author: string;
  htmlUrl: string | null;
  baseBranch: string;
  headBranch: string;
  headSha: string;
  githubState: PrGithubState;
  pipelineState: PrPipelineState;
  decision: Decision | null;
  riskScore: number | null;
  riskBand: RiskBand | null;
  impactCoveragePercent: number | null;
  affectedComponents: number;
  openedAt: string;
  updatedAt: string;
  /** Why the pipeline could not finish for the current commit, in words a person can act on. */
  pipelineError?: string | null;
}

/**
 * Starts an analysis by hand. A GitHub pull request is named by its number and everything else is
 * read from GitHub, because the result is published to that number. A local repository has no pull
 * requests, so a branch and a title are given instead.
 */
export const analysePullRequestSchema = z
  .object({
    repositoryId: objectId,
    number: z.number().int().positive().max(2_147_483_647).optional(),
    headRef: gitRefSchema.optional(),
    /** Defaults to the default branch of the repository. */
    baseRef: gitRefSchema.optional(),
    title: z.string().trim().min(1).max(300).optional(),
    body: z.string().max(20_000).default(''),
  })
  .refine((v) => (v.number === undefined) !== (v.headRef === undefined), {
    message: 'give either a pull request number or a branch',
    path: ['number'],
  })
  .refine((v) => v.headRef === undefined || v.title !== undefined, {
    message: 'a title is required',
    path: ['title'],
  });
export type AnalysePullRequestInput = z.input<typeof analysePullRequestSchema>;

/** Reports the end of a pull request of a local repository, where no webhook does it. */
export const closePullRequestSchema = z.object({
  merged: z.boolean(),
  /** Commit or branch that holds the merged result. Defaults to the base branch as it is now. */
  mergeRef: gitRefSchema.optional(),
});
export type ClosePullRequestInput = z.infer<typeof closePullRequestSchema>;

export interface ChangedFileDTO {
  repoKey: string;
  path: string;
  status: 'added' | 'modified' | 'removed' | 'renamed';
  previousPath?: string;
  additions: number;
  deletions: number;
  componentNodeId: string | null;
}

export interface ValidationRunDTO {
  id: string;
  pullRequestId: string;
  headSha: string;
  status: RunStatus;
  trigger: 'webhook' | 'manual' | 'rerun';
  runner: 'github_actions' | 'local' | 'static_only';
  externalRunId: string | null;
  externalRunUrl: string | null;
  checksPlanned: number;
  checksCompleted: number;
  startedAt: string | null;
  finishedAt: string | null;
  error: string | null;
  createdAt: string;
  /** Things a reader of the results should know, such as results that were not asked for. */
  notes?: string[];
}

export interface RiskAssessmentDTO extends RiskAssessmentResult {
  id: string;
  pullRequestId: string;
  headSha: string;
  weights: RiskPolicy['weights'];
  createdAt: string;
}

export interface ApprovalDTO {
  id: string;
  pullRequestId: string;
  headSha: string;
  action: ApprovalAction;
  comment: string;
  user: { id: string; name: string };
  role: Role;
  decisionAtTime: Decision | null;
  /** True when the PR head moved after this approval was recorded. */
  stale: boolean;
  createdAt: string;
}

export const createApprovalSchema = z
  .object({
    action: z.enum(APPROVAL_ACTIONS),
    comment: z.string().trim().max(2000).default(''),
    /** The head SHA the reviewer was looking at — rejected if the PR has moved on. */
    headSha: z.string().trim().min(7).max(64),
  })
  .refine((v) => v.action === 'approve' || v.comment.length >= 3, {
    message: 'a comment is required for this action',
    path: ['comment'],
  });
export type CreateApprovalInput = z.infer<typeof createApprovalSchema>;

export interface ApprovalStateDTO {
  required: number;
  validApprovals: number;
  blockedBy: ApprovalDTO | null;
  /** Whether the current user may record an approve action right now, and why not. */
  canApprove: boolean;
  reason: string | null;
  approvedForRelease: boolean;
}

export interface AiAnalysisResponseDTO {
  analysis: AiAnalysisDTO | null;
}

export interface TimelineEventDTO {
  at: string;
  type: string;
  title: string;
  detail?: string;
  actor?: string;
}

export interface PullRequestReportDTO {
  pullRequest: PullRequestSummaryDTO & { body: string };
  changes: ChangedFileDTO[];
  impact: ImpactAnalysis | null;
  /** Subgraph containing changed + impacted nodes and the edges between them. */
  impactGraph: DependencyGraph | null;
  plan: ValidationPlan | null;
  validationRuns: ValidationRunDTO[];
  evidence: EvidenceRecordDTO[];
  risk: RiskAssessmentDTO | null;
  ai: AiAnalysisDTO | null;
  approvals: ApprovalDTO[];
  approvalState: ApprovalStateDTO;
  timeline: TimelineEventDTO[];
  /** What the analysis could not see or had to leave out. */
  limitations?: string[];
  /** The commits of the other repositories this result was worked out against. */
  comparedWith?: ComparedRepositoryDTO[];
  /** The last decision that was made for another commit of this pull request. */
  earlierDecision?: EarlierDecisionDTO | null;
}

export interface EarlierDecisionDTO {
  decision: Decision;
  score: number;
  headSha: string;
  createdAt: string;
}

export interface ComparedRepositoryDTO {
  repositoryId: string;
  repoFullName: string;
  branch: string;
  /** Null when the repository could not be read; a limitation then says why. */
  sha: string | null;
  /** The branch has newer commits that this result does not know about. Run the analysis again. */
  movedOn: boolean;
}

export const listEvidenceQuerySchema = paginationQuerySchema.extend({
  projectId: objectId.optional(),
  pullRequestId: objectId.optional(),
  status: z.enum(EVIDENCE_STATUSES).optional(),
  category: z.enum(EVIDENCE_CATEGORIES).optional(),
});

export const startValidationRunSchema = z.object({
  pullRequestId: objectId,
});

// ───────────────────────────── releases ─────────────────────────────

export interface DeploymentDTO {
  id: string;
  provider: 'vercel' | 'github' | 'other';
  environment: string;
  url: string | null;
  state: 'pending' | 'success' | 'failure' | 'error' | 'inactive';
  sha: string;
  createdAt: string;
}

export interface ReleaseDTO {
  id: string;
  projectId: string;
  pullRequestId: string;
  prNumber: number;
  repoFullName: string;
  title: string;
  mergeSha: string;
  mergedAt: string;
  decisionAtMerge: Decision | null;
  riskScoreAtMerge: number | null;
  riskBandAtMerge: RiskBand | null;
  approvedForRelease: boolean;
  approvals: number;
  outcome: ReleaseOutcome;
  outcomeNote: string;
  incidentUrl: string | null;
  outcomeRecordedAt: string | null;
  deployments: DeploymentDTO[];
}

export const listReleasesQuerySchema = paginationQuerySchema.extend({
  projectId: objectId.optional(),
  outcome: z.enum(RELEASE_OUTCOMES).optional(),
  q: z.string().trim().max(100).optional(),
});

/** Only web addresses: the link is rendered for other people, so `javascript:` must not get in. */
const webUrl = z
  .string()
  .trim()
  .max(500)
  .refine((value) => {
    try {
      return ['http:', 'https:'].includes(new URL(value).protocol);
    } catch {
      return false;
    }
  }, 'must be an http or https address');

export const recordOutcomeSchema = z.object({
  outcome: z
    .enum(RELEASE_OUTCOMES)
    .refine((o) => o !== 'pending', 'pending is not a recordable outcome'),
  note: z.string().trim().max(2000).default(''),
  incidentUrl: webUrl.optional(),
});

// ───────────────────────────── analytics ─────────────────────────────

export const analyticsQuerySchema = z.object({
  projectId: objectId.optional(),
  days: z.coerce.number().int().min(1).max(365).default(30),
});

export interface AnalyticsOverviewDTO {
  range: { from: string; to: string; days: number };
  totals: {
    pullRequests: number;
    analysed: number;
    ready: number;
    readyWithWarnings: number;
    blocked: number;
    incomplete: number;
    approvals: number;
    releases: number;
    contractBreaksCaught: number;
    evidenceRecords: number;
  };
  decisionTrend: Array<{ date: string } & Record<Decision, number>>;
  validation: {
    successRate: number | null;
    byCategory: Array<{
      category: EvidenceCategory;
      passed: number;
      failed: number;
      warning: number;
      missing: number;
      rate: number | null;
    }>;
  };
  meanTimeToDecisionMinutes: number | null;
  /**
   * Minutes from opening to the first decision, one value per pull request (the newest 1,000).
   * The mean alone hides the slow cases, and those are the ones people wait for.
   */
  decisionMinutes?: number[];
  impactCoverage: { average: number | null; histogram: Array<{ bucket: string; count: number }> };
  riskDistribution: Array<{ band: RiskBand; count: number }>;
  /** Do high-risk releases actually fail more often? Release outcomes grouped by risk band at merge. */
  riskCalibration: Array<{
    band: RiskBand;
    releases: number;
    withOutcome: number;
    incidents: number;
    incidentRate: number | null;
  }>;
  topAffectedComponents: Array<{ nodeId: string; name: string; count: number }>;
  aiUsage: {
    analyses: number;
    grok: number;
    deterministic: number;
    inputTokens: number;
    outputTokens: number;
    estimatedCostUsd: number;
    avgLatencyMs: number | null;
  };
}

// ───────────────────────────── audit ─────────────────────────────

export const listAuditQuerySchema = paginationQuerySchema.extend({
  action: z.string().trim().max(80).optional(),
  targetType: z.string().trim().max(40).optional(),
  targetId: z.string().trim().max(64).optional(),
  /** Matches action, actor, target and metadata. */
  q: z.string().trim().max(100).optional(),
});

export interface AuditLogDTO {
  id: string;
  seq: number;
  action: string;
  actor: {
    type: 'user' | 'system' | 'api_key' | 'webhook';
    id: string | null;
    name: string | null;
  };
  target: { type: string; id: string | null };
  metadata: Record<string, unknown>;
  ip: string | null;
  prevHash: string;
  hash: string;
  createdAt: string;
}

export interface AuditVerifyDTO {
  valid: boolean;
  checked: number;
  firstBrokenSeq: number | null;
}

// ───────────────────────────── integrations ─────────────────────────────

export interface IntegrationDTO {
  provider: 'github' | 'vercel' | 'xai';
  status: 'connected' | 'not_connected' | 'error' | 'env';
  accountLabel: string | null;
  tokenLast4: string | null;
  connectedAt: string | null;
  details: Record<string, unknown>;
}

export const connectGithubSchema = z.object({ token: z.string().trim().min(20).max(400) });
export const connectVercelSchema = z.object({
  /** May be left out to change only the team and the projects of a connection that exists. */
  token: z.string().trim().min(10).max(400).optional(),
  teamId: z.string().trim().max(80).optional(),
  /** Optional mapping of repoKey → Vercel project id for env and preview checks. */
  projects: z.record(z.string(), z.string()).default({}),
});

// ───────────────────────────── automations (n8n) & API keys ─────────────────────────────

export interface OutboundWebhookDTO {
  id: string;
  name: string;
  url: string;
  events: OutboundEventType[];
  active: boolean;
  lastDeliveryStatus: number | null;
  lastDeliveryAt: string | null;
  failureCount: number;
  createdAt: string;
}

export const createOutboundWebhookSchema = z.object({
  name: z.string().trim().min(1).max(100),
  url: z.string().trim().url().max(500),
  events: z.array(z.enum(OUTBOUND_EVENT_TYPES)).min(1),
});
export const updateOutboundWebhookSchema = createOutboundWebhookSchema.partial().extend({
  active: z.boolean().optional(),
});

export interface OutboundEventEnvelope<T = Record<string, unknown>> {
  id: string;
  type: OutboundEventType;
  occurredAt: string;
  organizationId: string;
  projectId: string | null;
  data: T;
}

/** One attempt to deliver one event to one endpoint. */
export interface OutboundDeliveryDTO {
  id: string;
  webhookId: string;
  eventId: string;
  eventType: OutboundEventType;
  attempt: number;
  status: 'delivered' | 'failed';
  responseStatus: number | null;
  error: string | null;
  durationMs: number;
  createdAt: string;
}

export interface WebhookTestDTO {
  /** True in the sample workspace, which builds and signs the request but never sends it. */
  simulated: boolean;
  url: string;
  headers: Record<string, string>;
  envelope: OutboundEventEnvelope;
  testedAt: string;
  /** Null when no answer arrived; `error` then says why. */
  responseStatus: number | null;
  error: string | null;
  durationMs: number | null;
}

export interface ApiKeyDTO {
  id: string;
  name: string;
  prefix: string;
  scopes: ApiKeyScope[];
  lastUsedAt: string | null;
  expiresAt: string | null;
  createdAt: string;
}

export const createApiKeySchema = z.object({
  name: z.string().trim().min(1).max(100),
  scopes: z.array(z.enum(API_KEY_SCOPES)).min(1),
  expiresInDays: z.number().int().min(1).max(365).optional(),
});

// ───────────────────────────── jobs ─────────────────────────────

/** State of the background work of one organisation. */
export interface JobsHealthDTO {
  queued: number;
  running: number;
  /** Given up after the last retry, within the last 24 hours. */
  dead: number;
  oldestQueuedAt: string | null;
  recentFailures: Array<{
    id: string;
    type: string;
    attempts: number;
    error: string;
    finishedAt: string | null;
  }>;
}

/** Returned exactly once when a secret-bearing resource is created. */
export interface CreatedSecretDTO<T> {
  resource: T;
  secret: string;
}

export type { ReleaseOutcome, ApprovalAction };
