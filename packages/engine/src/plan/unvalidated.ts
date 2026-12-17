import {
  EXECUTED_STATUSES,
  type EvidenceDraft,
  type NodeKind,
  type PlannedCheck,
  type RunnerCheckKind,
} from '@bifrost/shared';
import { sortedUnique } from '../checks/common';
import type { AffectedNode, AffectedScope } from './scope';

/**
 * Which affected nodes can no check say anything about? Better to list them than to let a green
 * plan suggest that everything was looked at.
 */

/**
 * What a runner check can prove about the repository it runs in, beyond the nodes it targets.
 * A migration run only speaks about the migrations and collections it names as targets.
 */
const VALIDATES: Record<RunnerCheckKind, readonly NodeKind[]> = {
  typecheck: ['component', 'module', 'testSuite'],
  unit_tests: ['component', 'module', 'endpoint', 'testSuite'],
  integration_tests: ['component', 'module', 'endpoint', 'testSuite', 'collection'],
  build: ['component', 'module'],
  migration_up_down: [],
};

export function unvalidatedNodes(input: {
  scope: AffectedScope;
  checks: readonly PlannedCheck[];
  staticEvidence: readonly EvidenceDraft[];
  /**
   * What the unit tests exercise: nodes they load or call, and components they reach affected code
   * in. Passing tests prove nothing about anything else.
   */
  tested: ReadonlySet<string>;
}): string[] {
  const { scope, checks, tested } = input;
  const targeted = new Set(checks.flatMap((c) => c.targetNodeIds));
  const proven = provenByStaticChecks(scope, input.staticEvidence);

  const isValidated = ({ id, kind, repoKey, componentId }: AffectedNode) => {
    if (proven.has(id) || targeted.has(id)) return true;
    return checks.some((check) => {
      if (!check.runnerKind || kind === null) return false;
      // Collections belong to no repository; the PR repository's checks are the ones that touch them.
      const sameRepo = repoKey === check.repoKey || (kind === 'collection' && !repoKey);
      if (!sameRepo || !VALIDATES[check.runnerKind].includes(kind)) return false;
      if (check.runnerKind !== 'unit_tests') return true;
      return tested.has(id) || (componentId !== undefined && tested.has(componentId));
    });
  };
  return sortedUnique(
    scope.nodes
      // A repository is only a container; its affected parts are listed themselves.
      .filter((n) => n.kind !== 'repository')
      // A test that merely exercises the changed code was selected, not affected.
      .filter((n) => n.kind !== 'testSuite' || scope.isChanged(n.id))
      .filter((n) => !isValidated(n))
      .map((n) => n.id),
  );
}

/**
 * Nodes that static evidence made a statement about. Components count when one of their modules
 * or endpoints was judged; a variable or migration that looks fine says nothing about its component.
 */
function provenByStaticChecks(
  scope: AffectedScope,
  staticEvidence: readonly EvidenceDraft[],
): Set<string> {
  const proven = new Set<string>();
  for (const evidence of staticEvidence) {
    if (evidence.category === 'impact' || !EXECUTED_STATUSES.has(evidence.status)) continue;
    for (const id of evidence.relatedNodeIds) {
      proven.add(id);
      const node = scope.resolve(id);
      const isCode = node.kind === 'module' || node.kind === 'endpoint';
      if (isCode && node.componentId) proven.add(node.componentId);
    }
  }
  return proven;
}
