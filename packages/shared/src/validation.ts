import { z } from 'zod';
import {
  EVIDENCE_CATEGORIES,
  EVIDENCE_STATUSES,
  type EvidenceCategory,
  type Executor,
} from './enums';
import type { PreviewRoute } from './repoConfig';

/**
 * Validation planning and the runner protocol.
 *
 * The engine turns an impact analysis into a ValidationPlan. Static checks run inside the
 * engine; `runner` checks are executed in an isolated environment (GitHub Actions in
 * production, a sandboxed local runner in development); `preview` checks are HTTP smoke
 * tests against a preview deployment. Bifröst never executes pull-request code on its own server.
 */

export const RUNNER_CHECK_KINDS = [
  'typecheck',
  'unit_tests',
  'integration_tests',
  'build',
  'migration_up_down',
] as const;
export type RunnerCheckKind = (typeof RUNNER_CHECK_KINDS)[number];

export interface PlannedCheck {
  /** Unique within a plan, e.g. "runner:api:unit_tests". */
  checkId: string;
  category: EvidenceCategory;
  name: string;
  executor: Executor;
  repoKey: string;
  required: boolean;
  /** Why the planner selected this check, in plain language. */
  reason: string;
  targetNodeIds: string[];
  /** Runner checks only. */
  runnerKind?: RunnerCheckKind;
  /** Runner checks only: command from bifrost.config.json. */
  command?: string;
  /** `migration_up_down` only: the command that reverses the migration, when one is declared. */
  downCommand?: string;
  /** Impact-based test selection: test files to run first (repository-relative). */
  testFiles?: string[];
  timeoutSeconds?: number;
  /** Preview checks only: what to request from the deployment. */
  previewRoutes?: PreviewRoute[];
}

export interface ValidationPlan {
  checks: PlannedCheck[];
  /** Affected nodes that have no check able to validate them. */
  unvalidatedNodeIds: string[];
  notes: string[];
}

/** Input handed to a runner (dispatched to GitHub Actions as a workflow input). */
export const runnerRequestSchema = z.object({
  protocolVersion: z.literal(1),
  runId: z.string().min(1),
  repoKey: z.string().min(1),
  headSha: z.string().min(1),
  checks: z.array(
    z.object({
      checkId: z.string(),
      kind: z.enum(RUNNER_CHECK_KINDS),
      command: z.string().optional(),
      downCommand: z.string().optional(),
      testFiles: z.array(z.string()).optional(),
      required: z.boolean(),
      timeoutSeconds: z.number().int().positive().optional(),
    }),
  ),
});
export type RunnerRequest = z.infer<typeof runnerRequestSchema>;

/** Results file the runner writes (`bifrost-results.json`) and Bifröst ingests. */
export const runnerResultsSchema = z.object({
  protocolVersion: z.literal(1),
  runId: z.string().min(1),
  repoKey: z.string().min(1),
  headSha: z.string().min(1),
  startedAt: z.string(),
  finishedAt: z.string(),
  environment: z
    .object({
      runner: z.string(),
      nodeVersion: z.string().optional(),
      os: z.string().optional(),
      runUrl: z.string().optional(),
    })
    .default({ runner: 'unknown' }),
  checks: z.array(
    z.object({
      checkId: z.string(),
      kind: z.enum(RUNNER_CHECK_KINDS),
      category: z.enum(EVIDENCE_CATEGORIES),
      status: z.enum(EVIDENCE_STATUSES),
      command: z.string().optional(),
      exitCode: z.number().int().nullable().optional(),
      startedAt: z.string().optional(),
      finishedAt: z.string().optional(),
      durationMs: z.number().nonnegative().optional(),
      summary: z.string(),
      tests: z
        .object({
          total: z.number().int().nonnegative(),
          passed: z.number().int().nonnegative(),
          failed: z.number().int().nonnegative(),
          skipped: z.number().int().nonnegative(),
          failures: z
            .array(z.object({ file: z.string().optional(), name: z.string(), message: z.string() }))
            .default([]),
        })
        .optional(),
      /** Last lines of output, already truncated and scrubbed of secrets by the runner. */
      logExcerpt: z.string().max(20000).optional(),
    }),
  ),
});
export type RunnerResults = z.infer<typeof runnerResultsSchema>;
