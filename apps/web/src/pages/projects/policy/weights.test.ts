import { describe, expect, it } from 'vitest';
import type { RiskFactorKey } from '@bifrost/shared';
import { DEFAULT_POLICY, RISK_FACTOR_KEYS, validatePolicy } from '@/data/policy';
import { rebalance, toPercents, toWeights, total } from './weights';

const start = toPercents(DEFAULT_POLICY.weights);

describe('rebalance', () => {
  it('always adds up to 100 and always passes the policy check', () => {
    for (const key of RISK_FACTOR_KEYS) {
      let percents = start;
      for (const value of [0, 1, 33, 67, 100, 41, 0, 100, 13]) {
        percents = rebalance(percents, key, value);
        expect(percents[key]).toBe(value);
        expect(total(percents)).toBe(100);
        expect(Object.values(percents).every((p) => Number.isInteger(p) && p >= 0)).toBe(true);
        expect(validatePolicy({ ...DEFAULT_POLICY, weights: toWeights(percents) })).toEqual([]);
      }
    }
  });

  it('takes from the others in proportion to their size', () => {
    // 75 is left for 20 + 20 + 15 + 10 + 10; giving C ten more leaves 65.
    expect(rebalance(start, 'C', 35)).toEqual({ C: 35, D: 17, T: 17, M: 13, E: 9, P: 9 });
  });

  it('leaves locked weights alone and stops at what they leave over', () => {
    const locked = new Set<RiskFactorKey>(['D', 'T']);
    const next = rebalance(start, 'C', 100, locked);
    expect(next).toEqual({ C: 60, D: 20, T: 20, M: 0, E: 0, P: 0 });
    // Everything else at zero: the freed points are shared equally.
    expect(rebalance(next, 'C', 30, locked)).toEqual({ C: 30, D: 20, T: 20, M: 10, E: 10, P: 10 });
  });

  it('keeps the total when every other weight is locked', () => {
    const locked = new Set<RiskFactorKey>(['D', 'T', 'M', 'E', 'P']);
    expect(rebalance(start, 'C', 80, locked)).toEqual(start);
  });
});
