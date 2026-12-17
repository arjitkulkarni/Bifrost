/**
 * Propagates a change through the dependency graph.
 *
 * A breadth-first search walks edges backwards (dependency → dependent), level by level, and keeps
 * one shortest path per node. Equal lengths are decided by the strongest confidence and then by
 * id, so the result does not depend on edge order. Relations that are not dependencies are limited:
 *
 * - `contains` lifts a file or endpoint to its component and stops there: siblings are not affected.
 * - `validates` records a test for test selection and stops there: a test is not a consumer.
 * - `migrates` is not followed: migrations that already ran do not depend on today's schema.
 * - a router module does not pass its impact on to endpoints of the app that mounts it. Otherwise
 *   every change would reach every endpoint through the one file that wires all routers together.
 *   The reverse direction has no edge at all: middleware that the app applies does affect the
 *   routes it mounts, but the graph does not show which. That gap is reported, see `OpenMount`.
 */
import {
  type ChangedNode,
  type Confidence,
  type DependencyGraph,
  type EdgeKind,
  type GraphEdge,
  type ImpactAnalysis,
  type ImpactedNode,
  type NodeKind,
} from '@bifrost/shared';
import { compareText, listText, plural, sortedUnique } from '../checks/common';
import { CONFIDENCE_RANK } from './graphBuilder';
import { describeNotices } from './limitations';
import { routerModules } from './routerModules';

/**
 * No real dependency is reached over a hundred steps by its shortest path. Every result carries its
 * path, so without a limit a generated import chain would need quadratic memory.
 */
const DEFAULT_MAX_DEPTH = 100;

export interface ImpactOptions {
  /** Longest path to follow; a cut is reported as a limitation. Defaults to 100. */
  maxDepth?: number;
  /**
   * Graph of the base state. Removed files and endpoints no longer exist in the head graph, so the
   * edges of whatever depended on them can only come from here.
   */
  baseGraph?: DependencyGraph;
}

/**
 * An affected file that loads routes which the change was not traced to. If the change is, say, the
 * authentication middleware of the app, it affects all of them.
 */
export interface OpenMount {
  repoKey: string;
  /** The affected file, usually the one that creates the app. */
  file: string;
  /** File that declares the routes. */
  router: string;
}

export interface ImpactTrace {
  impact: ImpactAnalysis;
  openMounts: OpenMount[];
}

const compareNodeIds = (a: { nodeId: string }, b: { nodeId: string }): number =>
  compareText(a.nodeId, b.nodeId);

interface Step {
  nodeId: string;
  distance: number;
  confidence: Confidence;
  /** Reached only by way of a mounted router; see the header. */
  viaMount: boolean;
  previous?: Step;
  kind?: EdgeKind;
}

interface Topology {
  kindOf(nodeId: string): NodeKind | undefined;
  /** Edges that end at the node, i.e. its dependents. */
  incoming: Map<string, GraphEdge[]>;
  /** Modules that declare routes or collect them for an app. */
  routers: Set<string>;
}

export function computeImpact(
  graph: DependencyGraph,
  changed: ChangedNode[],
  options: ImpactOptions = {},
): ImpactAnalysis {
  return traceImpact(graph, changed, options).impact;
}

/** `computeImpact` plus the gaps that the impact evidence has to mention. */
export function traceImpact(
  graph: DependencyGraph,
  changed: ChangedNode[],
  options: ImpactOptions = {},
): ImpactTrace {
  const { baseGraph, maxDepth = DEFAULT_MAX_DEPTH } = options;
  const sources = uniqueChanges(changed);
  const topology = readTopology(graph, baseGraph, new Set(sources.map((c) => c.nodeId)));
  const { steps, direct, wasCut } = traverse(topology, sources, maxDepth);
  const openMounts = findOpenMounts(graph, topology, direct);

  const impacted = [...steps.values()]
    .map(toImpactedNode)
    .sort((a, b) => a.distance - b.distance || compareNodeIds(a, b));
  const affectedComponents = sortedUnique(
    impacted.map((n) => n.nodeId).filter((id) => topology.kindOf(id) === 'component'),
  );

  const limitations = [
    ...describeNotices(graph),
    ...describeUntraced(graph, baseGraph, sources, topology),
  ];
  if (openMounts.length > 0) {
    const routers = sortedUnique(openMounts.map((m) => m.router));
    const hosts = sortedUnique(openMounts.map((m) => m.file));
    limitations.push(
      `${listText(hosts)} ${hosts.length === 1 ? 'is' : 'are'} affected and ${hosts.length === 1 ? 'loads' : 'load'} the routes in ${listText(routers)}. Whether the change reaches those routes, for example as middleware, was not traced`,
    );
  }
  if (wasCut) {
    limitations.push(
      `Dependencies further than ${plural(maxDepth, 'step')} from the change were not followed`,
    );
  }
  return {
    impact: { changed: sources, impacted, affectedComponents, limitations },
    openMounts,
  };
}

