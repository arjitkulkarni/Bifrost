/**
 * Job types and their payloads. The pipeline is a chain of small, idempotent jobs so each step
 * fits comfortably inside a serverless invocation (Vercel Hobby: 300 s) and can be retried
 * independently. Payloads carry ids only — handlers always re-read current state from MongoDB.
 */
export const JOB_TYPES = [
  'pr.analyse',
  'validation.dispatch',
  'validation.poll',
  'validation.ingest',
  'preview.check',
  'risk.assess',
  'ai.explain',
  'github.publish',
  'outbound.deliver',
  'graph.sync',
] as const;
export type JobType = (typeof JOB_TYPES)[number];

export interface JobPayloads {
  /** Analyse the PR at `headSha`: snapshots → engine → ChangeAnalysis + static evidence + run. */
  'pr.analyse': { pullRequestId: string; headSha: string; trigger: 'webhook' | 'manual' | 'rerun' };
  /** Send runner checks to the isolated runner. */
  'validation.dispatch': { validationRunId: string };
  /** Check the runner for completion (re-enqueued with backoff until done or deadline). */
  'validation.poll': { validationRunId: string };
  /** Ingest runner results (from a workflow_run webhook or a completed poll). */
  'validation.ingest': { validationRunId: string; externalRunId?: string | null };
  /** HTTP smoke checks against a preview deployment URL. */
  'preview.check': {
    pullRequestId: string;
    headSha: string;
    deploymentUrl: string;
    deploymentId?: string | null;
  };
  /** Compute the deterministic risk assessment for the run's evidence. */
  'risk.assess': { validationRunId: string };
  /** Generate (or reuse) the AI explanation for an assessment. */
  'ai.explain': { assessmentId: string; force?: boolean };
  /** Publish commit status + PR comment for the latest decision. */
  'github.publish': { pullRequestId: string; headSha: string };
  /** Deliver one outbound event to one webhook endpoint. */
  'outbound.deliver': { webhookId: string; event: Record<string, unknown> };
  /** Rebuild the project dependency graph from default branches. */
  'graph.sync': { projectId: string };
}

export interface EnqueueOptions {
  runAt?: Date;
  delayMs?: number;
  dedupeKey?: string;
  maxAttempts?: number;
  priority?: number;
  organizationId?: string | null;
}

export interface JobContext {
  jobId: string;
  attempt: number;
  /** Deadline for this invocation; long handlers should checkpoint before it. */
  deadline: Date;
}

export type JobHandler<T extends JobType> = (
  payload: JobPayloads[T],
  ctx: JobContext,
) => Promise<unknown>;

/** Thrown by a handler to request a retry later without counting as an error (e.g. polling). */
export class RetryLater extends Error {
  constructor(
    public readonly delayMs: number,
    reason = 'retry later',
  ) {
    super(reason);
    this.name = 'RetryLater';
  }
}

/** Thrown by a handler for failures that must not be retried (bad input, missing resource). */
export class PermanentJobError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PermanentJobError';
  }
}
