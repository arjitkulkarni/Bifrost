/**
 * The six factors of R = Σ weight × factor. Each factor explains itself: the rationale lists the
 * numbers that were added, so a reader can redo the calculation by hand.
 */
import type {
  Criticality,
  EvidenceForRisk,
  FactorScore,
  RiskFactorKey,
  RiskPolicy,
} from '@bifrost/shared';
import {
  combinePoints,
  compareEvidenceIds,
  describeItem,
  itemPoints,
  listSome,
  plural,
  uniqueIds,
} from './evidence';
import {
  ASSUMED_CRITICALITY,
  CATEGORY_TO_FACTOR,
  CRITICALITY_POINTS,
  FACTOR_KEYS,
  FACTOR_NAMES,
  NO_TEST_EVIDENCE_FLOOR,
  REPOSITORY_CROSSING_POINTS,
  roundTo,
} from './model';
import { componentLabel, type Reach } from './reach';

type Assessed = Pick<FactorScore, 'score' | 'applicable' | 'evidenceIds' | 'rationale'>;

const MAX_EXPLAINED = 5;

const SUBJECT: Record<Exclude<RiskFactorKey, 'D'>, string> = {
  C: 'API contract',
  T: 'test, type check or build',
  M: 'database migration',
  E: 'environment or security',
  P: 'preview',
};

/** `items` must be ordered and free of skipped evidence. */
export function computeFactors(
  items: readonly EvidenceForRisk[],
  reach: Reach,
  componentCriticality: Record<string, Criticality>,
  policy: RiskPolicy,
): FactorScore[] {
  return FACTOR_KEYS.map((key) => {
    const assessed =
      key === 'D'
        ? dependencyImpact(items, reach, componentCriticality)
        : key === 'T'
          ? testEvidence(itemsFor('T', items), reach)
          : fromEvidence(key, itemsFor(key, items));
    const weight = policy.weights[key];
    return {
      key,
      name: FACTOR_NAMES[key],
      weight,
      score: assessed.score,
      contribution: roundTo(weight * assessed.score, 2),
      applicable: assessed.applicable,
      evidenceIds: assessed.evidenceIds,
      rationale: assessed.rationale,
    };
  });
}

/** Score of the whole assessment, from the exact products rather than the rounded contributions. */
export function totalScore(factors: readonly FactorScore[]): number {
  const total = factors.reduce((sum, f) => sum + f.weight * f.score, 0);
  return Math.min(100, Math.max(0, roundTo(total, 1)));
}

const itemsFor = (key: RiskFactorKey, items: readonly EvidenceForRisk[]) =>
  items.filter((e) => CATEGORY_TO_FACTOR[e.category] === key);

function fromEvidence(key: Exclude<RiskFactorKey, 'D'>, items: EvidenceForRisk[]): Assessed {
  if (items.length === 0) {
    return {
      score: 0,
      applicable: false,
      evidenceIds: [],
      rationale: [`No ${SUBJECT[key]} evidence was produced, so this factor was not assessed.`],
    };
  }
  return {
    score: combinePoints(items.map(itemPoints)),
    applicable: true,
    evidenceIds: uniqueIds(items),
    rationale: explainPoints(items),
  };
}

