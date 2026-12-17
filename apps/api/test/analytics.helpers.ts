import { expect } from 'vitest';
import { Types } from 'mongoose';
import {
  DEFAULT_RISK_POLICY,
  formatEvidenceId,
  type AnalyticsOverviewDTO,
  type ApprovalAction,
  type Decision,
  type EvidenceCategory,
  type EvidenceStatus,
  type PrPipelineState,
  type ReleaseOutcome,
  type RiskBand,
} from '@bifrost/shared';
import {
  AiAnalysis,
  Approval,
  ChangeAnalysis,
  EvidenceRecord,
  PullRequest,
  Release,
  RiskAssessment,
} from '../src/db/models';
import { client, type TestSession } from './helpers';
import { createPull, sha, type Stage } from './pullRequests.fixtures';
import { resetFakes } from './setup';

/**
 * Writes a history whose numbers can be worked out on paper. It is stored without the engine, so
 * that every input of a number stands in the test that checks it.
 */

type Evidence = Array<[EvidenceCategory, EvidenceStatus]>;

export interface Entry {
  opened: string;
  decided: string;
  decision: Decision;
  band: RiskBand;
  coverage: number | null;
  evidence: Evidence;
  affected: string[];
  approvals?: ApprovalAction[];
  pipelineState?: PrPipelineState;
  /** A decision for an earlier commit. */
  earlier?: { decided: string; evidence: Evidence };
}

let number = 0;
export const nextNumber = (): number => ++number;

async function storeDecision(
  { repository }: Stage,
  pullRequestId: Types.ObjectId,
  { decided, evidence, decision, band }: Pick<Entry, 'decided' | 'evidence' | 'decision' | 'band'>,
) {
  const validationRunId = new Types.ObjectId();
  const { organizationId, projectId } = repository;
  const owned = {
    organizationId,
    projectId,
    pullRequestId,
    validationRunId,
    headSha: sha(String(validationRunId)),
  };
  await EvidenceRecord.insertMany(
    evidence.map(([category, status], i) => ({
      ...owned,
      evidenceId: formatEvidenceId(i + 1),
      sequence: i + 1,
      key: `${category}:${i}`,
      category,
      checkName: category,
      status,
      severity: 'info',
      required: true,
      title: category,
      executor: 'static',
    })),
  );
  const assessment = await RiskAssessment.create({
    ...owned,
    score: 50,
    band,
    decision,
    factors: [],
    gates: [],
    impactCoverage: {},
    policyVersion: 'policy@1',
    calculationVersion: 'test',
    inputHash: String(validationRunId),
    policy: DEFAULT_RISK_POLICY,
    createdAt: new Date(decided),
  });
  return { ...owned, assessmentId: assessment._id };
}

/** One pull request with its decision. */
export async function decide(stage: Stage, entry: Entry): Promise<Types.ObjectId> {
  const { opened, decided, decision, band, coverage, affected } = entry;
  const pull = await createPull(stage, {
    number: nextNumber(),
    openedAt: new Date(opened),
    pipelineState: entry.pipelineState ?? 'reported',
  });
  if (entry.earlier) await storeDecision(stage, pull._id, { ...entry, ...entry.earlier });
  const last = await storeDecision(stage, pull._id, entry);
  const { organizationId, projectId } = stage.repository;
  const owned = { organizationId, projectId, pullRequestId: pull._id, headSha: last.headSha };
  const analysis = await ChangeAnalysis.create({
    ...owned,
    baseSha: sha('base'),
    impact: { changed: [], impacted: [], affectedComponents: affected, limitations: [] },
    impactGraph: { nodes: [], edges: [] },
    plan: { checks: [], unvalidatedNodeIds: [], notes: [] },
  });
  await PullRequest.updateOne(
    { _id: pull._id },
    {
      $set: {
        headSha: last.headSha,
        latest: {
          headSha: last.headSha,
          analysisId: analysis._id,
          validationRunId: last.validationRunId,
          assessmentId: last.assessmentId,
          aiAnalysisId: null,
          decision,
          riskScore: 50,
          riskBand: band,
          impactCoveragePercent: coverage,
          affectedComponents: affected.length,
          decidedAt: new Date(decided),
        },
      },
    },
  );
  for (const action of entry.approvals ?? []) {
    await Approval.create({
      ...owned,
      action,
      userId: new Types.ObjectId(),
      userName: 'rea',
      role: 'reviewer',
    });
  }
  return pull._id;
}

export const release = (
  { repository }: Stage,
  mergedAt: string,
  riskBandAtMerge: RiskBand | null,
  outcome: ReleaseOutcome,
) =>
  Release.create({
    organizationId: repository.organizationId,
    projectId: repository.projectId,
    repositoryId: repository._id,
    pullRequestId: new Types.ObjectId(),
    prNumber: nextNumber(),
    repoFullName: repository.fullName,
    title: 'A change',
    mergeSha: sha('merge'),
    mergedAt: new Date(mergedAt),
    riskBandAtMerge,
    outcome,
  });

/** Without `usage` it was written by fixed rules. */
export const explanation = (
  { repository }: Stage,
  createdAt: string,
  usage: [inputTokens: number, outputTokens: number, usd: number, latencyMs: number] | null,
) =>
  AiAnalysis.create({
    organizationId: repository.organizationId,
    projectId: repository.projectId,
    pullRequestId: new Types.ObjectId(),
    validationRunId: new Types.ObjectId(),
    assessmentId: new Types.ObjectId(),
    headSha: sha('head'),
    inputHash: 'x',
    source: usage ? 'grok' : 'deterministic',
    promptVersion: 'test@1',
    decisionAtGeneration: 'READY',
    headline: 'x',
    summary: 'x',
    overallSeverity: 'info',
    validation: { schemaValid: true, demotedFindings: 0, rejectedEvidenceIds: [], notes: [] },
    usage: usage && {
      inputTokens: usage[0],
      outputTokens: usage[1],
      reasoningTokens: 0,
      cachedInputTokens: 0,
      estimatedCostUsd: usage[2],
      latencyMs: usage[3],
      attempts: 1,
    },
    createdAt: new Date(createdAt),
  });

export const NOW = '2026-03-05T12:00:00.000Z';

/** The history is looked at from this moment. */
export const lookFrom = (now: string) => {
  resetFakes().now = new Date(now);
};

export async function overview(
  session: TestSession,
  query: Record<string, string> = {},
): Promise<AnalyticsOverviewDTO> {
  const res = await client(session).get(
    `/api/v1/analytics/overview?${new URLSearchParams(query).toString()}`,
  );
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body as AnalyticsOverviewDTO;
}

// The parts of an answer that have one entry for everything, also where there is nothing.

export const day = (date: string, counts: Partial<Record<Decision, number>> = {}) => ({
  date,
  READY: 0,
  READY_WITH_WARNINGS: 0,
  BLOCKED: 0,
  INCOMPLETE: 0,
  ...counts,
});

export const histogram = (...counts: number[]) =>
  ['0-24%', '25-49%', '50-74%', '75-99%', '100%'].map((bucket, i) => ({
    bucket,
    count: counts[i] ?? 0,
  }));

export const distribution = (...counts: number[]) =>
  (['low', 'moderate', 'high', 'critical'] as const).map((band, i) => ({
    band,
    count: counts[i] ?? 0,
  }));
