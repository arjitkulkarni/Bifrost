import type { AnalyticsOverviewDTO, Decision, ReleaseDTO, RiskBand } from '@bifrost/shared';

/** The statistics behind the analytics page. Pure functions, so every claim on it can be tested. */

export interface Interval {
  low: number;
  high: number;
}

/**
 * 95% Wilson interval for `hits` out of `total`, in percent. Unlike the textbook formula it stays
 * honest for small samples: 0 failures in 3 releases gives 0 to 56%, not "0%".
 */
export function wilson(hits: number, total: number): Interval | null {
  if (total <= 0) return null;
  const z = 1.96;
  const p = hits / total;
  const z2 = z * z;
  const centre = p + z2 / (2 * total);
  const spread = z * Math.sqrt((p * (1 - p)) / total + z2 / (4 * total * total));
  const scale = 1 + z2 / total;
  return {
    low: Math.max(0, (100 * (centre - spread)) / scale),
    high: Math.min(100, (100 * (centre + spread)) / scale),
  };
}

type Calibration = AnalyticsOverviewDTO['riskCalibration'];

export interface Group {
  hits: number;
  total: number;
  rate: number | null;
  range: Interval | null;
}

const groupOf = (rows: Calibration): Group => {
  const hits = rows.reduce((sum, r) => sum + r.incidents, 0);
  const total = rows.reduce((sum, r) => sum + r.withOutcome, 0);
  return {
    hits,
    total,
    rate: total === 0 ? null : (100 * hits) / total,
    range: wilson(hits, total),
  };
};

/** Below this many recorded outcomes a group says little, whatever its rate is. */
export const SMALL_SAMPLE = 20;

export interface Verdict {
  answer: 'yes' | 'leaning' | 'no' | 'unknown';
  lower: Group;
  upper: Group;
  /** Fewer than SMALL_SAMPLE outcomes in at least one of the two groups. */
  smallSample: boolean;
  /** How far one more release would move the rate of the smaller group, in points. */
  sway: { up: number; down: number } | null;
}

/**
 * Do riskier releases fail more often? Low-band releases against all the others.
 *   yes      the rate is higher and the two 95% ranges do not overlap
 *   leaning  the rate is higher, but the ranges overlap
 *   no       the rate is equal or lower
 *   unknown  one of the groups has no recorded outcome
 */
export function judgeCalibration(calibration: Calibration): Verdict {
  const lower = groupOf(calibration.filter((r) => r.band === 'low'));
  const upper = groupOf(calibration.filter((r) => r.band !== 'low'));
  const smallest = upper.total <= lower.total ? upper : lower;
  const sway =
    smallest.rate === null
      ? null
      : {
          up: (100 * (smallest.hits + 1)) / (smallest.total + 1) - smallest.rate,
          down: smallest.rate - (100 * smallest.hits) / (smallest.total + 1),
        };
  let answer: Verdict['answer'] = 'unknown';
  if (lower.rate !== null && upper.rate !== null) {
    if (upper.rate <= lower.rate) answer = 'no';
    else answer = upper.range!.low > lower.range!.high ? 'yes' : 'leaning';
  }
  return {
    answer,
    lower,
    upper,
    smallSample: smallest.total < SMALL_SAMPLE,
    sway,
  };
}

type TrendDay = AnalyticsOverviewDTO['decisionTrend'][number];
export interface TrendBucket {
  from: string;
  to: string;
  counts: Record<Decision, number>;
}

/** Daily bars up to a month. Longer ranges are grouped by week, ending today. */
export function bucketTrend(days: readonly TrendDay[]): TrendBucket[] {
  const size = days.length > 31 ? 7 : 1;
  const buckets: TrendBucket[] = [];
  for (let end = days.length; end > 0; end -= size) {
    const slice = days.slice(Math.max(0, end - size), end);
    const sum = (d: Decision) => slice.reduce((total, day) => total + day[d], 0);
    buckets.unshift({
      from: slice[0]!.date,
      to: slice.at(-1)!.date,
      counts: {
        READY: sum('READY'),
        READY_WITH_WARNINGS: sum('READY_WITH_WARNINGS'),
        INCOMPLETE: sum('INCOMPLETE'),
        BLOCKED: sum('BLOCKED'),
      },
    });
  }
  return buckets;
}

export interface MinuteBucket {
  minute: number;
  count: number;
}

/** One bucket per whole minute from 0 to the slowest, so that gaps stay visible. */
export function bucketMinutes(minutes: readonly number[]): MinuteBucket[] {
  if (minutes.length === 0) return [];
  const whole = minutes.map((m) => Math.max(0, Math.floor(m)));
  return Array.from({ length: Math.max(...whole) + 1 }, (_, minute) => ({
    minute,
    count: whole.filter((m) => m === minute).length,
  }));
}

export function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

export interface PlacedRelease {
  release: ReleaseDTO;
  score: number;
  band: RiskBand;
  /** Column on the score axis, and position in that column counted from the axis. */
  column: number;
  row: number;
}

const SEVERITY: Record<ReleaseDTO['outcome'], number> = {
  rolled_back: 0,
  incident: 1,
  degraded: 2,
  healthy: 3,
  pending: 4,
};

/** Stacks releases into columns `step` points wide. Failures sit on the axis, where they line up. */
export function stackReleases(releases: readonly ReleaseDTO[], step: number): PlacedRelease[] {
  const heights = new Map<number, number>();
  return releases
    .filter((r) => r.riskScoreAtMerge !== null && r.riskBandAtMerge !== null)
    .map((release) => ({
      release,
      score: release.riskScoreAtMerge!,
      band: release.riskBandAtMerge!,
      column: Math.min(Math.floor(release.riskScoreAtMerge! / step), Math.ceil(100 / step) - 1),
    }))
    .sort(
      (a, b) =>
        a.column - b.column ||
        SEVERITY[a.release.outcome] - SEVERITY[b.release.outcome] ||
        b.release.mergedAt.localeCompare(a.release.mergedAt),
    )
    .map((r) => {
      const row = heights.get(r.column) ?? 0;
      heights.set(r.column, row + 1);
      return { ...r, row };
    });
}
