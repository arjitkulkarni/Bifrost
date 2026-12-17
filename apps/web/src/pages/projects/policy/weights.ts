import type { RiskFactorKey, RiskPolicy } from '@bifrost/shared';
import { RISK_FACTOR_KEYS } from '@/data/policy';

/**
 * Weights as whole percentages. Integers add up to exactly 100, while 0.25 + 0.2 + 0.2 + ...
 * only does so within rounding, and nobody sets a weight more finely than a percent.
 */
export type Percents = Record<RiskFactorKey, number>;

export const toPercents = (weights: RiskPolicy['weights']): Percents =>
  Object.fromEntries(
    RISK_FACTOR_KEYS.map((k) => [k, Math.round(weights[k] * 100)]),
  ) as unknown as Percents;

export const toWeights = (percents: Percents): RiskPolicy['weights'] =>
  Object.fromEntries(
    RISK_FACTOR_KEYS.map((k) => [k, percents[k] / 100]),
  ) as unknown as RiskPolicy['weights'];

export const total = (percents: Percents) =>
  RISK_FACTOR_KEYS.reduce((sum, k) => sum + percents[k], 0);

/**
 * Sets one weight and lets the unlocked others make room, each in proportion to its size, so that
 * the total stays 100. The new value is limited to what the locked weights leave over; with
 * nothing left to adjust, it takes exactly that remainder.
 */
export function rebalance(
  percents: Percents,
  key: RiskFactorKey,
  value: number,
  locked: ReadonlySet<RiskFactorKey> = new Set(),
): Percents {
  const fixed = RISK_FACTOR_KEYS.filter((k) => k !== key && locked.has(k));
  const free = RISK_FACTOR_KEYS.filter((k) => k !== key && !locked.has(k));
  const available = 100 - fixed.reduce((sum, k) => sum + percents[k], 0);
  const wanted = Math.max(0, Math.min(available, Math.round(value)));
  const next: Percents = { ...percents, [key]: free.length === 0 ? available : wanted };
  if (free.length === 0) return next;

  const rest = available - wanted;
  const current = free.reduce((sum, k) => sum + percents[k], 0);
  // Weights at zero have no proportion to keep, so when all of them are zero they share equally.
  const shares = free.map((k) => ({
    key: k,
    exact: current === 0 ? rest / free.length : (percents[k] / current) * rest,
  }));
  let left = rest;
  for (const s of shares) {
    next[s.key] = Math.floor(s.exact);
    left -= next[s.key];
  }
  // Largest remainder: the points lost to rounding down go to whoever lost the most.
  shares.sort((a, b) => (b.exact % 1) - (a.exact % 1));
  for (let i = 0; i < left; i++) next[shares[i % shares.length]!.key] += 1;
  return next;
}