function findOpenMounts(
  graph: DependencyGraph,
  { routers, kindOf }: Topology,
  direct: ReadonlySet<string>,
): OpenMount[] {
  const nodes = new Map(graph.nodes.map((n) => [n.id, n]));
  return graph.edges.flatMap(({ kind, from, to }): OpenMount[] => {
    if (kind !== 'imports' || !routers.has(to)) return [];
    // Reached directly, the routes are affected already; reached by a mount, nothing new applies.
    if (!direct.has(from) || direct.has(to) || kindOf(from) !== 'module') return [];
    const [host, router] = [nodes.get(from), nodes.get(to)];
    if (!host?.file || !host.repoKey || !router?.file) return [];
    return [{ repoKey: host.repoKey, file: host.file, router: router.file }];
  });
}

/** Copies, deduplicates and sorts; a node may have changed for several reasons. */
function uniqueChanges(changed: readonly ChangedNode[]): ChangedNode[] {
  const unique = new Map<string, ChangedNode>();
  for (const c of changed) unique.set(JSON.stringify([c.nodeId, c.reason, c.detail]), { ...c });
  return [...unique.values()].sort(
    (a, b) =>
      compareNodeIds(a, b) ||
      compareText(a.reason, b.reason) ||
      compareText(a.detail ?? '', b.detail ?? ''),
  );
}

function readTopology(
  graph: DependencyGraph,
  baseGraph: DependencyGraph | undefined,
  changed: ReadonlySet<string>,
): Topology {
  const kinds = new Map(graph.nodes.map((n) => [n.id, n.kind]));
  const baseKinds = new Map(baseGraph?.nodes.map((n) => [n.id, n.kind]));
  const incoming = new Map<string, GraphEdge[]>();

  const add = (edge: GraphEdge) => {
    const list = incoming.get(edge.to);
    if (list) list.push(edge);
    else incoming.set(edge.to, [edge]);
  };
  for (const edge of graph.edges) add(edge);
  for (const edge of baseGraph?.edges ?? []) {
    // Only edges of removed nodes are missing; everything else is described better by the head.
    if (changed.has(edge.to) && !kinds.has(edge.to) && kinds.has(edge.from)) add(edge);
  }
  return {
    incoming,
    routers: routerModules(incoming, baseGraph?.edges),
    kindOf: (id) => kinds.get(id) ?? baseKinds.get(id) ?? kindFromId(id),
  };
}

function kindFromId(id: string): NodeKind | undefined {
  const prefix = id.slice(0, Math.max(0, id.indexOf(':')));
  if (prefix === 'repo') return 'repository';
  if (prefix === 'env') return 'envVar';
  if (prefix === 'test') return 'testSuite';
  return (
    ['component', 'module', 'endpoint', 'collection', 'migration', 'environment'] as const
  ).find((k) => k === prefix);
}

