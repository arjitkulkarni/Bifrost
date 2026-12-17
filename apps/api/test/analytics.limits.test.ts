import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Types } from 'mongoose';
import type { AnalyticsOverviewDTO } from '@bifrost/shared';
import { ChangeAnalysis, EvidenceRecord, PullRequest, RiskAssessment } from '../src/db/models';
import {
  NOW,
  day,
  decide,
  distribution,
  histogram,
  lookFrom,
  overview,
  type Entry,
} from './analytics.helpers';
import { resetDatabase } from './helpers';
import { createStage, type Stage } from './pullRequests.fixtures';

/** Where the numbers of the analytics page could go wrong: no data, gaps, long lists, calendars. */

let quiet: Stage;

beforeAll(async () => {
  await resetDatabase();
  quiet = await createStage();
});
beforeEach(() => lookFrom(NOW));

describe('an organisation without data', () => {
  it('gets null where there is nothing to calculate from, and zero where zero is true', async () => {
    const result = await overview(quiet.owner, { days: '2', projectId: String(quiet.projectId) });
    expect(result).toEqual({
      range: { from: '2026-03-03T12:00:00.000Z', to: NOW, days: 2 },
      totals: {
        pullRequests: 0,
        analysed: 0,
        ready: 0,
        readyWithWarnings: 0,
        blocked: 0,
        incomplete: 0,
        approvals: 0,
        releases: 0,
        contractBreaksCaught: 0,
        evidenceRecords: 0,
      },
      decisionTrend: [day('2026-03-04'), day('2026-03-05')],
      validation: { successRate: null, byCategory: [] },
      meanTimeToDecisionMinutes: null,
      decisionMinutes: [],
      impactCoverage: { average: null, histogram: histogram() },
      riskDistribution: distribution(),
      riskCalibration: (['low', 'moderate', 'high', 'critical'] as const).map((band) => ({
        band,
        releases: 0,
        withOutcome: 0,
        incidents: 0,
        incidentRate: null,
      })),
      topAffectedComponents: [],
      aiUsage: {
        analyses: 0,
        grok: 0,
        deterministic: 0,
        inputTokens: 0,
        outputTokens: 0,
        estimatedCostUsd: 0,
        avgLatencyMs: null,
      },
    } satisfies AnalyticsOverviewDTO);
  });
});

describe('gaps and limits', () => {
  it.each([
    ['2026-03-01T00:00:00Z', ['2026-02-27', '2026-02-28', '2026-03-01']],
    ['2028-03-01T23:59:59Z', ['2028-02-28', '2028-02-29', '2028-03-01']],
    ['2027-01-01T12:00:00Z', ['2026-12-30', '2026-12-31', '2027-01-01']],
    // The clocks change in Europe and in America. UTC days do not care.
    ['2026-03-30T00:30:00Z', ['2026-03-28', '2026-03-29', '2026-03-30']],
    ['2026-11-02T00:30:00Z', ['2026-10-31', '2026-11-01', '2026-11-02']],
  ])('counts calendar days in UTC up to %s', async (now, dates) => {
    lookFrom(now);
    const { decisionTrend } = await overview(quiet.owner, { days: '3' });
    expect(decisionTrend.map((entry) => entry.date)).toEqual(dates);
  });

  it('says nothing about time for a pull request whose assessments were deleted', async () => {
    const stage = await createStage();
    const common = {
      decision: 'READY',
      band: 'low',
      coverage: 100,
      evidence: [['tests', 'passed']],
      affected: [],
    } satisfies Partial<Entry>;
    await decide(stage, {
      ...common,
      opened: '2026-03-01T00:00:00Z',
      decided: '2026-03-01T00:10:00Z',
    });
    const old = await decide(stage, {
      ...common,
      opened: '2026-03-01T00:00:00Z',
      decided: '2026-03-01T05:00:00Z',
    });
    await Promise.all([
      RiskAssessment.deleteMany({ pullRequestId: old }),
      EvidenceRecord.deleteMany({ pullRequestId: old }),
      ChangeAnalysis.deleteMany({ pullRequestId: old }),
    ]);
    const result = await overview(stage.owner);
    expect(result.totals).toMatchObject({ pullRequests: 2, ready: 2, evidenceRecords: 1 });
    expect(result).toMatchObject({ meanTimeToDecisionMinutes: 10, decisionMinutes: [10] });
  });

  it('names the eight components that are affected most often', async () => {
    const stage = await createStage();
    const names = Array.from({ length: 11 }, (_, i) => `component:acme/app:part-${10 + i}`);
    // The first one is affected by every pull request, the last one by a single one.
    for (let i = 1; i <= names.length; i++) {
      await decide(stage, {
        opened: '2026-03-01T00:00:00Z',
        decided: '2026-03-01T00:10:00Z',
        decision: 'READY',
        band: 'low',
        coverage: 100,
        evidence: [],
        affected: names.slice(0, i),
      });
    }
    const { topAffectedComponents } = await overview(stage.owner);
    expect(topAffectedComponents.map(({ name, count }) => [name, count])).toEqual([
      ['app/part-10', 11],
      ['app/part-11', 10],
      ['app/part-12', 9],
      ['app/part-13', 8],
      ['app/part-14', 7],
      ['app/part-15', 6],
      ['app/part-16', 5],
      ['app/part-17', 4],
    ]);
  });

  it('lists the decision times of the newest 1,000 and averages all of them', async () => {
    const stage = await createStage();
    const { organizationId, projectId, _id: repositoryId } = stage.repository;
    const opened = Date.parse('2026-03-01T00:00:00Z');
    // The n-th was decided after n minutes, so the newest is the slowest.
    const rows = Array.from({ length: 1_003 }, (_, i) => ({
      _id: new Types.ObjectId(),
      at: new Date(opened + (i + 1) * 60_000),
    }));
    await PullRequest.insertMany(
      rows.map(({ _id, at }, i) => ({
        _id,
        organizationId,
        projectId,
        repositoryId,
        repoKey: 'x',
        repoFullName: 'x',
        number: 10_000 + i,
        title: 'x',
        baseBranch: 'main',
        baseSha: 'x',
        headBranch: 'x',
        headSha: 'x',
        pipelineState: 'reported',
        openedAt: new Date(opened),
        lastEventAt: at,
        latest: { headSha: 'x', decision: 'READY', riskBand: 'low', decidedAt: at },
      })),
    );
    await RiskAssessment.insertMany(
      rows.map(({ _id, at }) => ({
        organizationId,
        projectId,
        pullRequestId: _id,
        validationRunId: new Types.ObjectId(),
        headSha: 'x',
        score: 0,
        band: 'low',
        decision: 'READY',
        factors: [],
        gates: [],
        impactCoverage: {},
        policyVersion: 'x',
        calculationVersion: 'x',
        inputHash: 'x',
        policy: {},
        createdAt: at,
      })),
    );
    const { decisionMinutes, meanTimeToDecisionMinutes, totals } = await overview(stage.owner);
    expect(totals.pullRequests).toBe(1_003);
    expect(decisionMinutes).toHaveLength(1_000);
    expect([decisionMinutes![0], decisionMinutes!.at(-1)]).toEqual([1_003, 4]);
    expect(meanTimeToDecisionMinutes).toBe(502); // (1 + 1,003) / 2
  });
});