function explainPoints(items: readonly EvidenceForRisk[]): string[] {
  const open = items
    .map((item) => ({ item, points: itemPoints(item) }))
    .filter(({ points }) => points !== 0)
    .sort(
      (a, b) => b.points - a.points || compareEvidenceIds(a.item.evidenceId, b.item.evidenceId),
    );
  if (open.length === 0) {
    return [
      items.length === 1
        ? `The only check passed (${items[0]!.evidenceId}).`
        : `${items.length} checks ran and all passed (${listSome(uniqueIds(items))}).`,
    ];
  }

  const lines = open.slice(0, MAX_EXPLAINED).map(({ item, points }) => {
    const weightOfItem = `${item.severity} severity, ${item.required ? 'required' : 'optional'}`;
    return `${describeItem(item)}: ${points} points (${weightOfItem}).`;
  });
  if (open.length > MAX_EXPLAINED) {
    lines.push(`${plural(open.length - MAX_EXPLAINED, 'more item')} with fewer or equal points.`);
  }
  if (open.length > 1) {
    const others = open.slice(1).reduce((sum, { points }) => sum + points, 0);
    lines.push(
      open.length === 2
        ? `The higher item counts in full and the other one adds 10% of its ${roundTo(others, 2)} points, up to a maximum of 100.`
        : `The highest item counts in full and the other ${open.length - 1} add 10% of their combined ` +
            `${roundTo(others, 2)} points, up to a maximum of 100.`,
    );
  }
  return lines;
}

/**
 * T has a lower bound while affected code has no successful test behind it. The bound is lifted
 * only by a test that ran without failing. Lifting it for any test item, including a failed one,
 * would let a failing low severity test reduce the risk score.
 */
function testEvidence(items: EvidenceForRisk[], reach: Reach): Assessed {
  const base = fromEvidence('T', items);
  if (!reach.hasImpact) return base;

  const tests = items.filter((e) => e.category === 'tests' || e.category === 'integration');
  if (tests.some((e) => e.status === 'passed' || e.status === 'warning')) return base;

  const floor =
    tests.length === 0
      ? `There is no test evidence for the affected code, so this factor is at least ${NO_TEST_EVIDENCE_FLOOR}.`
      : `No test completed without failing (${listSome(uniqueIds(tests))}), so this factor is at least ${NO_TEST_EVIDENCE_FLOOR}.`;
  return {
    score: Math.max(NO_TEST_EVIDENCE_FLOOR, base.score),
    applicable: true,
    evidenceIds: base.evidenceIds,
    rationale: base.applicable ? [floor, ...base.rationale] : [floor],
  };
}

function dependencyImpact(
  items: readonly EvidenceForRisk[],
  reach: Reach,
  componentCriticality: Record<string, Criticality>,
): Assessed {
  // D is computed from the impact analysis itself; its evidence record is cited, not scored.
  const evidenceIds = uniqueIds(items.filter((e) => e.category === 'impact'));
  if (!reach.hasImpact) {
    return {
      score: 0,
      applicable: false,
      evidenceIds,
      rationale: ['The impact analysis found no affected code, so this factor was not assessed.'],
    };
  }

  let points = 0;
  const rationale: string[] = [];
  for (const { componentId, kind } of reach.byComponent) {
    if (kind === 'direct') continue;
    const declared = Object.hasOwn(componentCriticality, componentId)
      ? componentCriticality[componentId]
      : undefined;
    const criticality = declared ?? ASSUMED_CRITICALITY;
    const added = CRITICALITY_POINTS[criticality];
    points += added;
    rationale.push(
      `${componentLabel(componentId)} ` +
        (kind === 'dependency'
          ? 'contains code that depends on the change'
          : 'is counted because it could not be shown that only its edited code is affected') +
        `: ${added} points (${declared ?? `criticality not declared, ${criticality} assumed`}).`,
    );
  }
  const repositories = reach.crossedRepositories;
  if (repositories.length > 0) {
    const added = repositories.length * REPOSITORY_CROSSING_POINTS;
    points += added;
    const noun = repositories.length === 1 ? 'repository' : 'repositories';
    rationale.push(
      `The change reaches ${repositories.length} other ${noun} (${listSome(repositories)}): ${added} points.`,
    );
  }
  if (rationale.length === 0) {
    rationale.push(
      'Nothing outside the edited code depends on the change as far as the graph shows.',
    );
  }
  if (points > 100) rationale.push(`The total of ${points} points is capped at 100.`);
  return { score: Math.min(100, points), applicable: true, evidenceIds, rationale };
}
