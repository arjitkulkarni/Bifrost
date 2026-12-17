import { useEffect, useMemo, useRef } from 'react';
import { ChevronRight, CircleDashed } from 'lucide-react';
import type { GraphNode, ImpactedNode } from '@bifrost/shared';
import type { PullRequestReport } from '@/data/types';
import { STATUS_LOOK } from '@/components/ui';
import { cn } from '@/lib/cn';
import { pluralize } from '@/lib/format';
import { StatusIcon, useJump } from './links';
import { NodeDetail } from './NodeDetail';
import { KIND, shortRepo } from './nodeWords';
import { awaitedFor, evidenceAbout } from './verdict';

export interface HopListProps {
  report: PullRequestReport;
  selected: string | null;
  onSelect: (id: string | null) => void;
}

/** The impact map as a list: the same facts as the scene, grouped by distance from the change. */
export function HopList({ report, selected, onSelect }: HopListProps) {
  const { impact, impactGraph, evidence } = report;
  const hops = useMemo(() => {
    const nodes = new Map(impactGraph?.nodes.map((n) => [n.id, n]));
    const byDistance = new Map<number, Array<{ node: GraphNode; impacted: ImpactedNode }>>();
    for (const impacted of impact?.impacted ?? []) {
      const node = nodes.get(impacted.nodeId);
      if (!node) continue;
      const group = byDistance.get(impacted.distance) ?? [];
      group.push({ node, impacted });
      byDistance.set(impacted.distance, group);
    }
    // Problems first, so that they are in view without scrolling the list.
    const trouble = (id: string) => {
      const status = evidenceAbout(evidence, id)[0]?.status;
      return status === 'failed' ? 0 : status === 'warning' ? 1 : 2;
    };
    for (const group of byDistance.values())
      group.sort((a, b) => trouble(a.node.id) - trouble(b.node.id));
    return [...byDistance].sort(([a], [b]) => a - b);
  }, [impact, impactGraph, evidence]);

  const list = useRef<HTMLDivElement>(null);
  const { target, key } = useJump();
  useEffect(() => {
    if (!selected) return;
    const row = list.current?.querySelector<HTMLElement>(
      `[data-node-row="${CSS.escape(selected)}"]`,
    );
    // Only the list scrolls when the choice was made in the scene; a link moves the page as well.
    if (target === selected) {
      row?.scrollIntoView({ block: 'center' });
      row?.querySelector('button')?.focus({ preventScroll: true });
    } else if (row && list.current) {
      const top = row.offsetTop;
      const { scrollTop, clientHeight } = list.current;
      if (top < scrollTop || top + 160 > scrollTop + clientHeight)
        list.current.scrollTo({ top: Math.max(0, top - 48), behavior: 'smooth' });
    }
  }, [selected, target, key]);

  return (
    <div ref={list} className="relative min-h-0 flex-1 overflow-y-auto">
      {hops.map(([distance, items]) => (
        <section key={distance} aria-label={hopTitle(distance)}>
          <h3 className="sticky top-0 z-10 flex justify-between border-b border-line bg-surface-2 px-4 py-2 text-[0.8125rem] font-semibold text-ink-3">
            {hopTitle(distance)}
            <span className="nums font-normal text-ink-muted">{items.length}</span>
          </h3>
          <ul className="divide-y divide-line border-b border-line">
            {items.map(({ node, impacted }) => (
              <HopRow
                key={node.id}
                report={report}
                node={node}
                impacted={impacted}
                open={selected === node.id}
                onToggle={() => onSelect(selected === node.id ? null : node.id)}
              />
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

const hopTitle = (distance: number) =>
  distance === 0
    ? 'Changed by this pull request'
    : `${pluralize(distance, 'step')} away${distance === 1 ? ': uses a changed part' : ''}`;

function HopRow({
  report,
  node,
  impacted,
  open,
  onToggle,
}: {
  report: PullRequestReport;
  node: GraphNode;
  impacted: ImpactedNode;
  open: boolean;
  onToggle: () => void;
}) {
  const { icon: Icon, word } = KIND[node.kind];
  const worst = evidenceAbout(report.evidence, node.id)[0];
  const awaited = awaitedFor(report, node.id).length > 0;
  const panelId = `hop-${impacted.distance}-${node.id.replace(/\W+/g, '-')}`;
  return (
    <li data-node-row={node.id} className={cn(open && 'bg-accent-dim')}>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={onToggle}
        className="group flex w-full items-center gap-3 px-4 py-2.5 text-left -outline-offset-2 hover:bg-surface-2"
      >
        <Icon aria-hidden className="size-4 shrink-0 text-ink-muted" />
        <span className="sr-only">{word}</span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm leading-5 font-medium text-ink">
            {node.label}
          </span>
          {node.repoKey && (
            <span className="block truncate text-xs text-ink-muted">{shortRepo(node.repoKey)}</span>
          )}
        </span>
        {worst?.status === 'failed' || (worst && !awaited) ? (
          <span className="flex items-center gap-1 text-xs text-ink-4">
            <StatusIcon status={worst.status} className="size-3.5" />
            {STATUS_LOOK[worst.status].label}
          </span>
        ) : (
          awaited && (
            <span className="flex items-center gap-1 text-xs text-ink-muted">
              <CircleDashed aria-hidden className="size-3.5" />
              Waiting
            </span>
          )
        )}
        <ChevronRight
          aria-hidden
          className={cn(
            'size-4 shrink-0 text-ink-muted transition-transform duration-150',
            open && 'rotate-90',
          )}
        />
      </button>
      {open && (
        <div id={panelId} className="animate-fade-in px-4 pb-4">
          <NodeDetail report={report} node={node} impacted={impacted} />
        </div>
      )}
    </li>
  );
}
