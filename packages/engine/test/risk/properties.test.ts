/**
 * Properties that must hold for every input, checked on a few thousand seeded pseudo-random ones.
 * The seed is part of the failure message, so a counterexample can be replayed.
 */
import {
  CATEGORY_TO_FACTOR,
  EVIDENCE_CATEGORIES,
  formatEvidenceId,
  SEVERITIES,
  type Decision,
  type EvidenceForRisk,
  type RiskAssessmentResult,
} from '@bifrost/shared';
import { describe, expect, it } from 'vitest';
import { assessRisk } from '../../src/risk/assess';
import { scoreRisk, type AssessRiskInput } from '../../src/risk/score';
import {
  DECISION_ORDER,
  evidence,
  randomEvidence,
  randomInput,
  seeded,
  shuffled,
  type Random,
} from './helpers';

const CASES = 3000;

function forEachCase(check: (value: AssessRiskInput, random: Random) => void, cases = CASES) {
  for (let seed = 1; seed <= cases; seed += 1) {
    const random = seeded(seed);
    const value = randomInput(random);
    try {
      check(value, random);
    } catch (error) {
      throw new Error(`Seed ${seed}: ${String(error)}\n${JSON.stringify(value)}`);
    }
  }
}

const withEvidence = (value: AssessRiskInput, items: EvidenceForRisk[]): AssessRiskInput => ({
  ...value,
  evidence: items,
});

const isMissing = (e: EvidenceForRisk) => e.status === 'not_run' || e.status === 'unknown';

const isBetter = (a: Decision, b: Decision) => DECISION_ORDER[a] > DECISION_ORDER[b];

