import type { GraphEdge } from '@bifrost/shared';

/**
 * Which files hand routes to an app? Those that declare route handlers, and those that collect such
 * files: a `routes/index.ts` without a handler of its own is mounted just like the routers in it.
 * The same rule as packages/engine/src/graph/routerModules.ts, which the browser cannot load; the
 * test of walk.ts compares the two.
 *
 * Two kinds of importers are no collectors, because endpoints really depend on them: files that
 * shape a response, and files that the router imports in turn.
 */
export function routerFiles(edges: readonly GraphEdge[]): ReadonlySet<string> {
  const routers = new Set<string>();
  const shapesResponse = new Set<string>();
  const importers = new Map<string, string[]>();
  const imported = new Map<string, string[]>();
  for (const { kind, from, to, provenance } of edges) {
    if (kind === 'serves')
      (provenance.extractor === 'response-dependency' ? shapesResponse : routers).add(to);
    if (kind !== 'imports') continue;
    push(importers, to, from);
    push(imported, from, to);
  }
  if (routers.size === 0) return routers;

  const cycleOf = importCycles(importers, imported);
  // A set visits entries that are added during the iteration as well.
  for (const id of routers)
    for (const from of importers.get(id) ?? [])
      if (!shapesResponse.has(from) && cycleOf.get(from) !== cycleOf.get(id)) routers.add(from);
  return routers;
}

type Links = Map<string, string[]>;

function push(links: Links, at: string, id: string): void {
  const known = links.get(at);
  if (known) known.push(id);
  else links.set(at, [id]);
}

/**
 * Gives all files of an import cycle the same number and every other file its own (Kosaraju's
 * algorithm, without recursion because import chains can be long).
 */
function importCycles(importers: Links, imported: Links): ReadonlyMap<string, number> {
  const finished: string[] = [];
  const seen = new Set<string>();
  for (const start of [...imported.keys(), ...importers.keys()]) {
    if (seen.has(start)) continue;
    seen.add(start);
    const stack = [{ id: start, next: 0 }];
    while (stack.length > 0) {
      const top = stack.at(-1)!;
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
      queue.push(...(importers.get(id) ?? []));
    }
  }
  return cycleOf;
}
