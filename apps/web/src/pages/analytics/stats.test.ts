import { describe, expect, it } from 'vitest';
import type { AnalyticsOverviewDTO, RiskBand } from '@bifrost/shared';
import { buildAnalytics } from '@/data/analytics';
import { listReleases } from '@/data/queries';
import { buildSeed } from '@/data/seed';
import {
  bucketMinutes,
  bucketTrend,
  judgeCalibration,
  median,
  stackReleases,
  wilson,
} from './stats';

const now = Date.UTC(2026, 11, 15, 12);
const { state } = buildSeed(now);

const calibration = (
  counts: Partial<Record<RiskBand, [incidents: number, withOutcome: number]>>,
): AnalyticsOverviewDTO['riskCalibration'] =>
  (['low', 'moderate', 'high', 'critical'] as const).map((band) => {
    const [incidents, withOutcome] = counts[band] ?? [0, 0];
    return { band, releases: withOutcome, withOutcome, incidents, incidentRate: null };
  });

describe('wilson', () => {
  it('is where the score test stops rejecting at 5%', () => {
    // The definition of the interval: at each end, the observed rate is 1.96 standard errors away.
    for (const [hits, total] of [
      [15, 148],
      [1, 29],
      [2, 3],
    ] as const) {
      const range = wilson(hits, total)!;
      for (const end of [range.low / 100, range.high / 100]) {
        const z = (hits / total - end) / Math.sqrt((end * (1 - end)) / total);
        expect(Math.abs(z)).toBeCloseTo(1.96, 6);
      }
    }
  });
  it('stays inside 0 to 100 and never claims certainty from a few releases', () => {
    expect(wilson(0, 0)).toBeNull();
    expect(wilson(0, 3)!.low).toBe(0);
    expect(wilson(0, 3)!.high).toBeGreaterThan(50);
    expect(wilson(3, 3)!.high).toBe(100);
    expect(wilson(3, 3)!.low).toBeLessThan(50);
  });
});

describe('judgeCalibration', () => {
  it('says yes only when the two ranges are apart', () => {
    expect(judgeCalibration(calibration({ low: [2, 200], high: [30, 60] })).answer).toBe('yes');
    expect(judgeCalibration(calibration({ low: [1, 10], high: [1, 2] })).answer).toBe('leaning');
    expect(judgeCalibration(calibration({ low: [5, 10], high: [1, 10] })).answer).toBe('no');
    expect(judgeCalibration(calibration({ low: [5, 10] })).answer).toBe('unknown');
    expect(judgeCalibration(calibration({})).answer).toBe('unknown');
  });

  it('reports a small sample and what one more release would do to it', () => {
    const verdict = judgeCalibration(calibration({ low: [2, 40], moderate: [1, 3], high: [2, 3] }));
    expect(verdict.upper).toMatchObject({ hits: 3, total: 6, rate: 50 });
    expect(verdict.smallSample).toBe(true);
    expect(verdict.sway!.up).toBeCloseTo(100 * (4 / 7) - 50);
    expect(verdict.sway!.down).toBeCloseTo(50 - 100 * (3 / 7));
    expect(judgeCalibration(calibration({ low: [2, 40], high: [10, 20] })).smallSample).toBe(false);
  });
});

describe('buckets', () => {
  it('keep every decision when days are grouped into weeks', () => {
    for (const days of [7, 30, 90]) {
      const data = buildAnalytics(state, { days }, now);
      const buckets = bucketTrend(data.decisionTrend);
      expect(buckets.length).toBe(days > 31 ? Math.ceil(days / 7) : days);
      const sum = buckets.reduce(
        (total, b) => total + Object.values(b.counts).reduce((a, n) => a + n, 0),
        0,
      );
      expect(sum).toBe(data.totals.pullRequests);
      expect(buckets.at(-1)!.to).toBe(data.decisionTrend.at(-1)!.date);
    }
  });

  it('keep every release, with failures next to the axis', () => {
    const releases = listReleases(state, { pageSize: 100 }).items;
    const placed = stackReleases(releases, 5);
    expect(placed).toHaveLength(releases.length);
    const spots = new Set(placed.map((p) => `${p.column}:${p.row}`));
    expect(spots.size).toBe(placed.length);
    expect(stackReleases([{ ...releases[0]!, riskScoreAtMerge: 100 }], 5)[0]!.column).toBe(19);
    for (const p of placed.filter((r) => r.release.outcome === 'incident'))
      expect(
        placed.filter((o) => o.column === p.column && o.row < p.row).map((o) => o.release.outcome),
      ).not.toContain('healthy');
  });

  it('count whole minutes and keep the gaps', () => {
    expect(bucketMinutes([1.2, 1.9, 3])).toEqual([
      { minute: 0, count: 0 },
      { minute: 1, count: 2 },
      { minute: 2, count: 0 },
      { minute: 3, count: 1 },
    ]);
    expect(bucketMinutes([])).toEqual([]);
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 2, 3])).toBe(2.5);
    expect(median([])).toBeNull();
  });
});

describe('decisionMinutes', () => {
  it('covers the same pull requests as the aggregate and has the same mean', () => {
    for (const projectId of [null, ...state.projects.map((p) => p.id)])
      for (const days of [7, 30, 90]) {
        const data = buildAnalytics(state, { projectId, days }, now);
        const minutes = data.decisionMinutes!;
        expect(minutes).toHaveLength(data.totals.pullRequests);
        const mean = minutes.reduce((a, b) => a + b, 0) / minutes.length;
        expect(Math.round(mean * 10) / 10).toBe(data.meanTimeToDecisionMinutes);
      }
  });
});
