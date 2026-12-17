import type { IAuditLog } from '../../db/models';

/** What the rest of the API tells the pipeline. */

export interface RequestAnalysisInput {
  pullRequestId: string;
  headSha: string;
  trigger: 'webhook' | 'manual' | 'rerun';
}

export interface RunnerCompletedInput {
  /** Repository the signed webhook belongs to; a run of another repository is not touched. */
  repositoryId: string;
  /** Correlation id embedded in the workflow run's display title. */
  correlationId: string;
  externalRunId: number;
  conclusion: string | null;
  htmlUrl: string;
}

export interface PreviewDeploymentInput {
  repositoryId: string;
  sha: string;
  url: string | null;
  externalId: string;
  environment: string;
  state: 'pending' | 'success' | 'failure' | 'error' | 'inactive';
  provider: 'vercel' | 'github' | 'other';
}

export interface PullRequestClosedInput {
  pullRequestId: string;
  merged: boolean;
  mergeSha: string | null;
  closedAt: Date;
  /** Who closed it, for the audit log. */
  actor: IAuditLog['actor'];
}
