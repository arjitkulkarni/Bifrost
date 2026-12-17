/**
 * Canonical enumerations used across the engine, API and web app.
 * Arrays are exported `as const` so they can drive both TypeScript unions and Zod enums.
 */

export const ROLES = ['owner', 'admin', 'reviewer', 'developer', 'viewer'] as const;
export type Role = (typeof ROLES)[number];

/** Higher number = more privilege. Used by RBAC middleware (`requireRole('reviewer')`). */
export const ROLE_RANK: Record<Role, number> = {
  viewer: 10,
  developer: 20,
  reviewer: 30,
  admin: 40,
  owner: 50,
};

export const DECISIONS = ['READY', 'READY_WITH_WARNINGS', 'BLOCKED', 'INCOMPLETE'] as const;
export type Decision = (typeof DECISIONS)[number];

export const EVIDENCE_STATUSES = [
  'passed',
  'failed',
  'warning',
  'not_run',
  'unknown',
  'skipped',
] as const;
export type EvidenceStatus = (typeof EVIDENCE_STATUSES)[number];

export const SEVERITIES = ['info', 'low', 'medium', 'high', 'critical'] as const;
export type Severity = (typeof SEVERITIES)[number];

export const SEVERITY_RANK: Record<Severity, number> = {
  info: 0,
  low: 1,
  medium: 2,
  high: 3,
  critical: 4,
};

export const EVIDENCE_CATEGORIES = [
  'api_contract',
  'database_migration',
  'tests',
  'typecheck',
  'build',
  'environment',
  'preview',
  'integration',
  'security',
  'impact',
] as const;
export type EvidenceCategory = (typeof EVIDENCE_CATEGORIES)[number];

/** Where a piece of evidence came from. Static = computed by the engine without executing code. */
export const EXECUTORS = ['static', 'runner', 'preview', 'manual'] as const;
export type Executor = (typeof EXECUTORS)[number];

export const COMPONENT_KINDS = [
  'frontend',
  'backend',
  'database',
  'shared',
  'service',
  'infra',
] as const;
export type ComponentKind = (typeof COMPONENT_KINDS)[number];

export const CRITICALITIES = ['low', 'medium', 'high', 'critical'] as const;
export type Criticality = (typeof CRITICALITIES)[number];

export const HTTP_METHODS = [
  'GET',
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
  'HEAD',
  'OPTIONS',
  'ALL',
] as const;
export type HttpMethod = (typeof HTTP_METHODS)[number];

/** Lifecycle of a pull request inside Bifröst's pipeline. */
export const PR_PIPELINE_STATES = [
  'received',
  'analysing',
  'validating',
  'assessing',
  'reported',
  'failed',
] as const;
export type PrPipelineState = (typeof PR_PIPELINE_STATES)[number];

export const PR_GITHUB_STATES = ['open', 'closed', 'merged'] as const;
export type PrGithubState = (typeof PR_GITHUB_STATES)[number];

export const RUN_STATUSES = [
  'queued',
  'running',
  'completed',
  'failed',
  'timed_out',
  'cancelled',
] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];

export const APPROVAL_ACTIONS = [
  'approve',
  'request_changes',
  'block',
  'override_approve',
] as const;
export type ApprovalAction = (typeof APPROVAL_ACTIONS)[number];

export const RELEASE_OUTCOMES = [
  'pending',
  'healthy',
  'degraded',
  'incident',
  'rolled_back',
] as const;
export type ReleaseOutcome = (typeof RELEASE_OUTCOMES)[number];

export const RISK_BANDS = ['low', 'moderate', 'high', 'critical'] as const;
export type RiskBand = (typeof RISK_BANDS)[number];

/** Risk factor keys follow the model R = 0.25C + 0.20D + 0.20T + 0.15M + 0.10E + 0.10P. */
export const RISK_FACTOR_KEYS = ['C', 'D', 'T', 'M', 'E', 'P'] as const;
export type RiskFactorKey = (typeof RISK_FACTOR_KEYS)[number];

export const CONFIDENCES = ['declared', 'static', 'inferred'] as const;
/** declared = from config/manifest/OpenAPI; static = proven by AST/type analysis; inferred = heuristic match. */
export type Confidence = (typeof CONFIDENCES)[number];

export const INTEGRATION_PROVIDERS = ['github', 'vercel', 'xai'] as const;
export type IntegrationProvider = (typeof INTEGRATION_PROVIDERS)[number];

export const OUTBOUND_EVENT_TYPES = [
  'readiness.decided',
  'pull_request.blocked',
  'approval.recorded',
  'release.created',
  'release.outcome_recorded',
  'validation.failed',
] as const;
export type OutboundEventType = (typeof OUTBOUND_EVENT_TYPES)[number];

export const API_KEY_SCOPES = [
  'analytics:read',
  'pull_requests:read',
  'outcomes:write',
  'jobs:sweep',
] as const;
export type ApiKeyScope = (typeof API_KEY_SCOPES)[number];
