/**
 * The scoring core repeats constants from @bifrost/shared so that it can run without zod. These
 * tests keep both copies equal and the core free of imports a browser could not load.
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  bandForScore,
  CATEGORY_TO_FACTOR,
  CRITICALITIES,
  DEFAULT_RISK_POLICY,
  EVIDENCE_CATEGORIES,
  EVIDENCE_STATUSES,
  EXECUTED_STATUSES,
  FACTOR_NAMES,
  MISSING_STATUSES,
  nodeId,
  RISK_CALCULATION_VERSION,
  RISK_FACTOR_KEYS,
  riskPolicySchema,
  SEVERITIES,
} from '@bifrost/shared';
import { describe, expect, it } from 'vitest';
import { isMissing, isProof } from '../../src/risk/evidence';
import * as model from '../../src/risk/model';
import { componentLabel, repositoryOf } from '../../src/risk/reach';
import { bandOf } from '../../src/risk/score';
import { evidence, policyWith } from './helpers';

describe('constants match @bifrost/shared', () => {
  it('has the same version, factor keys, names and category mapping', () => {
    expect(model.CALCULATION_VERSION).toBe(RISK_CALCULATION_VERSION);
    expect(model.FACTOR_KEYS).toEqual(RISK_FACTOR_KEYS);
    expect(model.FACTOR_NAMES).toEqual(FACTOR_NAMES);
    expect(model.CATEGORY_TO_FACTOR).toEqual(CATEGORY_TO_FACTOR);
  });

  it('covers every enum member', () => {
    expect(Object.keys(model.SEVERITY_POINTS)).toEqual([...SEVERITIES]);
    expect(Object.keys(model.CRITICALITY_POINTS)).toEqual([...CRITICALITIES]);
    expect(Object.keys(model.STATUS_MULTIPLIER).sort()).toEqual([...EVIDENCE_STATUSES].sort());
    expect(Object.keys(model.CATEGORY_LABELS).sort()).toEqual([...EVIDENCE_CATEGORIES].sort());
  });

  it('agrees on which statuses are proof and which are missing', () => {
    for (const status of EVIDENCE_STATUSES) {
      expect(isProof(evidence({ status }))).toBe(EXECUTED_STATUSES.has(status));
      expect(isMissing(evidence({ status }))).toBe(MISSING_STATUSES.has(status));
    }
  });

  it('puts scores in the same band', () => {
    const custom = policyWith({ bands: { moderate: 10, high: 20.5, critical: 99.9 } });
    for (const policy of [DEFAULT_RISK_POLICY, custom]) {
      for (let tenths = 0; tenths <= 1000; tenths += 1) {
        expect(bandOf(tenths / 10, policy)).toBe(bandForScore(tenths / 10, policy));
      }
    }
  });

  it('accepts exactly the default policy that the shared schema accepts', () => {
    expect(riskPolicySchema.parse(DEFAULT_RISK_POLICY)).toEqual(DEFAULT_RISK_POLICY);
  });

  it('reads repositories out of ids built by the shared nodeId helpers', () => {
    const repo = 'acme/api';
    const scoped = [
      nodeId.repository(repo),
      nodeId.component(repo, 'api'),
      nodeId.module(repo, 'src/a:b.ts'),
      nodeId.endpoint(repo, 'get', '/users/:param'),
      nodeId.migration(repo, 'migrations/1.ts'),
      nodeId.envVar(repo, 'KEY'),
      nodeId.testSuite(repo, 'a.test.ts'),
      nodeId.environment(repo, 'production'),
    ];
    for (const id of scoped) expect(repositoryOf(id), id).toBe(repo);
    for (const id of [
      nodeId.collection('users'),
      '',
      'x',
      'module:',
      'module:broken',
      '__proto__:a:b',
    ]) {
      expect(repositoryOf(id), id).toBeUndefined();
    }
    expect(componentLabel(nodeId.component(repo, 'api'))).toBe('api (acme/api)');
    expect(componentLabel('odd')).toBe('odd');
  });
});

describe('roundTo', () => {
  it.each([
    [6.505, 2, 6.51],
    [1.005, 2, 1.01],
    [0.1 + 0.2, 1, 0.3],
    [74.95, 1, 75],
    [74.949, 1, 74.9],
    [0, 1, 0],
    [100, 2, 100],
  ])('rounds %d to %d decimals as %d', (value, decimals, expected) => {
    expect(model.roundTo(value, decimals)).toBe(expected);
  });
});

describe('browser safety', () => {
  it('reaches only local files and type imports from score.ts', () => {
    const root = fileURLToPath(new URL('../../src/risk/score.ts', import.meta.url));
    const visited = new Set<string>();
    const queue = [root];
    while (queue.length > 0) {
      const file = queue.pop()!;
      if (visited.has(file)) continue;
      visited.add(file);
      const source = readFileSync(file, 'utf8');
      for (const match of source.matchAll(
        /^(import|export)\s+(type\s+)?[^;]*?from\s+'([^']+)';/gm,
      )) {
        const [, , typeOnly, specifier = ''] = match;
        if (typeOnly) continue;
        expect(specifier, `${file} imports ${specifier} at runtime`).toMatch(/^\.\/[a-z]+$/);
        queue.push(`${resolve(dirname(file), specifier)}.ts`);
      }
      expect(source).not.toMatch(
        /\brequire\(|\bimport\(|\bprocess\.|\bDate\.now|Math\.random|\bnew Date\b/,
      );
    }
    expect([...visited].map((f) => f.split(/[\\/]/).pop()).sort()).toEqual([
      'coverage.ts',
      'decision.ts',
      'evidence.ts',
      'factors.ts',
      'guards.ts',
      'model.ts',
      'reach.ts',
      'score.ts',
    ]);
  });
});