/** Plain assertion for hot loops, where building an expect() per comparison would dominate. */
function must(condition: boolean, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

describe('generated inputs', () => {
  it('reach every decision and band, so the properties below are not vacuous', () => {
    const decisions = new Map<string, number>();
    const bands = new Set<string>();
    forEachCase((value) => {
      const result = scoreRisk(value);
      decisions.set(result.decision, (decisions.get(result.decision) ?? 0) + 1);
      bands.add(result.band);
    });
    for (const decision of Object.keys(DECISION_ORDER)) {
      expect(decisions.get(decision) ?? 0, decision).toBeGreaterThan(50);
    }
    expect([...bands].sort()).toEqual(['critical', 'high', 'low', 'moderate']);
  });
});

describe('score', () => {
  it('is finite, between 0 and 100, and equals the sum of contributions within rounding', () => {
    // Six contributions are off by at most 0.005 each and the score by at most 0.05.
    const tolerance = 6 * 0.005 + 0.05 + 1e-9;
    forEachCase((value) => {
      const { score, factors } = scoreRisk(value);
      must(Number.isFinite(score) && score >= 0 && score <= 100, `score is ${score}`);
      const sum = factors.reduce((total, f) => total + f.contribution, 0);
      must(Math.abs(sum - score) <= tolerance, `contributions ${sum}, score ${score}`);
      for (const f of factors) {
        must(f.score >= 0 && f.score <= 100, `${f.key} is ${f.score}`);
        must(f.applicable || (f.score === 0 && f.contribution === 0), `${f.key} not applicable`);
        must(f.rationale.length > 0, `${f.key} has no rationale`);
      }
    });
  });

  it('never drops when a failure is added', () => {
    forEachCase((value, random) => {
      const before = scoreRisk(value);
      const failure = { ...randomEvidence(random, 'E-900'), status: 'failed' as const };
      const after = scoreRisk(withEvidence(value, [...value.evidence, failure]));
      must(after.score >= before.score, `score ${before.score} → ${after.score}`);
      after.factors.forEach((f, i) =>
        must(f.score >= before.factors[i]!.score, `${f.key} dropped to ${f.score}`),
      );
      must(after.impactCoverage.covered <= before.impactCoverage.covered, 'coverage rose');
    });
  });

  it('never drops for a first failure of any category and severity', () => {
    forEachCase((value) => {
      const before = scoreRisk(withEvidence(value, [])).score;
      for (const category of EVIDENCE_CATEGORIES) {
        for (const severity of SEVERITIES) {
          const failure = evidence({ category, severity, status: 'failed', required: false });
          const after = scoreRisk(withEvidence(value, [failure])).score;
          must(after >= before, `${category}/${severity}: ${before} → ${after}`);
        }
      }
    }, 500);
  });

  it('never drops when a result gets worse', () => {
    forEachCase((value) => {
      value.evidence.forEach((item, i) => {
        const [passed, warning, failed] = (['passed', 'warning', 'failed'] as const).map(
          (status) =>
            scoreRisk(withEvidence(value, value.evidence.with(i, { ...item, status }))).score,
        );
        must(passed! <= warning! && warning! <= failed!, `${passed}, ${warning}, ${failed}`);
      });
    });
  });
});

describe('decision', () => {
  it('is BLOCKED whenever an enabled gate sees a failure', () => {
    let seen = 0;
    forEachCase((value) => {
      const result = scoreRisk(value);
      const violated = value.policy.gates.filter(
        (g) =>
          g.enabled &&
          value.evidence.some(
            (e) =>
              e.category === g.category &&
              (e.required || !g.requiredOnly) &&
              (e.status === 'failed' || (g.when === 'failed_or_missing' && isMissing(e))),
          ),
      );
      const reported = result.gates.filter((g) => !g.passed).map((g) => g.gateId);
      expect(reported).toEqual(violated.map((g) => g.id));
      if (violated.length === 0) return;
      seen += 1;
      must(result.decision === 'BLOCKED', `gate failed but the decision is ${result.decision}`);
    });
    expect(seen).toBeGreaterThan(200);
  });

  it('follows the documented precedence', () => {
    forEachCase((value) => {
      const result = scoreRisk(value);
      const { blockAtScore, warnAtScore } = value.policy;
      const items = value.evidence;
      const somethingRan = items.some(
        (e) =>
          e.category !== 'impact' &&
          e.executor !== 'manual' &&
          ['passed', 'failed', 'warning'].includes(e.status),
      );
      const blocked =
        result.gates.some((g) => !g.passed) ||
        (blockAtScore !== null && result.score >= blockAtScore);
      const incomplete = !somethingRan || items.some((e) => e.required && isMissing(e));
      const warned =
        items.some((e) => e.status === 'failed' || e.status === 'warning') ||
        result.score >= warnAtScore;
      const expected: Decision = blocked
        ? 'BLOCKED'
        : incomplete
          ? 'INCOMPLETE'
          : warned
            ? 'READY_WITH_WARNINGS'
            : 'READY';
      must(result.decision === expected, `${result.decision} instead of ${expected}`);
    });
  });

  it('never improves, nor does the score drop, when a pass turns into not_run or unknown', () => {
    let seen = 0;
    forEachCase((value) => {
      const before = scoreRisk(value);
      value.evidence.forEach((item, i) => {
        if (item.status !== 'passed') return;
        for (const status of ['not_run', 'unknown'] as const) {
          seen += 1;
          const items = value.evidence.with(i, { ...item, status });
          const after = scoreRisk(withEvidence(value, items));
          must(
            !isBetter(after.decision, before.decision),
            `${item.evidenceId}: ${before.decision} → ${after.decision}`,
          );
          must(after.score >= before.score, `score ${before.score} → ${after.score}`);
          must(after.impactCoverage.covered <= before.impactCoverage.covered, 'coverage rose');
        }
      });
    });
    expect(seen).toBeGreaterThan(5000);
  });

  it('never improves when a pass turns into a failure', () => {
    forEachCase((value) => {
      const before = scoreRisk(value).decision;
      value.evidence.forEach((item, i) => {
        if (item.status !== 'passed') return;
        const items = value.evidence.with(i, { ...item, status: 'failed' });
        const after = scoreRisk(withEvidence(value, items)).decision;
        must(!isBetter(after, before), `${item.evidenceId}: ${before} → ${after}`);
      });
    });
  });

  it('is INCOMPLETE without evidence, and never READY without a check that ran', () => {
    forEachCase((value) => {
      const unproven = value.evidence.filter((e) => isMissing(e) || e.status === 'skipped');
      for (const items of [[], unproven]) {
        const { decision } = scoreRisk(withEvidence(value, items));
        must(decision === 'INCOMPLETE' || decision === 'BLOCKED', `decision is ${decision}`);
      }
      // Without evidence only a score threshold can block, and the default one is out of reach.
      const byScoreOnly = { ...value.policy, blockAtScore: null };
      const { decision } = scoreRisk({ ...withEvidence(value, []), policy: byScoreOnly });
      must(decision === 'INCOMPLETE', `decision without evidence is ${decision}`);
    });
  });
});

describe('determinism', () => {
  it('gives the same result and hash for any order of evidence and set-like arrays', () => {
    forEachCase((value, random) => {
      const reordered: AssessRiskInput = {
        ...value,
        evidence: shuffled(random, value.evidence).map((e) => ({
          ...e,
          relatedNodeIds: shuffled(random, e.relatedNodeIds),
        })),
        impact: {
          changed: shuffled(random, value.impact.changed),
          impacted: shuffled(random, value.impact.impacted),
          affectedComponents: shuffled(random, value.impact.affectedComponents),
          limitations: shuffled(random, value.impact.limitations),
        },
      };
      expect(assessRisk(reordered)).toEqual(assessRisk(value));
    });
  });

  it('gives the same result for any order even if evidence ids are duplicated', () => {
    forEachCase((value, random) => {
      const items = value.evidence.map((e) => ({ ...e, evidenceId: 'E-001' }));
      const expected = assessRisk(withEvidence(value, items));
      expect(assessRisk(withEvidence(value, shuffled(random, items)))).toEqual(expected);
    }, 1000);
  });

  it('gives different hashes to different inputs', () => {
    const hashes = new Map<string, string>();
    forEachCase((value, random) => {
      const extended = [...value.evidence, randomEvidence(random, 'E-900')];
      for (const candidate of [value, withEvidence(value, extended)]) {
        const { inputHash } = assessRisk(candidate);
        const serialised = JSON.stringify(candidate);
        const known = hashes.get(inputHash);
        must(known === undefined || known === serialised, `two inputs share ${inputHash}`);
        hashes.set(inputHash, serialised);
      }
    });
    expect(hashes.size).toBeGreaterThan(CASES);
  });
});

describe('citations', () => {
  const citedIds = (r: RiskAssessmentResult) => {
    const text = [
      ...r.decisionReasons,
      ...r.unknowns,
      ...r.gates.map((g) => g.message),
      ...r.factors.flatMap((f) => f.rationale),
      ...r.impactCoverage.limitations,
    ].join(' ');
    return [
      ...(text.match(/E-\d+/g) ?? []),
      ...r.missingRequired,
      ...r.gates.flatMap((g) => g.evidenceIds),
      ...r.factors.flatMap((f) => f.evidenceIds),
    ];
  };

  it('only name evidence that exists and belongs to the factor that cites it', () => {
    let seen = 0;
    forEachCase((value) => {
      const byId = new Map(value.evidence.map((e) => [e.evidenceId, e]));
      const result = assessRisk(value);
      for (const id of citedIds(result)) {
        seen += 1;
        must(byId.has(id), `${id} does not exist`);
      }
      for (const f of result.factors) {
        for (const id of f.evidenceIds) {
          must((CATEGORY_TO_FACTOR[byId.get(id)!.category] ?? 'D') === f.key, `${id} in ${f.key}`);
        }
      }
      must(result.decisionReasons.length > 0, 'the decision has no reason');
    });
    expect(seen).toBeGreaterThan(CASES);
  });
});

describe('coverage', () => {
  it('accounts for every affected component exactly once', () => {
    forEachCase((value) => {
      const c = scoreRisk(value).impactCoverage;
      const all = [...c.coveredComponents, ...c.uncoveredComponents, ...c.failedComponents];
      expect(all.sort()).toEqual([...new Set(value.impact.affectedComponents)].sort());
      must(c.total === all.length && c.covered === c.coveredComponents.length, 'wrong totals');
      must((c.percent === null) === (c.total === 0), `percent is ${c.percent}`);
    });
  });
});

it('handles thousands of evidence items and graph nodes', () => {
  const random = seeded(7);
  const moduleId = (i: number) => `module:acme/r${i % 40}:src/f${i}.ts`;
  const started = performance.now();
  assessRisk({
    ...randomInput(random),
    evidence: Array.from({ length: 5000 }, (_, i) => ({
      ...randomEvidence(random, formatEvidenceId(i + 1)),
      relatedNodeIds: [moduleId(i), moduleId(i + 1)],
    })),
    impact: {
      changed: [{ nodeId: moduleId(0), reason: 'file_modified' }],
      impacted: Array.from({ length: 5000 }, (_, i) => ({
        nodeId: moduleId(i),
        distance: 1,
        path: [moduleId(0), moduleId(i)],
        via: ['imports'],
        confidence: 'static' as const,
      })),
      affectedComponents: Array.from({ length: 80 }, (_, i) => `component:acme/r${i % 40}:c${i}`),
      limitations: [],
    },
    componentCriticality: {},
  });
  // Generous: the point is to catch quadratic behaviour, not to measure the machine.
  expect(performance.now() - started).toBeLessThan(3000);
});
