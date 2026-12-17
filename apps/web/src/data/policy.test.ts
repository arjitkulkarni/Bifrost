import { describe, expect, it } from 'vitest';
import {
  DEFAULT_RISK_POLICY,
  FACTOR_NAMES as SHARED_FACTOR_NAMES,
  RISK_FACTOR_KEYS as SHARED_KEYS,
  riskPolicySchema,
  type RiskPolicy,
} from '@bifrost/shared';
import { DEFAULT_POLICY, FACTOR_NAMES, RISK_FACTOR_KEYS, validatePolicy } from './policy';

describe('copies of shared constants', () => {
  it('are equal to the originals', () => {
    expect(DEFAULT_POLICY).toEqual(DEFAULT_RISK_POLICY);
    expect(FACTOR_NAMES).toEqual(SHARED_FACTOR_NAMES);
    expect(RISK_FACTOR_KEYS).toEqual(SHARED_KEYS);
  });
});

describe('validatePolicy', () => {
  const policies: Record<string, RiskPolicy> = {
    default: DEFAULT_POLICY,
    'weights over 100%': { ...DEFAULT_POLICY, weights: { ...DEFAULT_POLICY.weights, C: 0.5 } },
    'bands out of order': {
      ...DEFAULT_POLICY,
      bands: { moderate: 60, high: 50, critical: 75 },
    },
    'blocking below warning': { ...DEFAULT_POLICY, warnAtScore: 80 },
    'blocking switched off': { ...DEFAULT_POLICY, blockAtScore: null },
    'too many approvals': {
      ...DEFAULT_POLICY,
      approvalsRequired: { READY: 6, READY_WITH_WARNINGS: 1 },
    },
  };

  it.each(Object.entries(policies))('agrees with the API about: %s', (_, policy) => {
    expect(validatePolicy(policy).length === 0).toBe(riskPolicySchema.safeParse(policy).success);
  });

  it('explains what cannot work', () => {
    const text = validatePolicy({
      ...DEFAULT_POLICY,
      weights: { ...DEFAULT_POLICY.weights, C: 0.5 },
      bands: { moderate: 60, high: 50, critical: 75 },
      warnAtScore: 80,
    }).join(' ');
    expect(text).toContain('125%');
    expect(text).toContain('Band limits');
    expect(text).toContain('cannot be lower than the warning score');
  });
});
