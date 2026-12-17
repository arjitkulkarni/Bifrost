import { useMemo } from 'react';
import type { ComponentDTO, ProjectGraphDTO } from '@bifrost/shared';
import { pluralize } from '@/lib/format';
import { buildParts, reachOf, widestReach } from './graph/parts';

const WIDTH = 264;
const HEIGHT = 104;
const PAD = 8;

/**
 * A project's dependency graph at thumbnail size: data on the left, screens on the right, one dot
 * per part. The filled dot is the part that reaches the most; pointing at the row (or focusing
 * it) plays the wave that a change to it would send.
 */
export function GraphGlyph({
  data,
  components,
}: {
  data: ProjectGraphDTO;
  components: readonly ComponentDTO[];
}) {
  const drawing = useMemo(() => {
    const graph = buildParts(data.graph, components);
    const nodes = [...graph.parts.values()];
    const origin = widestReach(nodes);
    const hops = new Map(
      origin ? reachOf(graph, origin.id).map((r) => [r.part.id, r.distance] as const) : [],
    );
    if (origin) hops.set(origin.id, 0);

    const layers = new Map<number, string[]>();
    for (const n of nodes) layers.set(n.layer, [...(layers.get(n.layer) ?? []), n.id]);
    const last = Math.max(1, ...layers.keys());
    const at = new Map<string, [number, number]>();
    for (const [layer, ids] of layers)
      ids.forEach((id, i) =>
        at.set(id, [
          PAD + (layer / last) * (WIDTH - PAD * 2),
          HEIGHT / 2 + (i - (ids.length - 1) / 2) * Math.min(15, (HEIGHT - PAD * 2) / ids.length),
        ]),
      );
    return { nodes, links: graph.links, origin, hops, at };
  }, [data, components]);

  const { nodes, links, origin, hops, at } = drawing;
  if (!origin) return null;
  return (
    <figure className="min-w-0">
      <svg
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        aria-hidden
        className="block h-auto w-full max-w-72 overflow-visible"
      >
        {links.map(([from, to]) => {
          const [a, b] = [at.get(to)!, at.get(from)!];
          // Parts of the same layer sit in one column, so their link has to bow out to be seen.
          const bend = a[0] === b[0] ? 12 : (b[0] - a[0]) / 2;
          const end = a[0] === b[0] ? b[0] + bend : b[0] - bend;
          const hop = hops.has(to) ? hops.get(from) : undefined;
          return (
            <path
              key={`${from}>${to}`}
              d={`M${a[0]} ${a[1]}C${a[0] + bend} ${a[1]} ${end} ${b[1]} ${b[0]} ${b[1]}`}
              fill="none"
              className={
                hop === undefined
                  ? 'stroke-(--ui-control-line) opacity-50'
                  : 'stroke-(--ui-control-line) transition-[stroke] duration-200 group-focus-within:stroke-accent group-hover:stroke-accent'
              }
              style={hop === undefined ? undefined : { transitionDelay: `${(hop - 1) * 90}ms` }}
            />
          );
        })}
        {nodes.map((n) => {
          const [x, y] = at.get(n.id)!;
          const hop = hops.get(n.id);
          return (
            <circle
              key={n.id}
              cx={x}
              cy={y}
              r={hop === 0 ? 4.5 : 3}
              strokeWidth={1.5}
              className={
                hop === 0
                  ? 'fill-accent stroke-accent'
                  : hop === undefined
                    ? 'fill-surface stroke-(--ui-control-line)'
                    : 'fill-surface stroke-ink-muted transition-[fill,stroke] duration-200 group-focus-within:fill-accent group-focus-within:stroke-accent group-hover:fill-accent group-hover:stroke-accent'
              }
              style={hop ? { transitionDelay: `${hop * 90}ms` } : undefined}
            />
          );
        })}
      </svg>
      <figcaption className="mt-2 text-[0.8125rem] leading-5 text-ink-muted">
        Widest reach: <span className="text-ink-3">{origin.label}</span>, with{' '}
        {pluralize(origin.reach, 'part')} depending on it
      </figcaption>
    </figure>
  );
}
