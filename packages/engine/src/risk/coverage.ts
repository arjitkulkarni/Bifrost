/**
 * Impact coverage: for how many affected components a check actually ran and passed.
 *
 * The two outcomes need different proof. A pass counts only for a component that the evidence names
 * or whose ownership the impact paths establish. A failure also counts against the only component
 * that could own the code. So a component is never called covered on a guess, and the doubt is
 * listed as a limitation.
 */
import type { EvidenceForRisk, ImpactAnalysis, ImpactCoverage } from '@bifrost/shared';
import { isProof, listSome, uniqueIds, uniqueSorted } from './evidence';
import { roundTo } from './model';
import { speaksForComponent, type Reach } from './reach';

export function computeCoverage(
  items: readonly EvidenceForRisk[],
  impact: ImpactAnalysis,
  reach: Reach,
): ImpactCoverage {
  const passed = new Set<string>();
  const failed = new Set<string>();
  const possiblyFailed = new Set<string>();
  const unattributed: EvidenceForRisk[] = [];

  for (const item of items) {
    const isFailure = item.status === 'failed';
    if (!isFailure && !(item.status === 'passed' && isProof(item))) continue;

    const owners = item.relatedNodeIds
      .filter((id) => isFailure || speaksForComponent(id))
      .map((id) => reach.ownershipOf(id));
    const certain = new Set(
      owners
        .filter((o) => (isFailure ? o.candidates.length === 1 : o.isProven))
        .map((o) => o.candidates[0]!),
    );
    for (const id of certain) (isFailure ? failed : passed).add(id);

    // An open node is settled when the same evidence names one of the candidates outright.
    const open = owners.flatMap(({ candidates }) =>
      candidates.some((id) => certain.has(id)) ? [] : candidates,
    );
    if (open.length === 0) continue;
    unattributed.push(item);
    if (isFailure) open.forEach((id) => possiblyFailed.add(id));
  }

  const failedComponents = reach.components.filter((id) => failed.has(id));
  const coveredComponents = reach.components.filter(
    (id) => passed.has(id) && !failed.has(id) && !possiblyFailed.has(id),
  );
  const settled = new Set([...failedComponents, ...coveredComponents]);
  const total = reach.components.length;

  const limitations = uniqueSorted(impact.limitations);
  if (unattributed.length > 0) {
    limitations.push(
      `${listSome(uniqueIds(unattributed))}: affected code could not be tied to a single ` +
        'component, so this evidence was not counted as coverage for it.',
    );
  }
  return {
    covered: coveredComponents.length,
    total,
    percent: total === 0 ? null : roundTo((coveredComponents.length / total) * 100, 1),
    coveredComponents,
    uncoveredComponents: reach.components.filter((id) => !settled.has(id)),
    failedComponents,
    limitations,
  };
}