function traverse(
  topology: Topology,
  sources: readonly ChangedNode[],
  maxDepth: number,
): { steps: Map<string, Step>; direct: Set<string>; wasCut: boolean } {
  // A node can be reached both directly and via a mount, and only the first may pass on further.
  const settled = new Map<string, Step>();
  let frontier: Step[] = [];
  for (const { nodeId } of sources) {
    const step: Step = { nodeId, distance: 0, confidence: 'declared', viaMount: false };
    if (!settled.has(stateKey(step))) frontier.push(step);
    settled.set(stateKey(step), step);
  }

  let wasCut = false;
  while (frontier.length > 0) {
    const next = new Map<string, Step>();
    for (const step of frontier) {
      for (const edge of topology.incoming.get(step.nodeId) ?? []) {
        const candidate = follow(topology, step, edge);
        if (!candidate) continue;
        const key = stateKey(candidate);
        if (settled.has(key)) continue;
        if (candidate.distance > maxDepth) {
          wasCut = true;
          continue;
        }
        const rival = next.get(key);
        if (!rival || compareSteps(candidate, rival) < 0) next.set(key, candidate);
      }
    }
    for (const [key, step] of next) settled.set(key, step);
    frontier = [...next.values()];
  }

  const best = new Map<string, Step>();
  const direct = new Set<string>();
  for (const step of settled.values()) {
    const rival = best.get(step.nodeId);
    if (!rival || compareSteps(step, rival) < 0) best.set(step.nodeId, step);
    if (!step.viaMount) direct.add(step.nodeId);
  }
  return { steps: best, direct, wasCut };
}

const stateKey = (step: Step) => (step.viaMount ? `mount ${step.nodeId}` : `direct ${step.nodeId}`);

/** Returns the dependent reached over this edge, or undefined when impact does not pass along it. */
function follow(topology: Topology, step: Step, edge: GraphEdge): Step | undefined {
  const kind = topology.kindOf(step.nodeId);
  // A test that was merely selected does not affect anything; an edited test belongs to the change.
  if (kind === 'testSuite' && step.distance > 0) return undefined;
  if (edge.kind === 'migrates') return undefined;
  if (edge.kind === 'contains' && topology.kindOf(edge.from) !== 'component') return undefined;
  if (edge.kind === 'serves' && step.viaMount) return undefined;

  const isWeaker = CONFIDENCE_RANK[edge.confidence] < CONFIDENCE_RANK[step.confidence];
  return {
    nodeId: edge.from,
    distance: step.distance + 1,
    confidence: isWeaker ? edge.confidence : step.confidence,
    viaMount: edge.kind === 'imports' && (step.viaMount || topology.routers.has(step.nodeId)),
    previous: step,
    kind: edge.kind,
  };
}

/** Negative when `a` is the better explanation: shorter, then more certain, then lower id. */
function compareSteps(a: Step, b: Step): number {
  return (
    a.distance - b.distance ||
    CONFIDENCE_RANK[b.confidence] - CONFIDENCE_RANK[a.confidence] ||
    compareText(a.previous?.nodeId ?? '', b.previous?.nodeId ?? '') ||
    compareText(a.kind ?? '', b.kind ?? '') ||
    Number(a.previous?.viaMount ?? false) - Number(b.previous?.viaMount ?? false) ||
    Number(a.viaMount) - Number(b.viaMount)
  );
}

function toImpactedNode(step: Step): ImpactedNode {
  const path: string[] = [];
  const via: string[] = [];
  for (let at: Step | undefined = step; at; at = at.previous) {
    path.push(at.nodeId);
    if (at.kind !== undefined) via.push(at.kind);
  }
  const { nodeId, distance, confidence } = step;
  return { nodeId, distance, path: path.reverse(), via: via.reverse(), confidence };
}

/** Changes whose effect the graph cannot follow. */
function describeUntraced(
  graph: DependencyGraph,
  baseGraph: DependencyGraph | undefined,
  sources: readonly ChangedNode[],
  topology: Topology,
): string[] {
  const statements: string[] = [];
  const isGroup = (c: ChangedNode) =>
    ['component', 'repository'].includes(topology.kindOf(c.nodeId) ?? '');
  const details = sortedUnique(sources.filter(isGroup).map((c) => c.detail ?? c.nodeId));
  if (details.length > 0) {
    statements.push(
      `Changed files outside the dependency graph were assigned to a component or repository, not traced: ${listText(details)}`,
    );
  }
  if (!baseGraph) {
    const present = new Set(graph.nodes.map((n) => n.id));
    const gone = new Set(sources.map((c) => c.nodeId).filter((id) => !present.has(id)));
    if (gone.size > 0) {
      statements.push(`What depended on ${plural(gone.size, 'removed item')} was not traced`);
    }
  }
  return statements;
}
