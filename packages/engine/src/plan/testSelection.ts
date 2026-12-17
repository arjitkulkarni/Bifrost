import { nodeId, type DependencyGraph, type ImpactAnalysis } from '@bifrost/shared';
import type { RepoModel } from '../types';
import { sortedUnique } from '../checks/common';
import { toPosix } from '../util/paths';

/**
 * Impact-based test selection: which test files reach the affected code? A test reaches code it
 * imports, directly or through other modules, and endpoints or collections it uses itself, which
 * the graph records as `validates` edges.
 *
 * One backwards walk from the affected modules finds every module that depends on them, so cost is
 * linear in the graph no matter how many tests there are. Selection only orders the run: the
 * declared command still decides what is executed.
 */

export interface TestSelection {
  unit: string[];
  integration: string[];
  /** All test files of the repository, selected or not. */
  total: number;
  /** Everything the selected unit tests load or call, themselves included. */
  exercised: ReadonlySet<string>;
}

/** `tests/integration/x.test.ts`, `x.e2e.spec.ts`: usually excluded from the unit test command. */
const INTEGRATION_FILE = /(?:^|[/._-])(?:integration|e2e)(?:[/._-]|$)/i;

export function selectTests(input: {
  repo: RepoModel;
  graph: DependencyGraph;
  impact: ImpactAnalysis;
  /** Without an integration command there is only one suite, so nothing is split off from it. */
  hasIntegrationCommand: boolean;
}): TestSelection {
  const { repo, graph, impact } = input;
  const reachesChange = walk(graph, 'dependents', [
    ...impact.changed.map((c) => c.nodeId),
    ...impact.impacted.map((n) => n.nodeId),
  ]);

  // The head graph has no edge from a test to a file that the change removed; the impact path does.
  const reachedFrom = new Map(
    impact.impacted.flatMap((n) =>
      n.via.at(-1) === 'validates' ? [[n.nodeId, n.path.at(-2)!] as const] : [],
    ),
  );

  const tests = new Map<string, string[]>();
  for (const test of repo.tests) tests.set(toPosix(test.file), test.importedFiles);
  for (const module of repo.modules) {
    const file = toPosix(module.file);
    if (module.isTest && !tests.has(file)) tests.set(file, []);
  }

  const unit: string[] = [];
  const integration: string[] = [];
  const unitEntryPoints: string[] = [];
  for (const [file, importedFiles] of tests) {
    const entryPoints = [
      nodeId.testSuite(repo.repoKey, file),
      nodeId.module(repo.repoKey, file),
      ...importedFiles.map((f) => nodeId.module(repo.repoKey, toPosix(f))),
    ];
    if (!entryPoints.some((id) => reachesChange.has(id))) continue;
    const reached = reachedFrom.get(entryPoints[0]!);
    if (reached !== undefined) entryPoints.push(reached);
    const separate = input.hasIntegrationCommand && INTEGRATION_FILE.test(file);
    (separate ? integration : unit).push(file);
    if (!separate) unitEntryPoints.push(...entryPoints);
  }
  return {
    unit: sortedUnique(unit),
    integration: sortedUnique(integration),
    total: tests.size,
    exercised: walk(graph, 'dependencies', unitEntryPoints),
  };
}

/** Every node that `start` leads to over `imports` and `validates` edges, in one direction. */
function walk(
  graph: DependencyGraph,
  direction: 'dependents' | 'dependencies',
  start: readonly string[],
): Set<string> {
  const neighbours = new Map<string, string[]>();
  for (const edge of graph.edges) {
    if (edge.kind !== 'imports' && edge.kind !== 'validates') continue;
    const [at, next] = direction === 'dependents' ? [edge.to, edge.from] : [edge.from, edge.to];
    const known = neighbours.get(at);
    if (known) known.push(next);
    else neighbours.set(at, [next]);
  }
  const seen = new Set(start);
  const queue = [...seen];
  for (let i = 0; i < queue.length; i++) {
    for (const id of neighbours.get(queue[i]!) ?? []) {
      if (seen.has(id)) continue;
      seen.add(id);
      queue.push(id);
    }
  }
  return seen;
}
