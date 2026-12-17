import { describe, expect, it } from 'vitest';
import { buildSeed } from '@/data/seed';
import { impactFrom } from '@/scene/graph';
import { buildParts, reachOf, widestReach, type Part, type PartGraph } from './parts';
import { drawMap, joinLinks, layerNames } from './picture';

const { state } = buildSeed(Date.UTC(2026, 11, 15));

const asEdges = (links: PartGraph['links']) => links.map(([from, to]) => ({ from, to }));

describe.each(state.projects.map((p) => [p.name, p.id] as const))('%s', (_, projectId) => {
  const { graph } = state.graphs[projectId]!;
  const components = state.components.filter((c) => c.projectId === projectId);
  const whole = buildParts(graph, components);
  const parts = [...whole.parts.values()];

  it('counts for every part what the list then names', () => {
    for (const part of parts) {
      const reached = reachOf(whole, part.id);
      expect(part.reach, part.label).toBe(reached.length);
      for (const r of reached) expect(r.edge, r.part.label).toBeTruthy();
    }
  });

  it('sends the wave of the map exactly to what the list names', () => {
    for (const selected of parts) {
      const reached = reachOf(whole, selected.id);
      const picture = drawMap(whole, whole.links, {
        hidden: new Set(),
        place: null,
        selected,
        reached,
        focus: true,
      });
      const hops = impactFrom(picture.nodes, picture.edges, selected.id);
      const hit = [...hops.keys()].filter((id) => id !== selected.id);
      const named = new Set(reached.map((r) => picture.solidOf.get(r.part.id)));
      expect(hit.sort(), selected.label).toEqual([...named].sort());
    }
  });

  it('keeps the reach of a change when kinds are hidden', () => {
    const isHidden = (p: Part) => p.kind === 'module' || p.kind === 'testSuite';
    const shown = parts.filter((p) => !isHidden(p));
    const joined = asEdges(joinLinks(whole, isHidden));
    for (const { id } of shown) {
      const all = [...impactFrom(parts, asEdges(whole.links), id).keys()];
      const kept = all.filter((other) => !isHidden(whole.parts.get(other)!));
      expect([...impactFrom(shown, joined, id).keys()].sort()).toEqual(kept.sort());
    }
  });

  it('names one plate per layer in use', () => {
    const names = layerNames(parts);
    expect(names).toHaveLength(new Set(parts.map((n) => n.layer)).size);
    expect(names.every(Boolean)).toBe(true);
  });

  it('suggests the file that reaches the most', () => {
    const best = widestReach(parts)!;
    const files = parts.filter((p) => p.kind === 'module');
    expect(best.reach).toBe(Math.max(...files.map((p) => p.reach)));
    expect(widestReach([])).toBeNull();
  });
});
