import { z } from 'zod';
import {
  EVIDENCE_CATEGORIES,
  EVIDENCE_STATUSES,
  EXECUTORS,
  SEVERITIES,
  type EvidenceCategory,
  type EvidenceStatus,
  type Executor,
  type Severity,
} from './enums';

/**
 * Evidence is the unit of proof in Bifröst. Every check — static or executed — produces
 * evidence records with a stable shape. The risk engine reads only evidence; the AI layer
 * may only cite evidence ids that exist. A check that did not execute is `not_run`, never `passed`.
 */

export interface EvidenceSource {
  repoKey?: string;
  file?: string;
  line?: number;
  baseSha?: string;
  headSha?: string;
}

export interface EvidenceReproduce {
  /** A command a developer can run locally to reproduce the result, when one exists. */
  command?: string;
  description: string;
}

/** Evidence as produced by a check, before persistence assigns an `evidenceId`. */
export interface EvidenceDraft {
  /**
   * Stable key for the check + target, used to correlate evidence across re-runs of the same PR,
   * e.g. "contract:GET /api/users/:param:web/src/api/users.ts".
   */
  key: string;
  category: EvidenceCategory;
  checkName: string;
  status: EvidenceStatus;
  severity: Severity;
  /** Required evidence participates in gates; missing required evidence makes a decision INCOMPLETE. */
  required: boolean;
  title: string;
  summary: string;
  executor: Executor;
  source?: EvidenceSource;
  details: Record<string, unknown>;
  /** Graph node ids this evidence speaks about (modules, endpoints, components, …). */
  relatedNodeIds: string[];
  reproduce?: EvidenceReproduce;
  startedAt?: string;
  finishedAt?: string;
  durationMs?: number;
  runUrl?: string;
}

/** Evidence as stored and served by the API. */
export interface EvidenceRecordDTO extends EvidenceDraft {
  id: string;
  /** Human-friendly id unique within a pull request analysis, e.g. "E-014". */
  evidenceId: string;
  projectId: string;
  pullRequestId: string;
  validationRunId: string;
  headSha: string;
  createdAt: string;
}

/** The minimal evidence view the risk engine needs. */
export interface EvidenceForRisk {
  evidenceId: string;
  key: string;
  category: EvidenceCategory;
  status: EvidenceStatus;
  severity: Severity;
  required: boolean;
  executor: Executor;
  relatedNodeIds: string[];
  details?: Record<string, unknown>;
}

export const formatEvidenceId = (sequence: number) => `E-${String(sequence).padStart(3, '0')}`;

export const evidenceDraftSchema = z.object({
  key: z.string().min(1),
  category: z.enum(EVIDENCE_CATEGORIES),
  checkName: z.string().min(1),
  status: z.enum(EVIDENCE_STATUSES),
  severity: z.enum(SEVERITIES),
  required: z.boolean(),
  title: z.string().min(1),
  summary: z.string(),
  executor: z.enum(EXECUTORS),
  source: z
    .object({
      repoKey: z.string().optional(),
      file: z.string().optional(),
      line: z.number().int().optional(),
      baseSha: z.string().optional(),
      headSha: z.string().optional(),
    })
    .optional(),
  details: z.record(z.string(), z.unknown()),
  relatedNodeIds: z.array(z.string()),
  reproduce: z.object({ command: z.string().optional(), description: z.string() }).optional(),
  startedAt: z.string().optional(),
  finishedAt: z.string().optional(),
  durationMs: z.number().nonnegative().optional(),
  runUrl: z.string().optional(),
});

/** Statuses that count as "the check produced proof". */
export const EXECUTED_STATUSES: ReadonlySet<EvidenceStatus> = new Set([
  'passed',
  'failed',
  'warning',
]);
/** Statuses that mean "no proof either way". */
export const MISSING_STATUSES: ReadonlySet<EvidenceStatus> = new Set(['not_run', 'unknown']);
