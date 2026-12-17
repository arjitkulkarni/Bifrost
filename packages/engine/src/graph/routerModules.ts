/**
 * Which modules hand routes to an app? Those that declare route handlers, and those that collect
 * such modules: a `routes/index.ts` without a handler of its own is mounted just like the routers
 * in it. The graph has no edge for "mounts", so a collector is recognised by importing a router.
 *
 * Two kinds of importers are no collectors, because endpoints depend on them and their changes have
 * to pass: files that shape a response, and files that the router imports in turn, such as a service
 * that takes a type from the router calling it.
 */
import type { GraphEdge } from '@bifrost/shared';
import { RESPONSE_DEPENDENCY } from './buildGraph';

/**
 * `incoming` lists the edges that end at a node. `previous` are the edges of the base state: a
 * deleted router has no endpoints any more, but it was mounted all the same.
 */
export function routerModules(
  incoming: ReadonlyMap<string, readonly GraphEdge[]>,
  previous: readonly GraphEdge[] = [],
): Set<string> {
  const routers = new Set<string>();
  const shapesResponse = new Set<string>();
  for (const { kind, to, provenance } of [...[...incoming.values()].flat(), ...previous]) {
    if (kind !== 'serves') continue;
    (provenance.extractor === RESPONSE_DEPENDENCY ? shapesResponse : routers).add(to);
  }
  if (routers.size === 0) return routers;

  const cycleOf = importCycles(incoming);
  // A set visits entries that are added during the iteration as well.
  for (const id of routers) {
    for (const { kind, from } of incoming.get(id) ?? []) {
      if (kind !== 'imports' || shapesResponse.has(from)) continue;
      if (cycleOf.get(from) !== cycleOf.get(id)) routers.add(from);
    }
  }
  return routers;
}

/**
 * Gives all modules of an import cycle the same number, and every other module its own (Kosaraju's
 * algorithm, without recursion because import chains can be long).
 */
function importCycles(incoming: ReadonlyMap<string, readonly GraphEdge[]>): Map<string, number> {
  const importers = new Map<string, string[]>();
  const imported = new Map<string, string[]>();
  const add = (map: Map<string, string[]>, at: string, next: string) => {
    const known = map.get(at);
    if (known) known.push(next);
    else map.set(at, [next]);
  };
  for (const edges of incoming.values()) {
    for (const { kind, from, to } of edges) {
      if (kind !== 'imports') continue;
      add(importers, to, from);
      add(imported, from, to);
    }
  }

  const finished: string[] = [];
  const seen = new Set<string>();
  for (const start of new Set([...imported.keys(), ...importers.keys()])) {
    if (seen.has(start)) continue;
    seen.add(start);
    const stack = [{ id: start, next: 0 }];
    while (stack.length > 0) {
      const top = stack[stack.length - 1]!;
      const child = imported.get(top.id)?.[top.next++];
      if (child === undefined) finished.push(stack.pop()!.id);
      else if (!seen.has(child)) {
        seen.add(child);
        stack.push({ id: child, next: 0 });
      }
    }
  }

  const cycleOf = new Map<string, number>();
  for (const [number, start] of finished.reverse().entries()) {
    const queue = [start];
    for (let id = queue.pop(); id !== undefined; id = queue.pop()) {
      if (cycleOf.has(id)) continue;
      cycleOf.set(id, number);
      for (const importer of importers.get(id) ?? []) queue.push(importer);
    }
  }
  return cycleOf;
}
