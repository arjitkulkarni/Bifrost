import { planBlast } from '@/scene/graph';
import { DecisionMark, MarkIcon } from '../icons';
import { MEANING } from '../plain';
import { EDGES, NODES, type Run } from './runs';

const count = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/**
 * What the bridge shows, in words: the recorded evidence of a pull request, or what depends on a
 * part that somebody picked. Not a live region, because the scene announces each result itself.
 */
export function Readout({ run, origin }: { run: Run | null; origin: string | null }) {
  if (run) {
    return (
      <div className="text-sm">
        <p className="text-[0.8125rem] text-ink-muted">The proposed change</p>
        <p className="mt-0.5 text-[0.9375rem] leading-snug font-semibold text-ink">{run.title}</p>
        <ul className="mt-2.5 border-t border-line">
          {run.found.map(([mark, what]) => (
            <li key={what} className="flex gap-2 border-b border-line py-1.5 leading-5">
              <MarkIcon mark={mark} className="mt-[3px]" />
              <span className="min-w-0 text-ink-2">{what}</span>
            </li>
          ))}
        </ul>
        <p className="mt-3 flex items-center gap-3">
          <DecisionMark decision={run.decision} />
          <span className="nums text-ink-3">Risk {run.score} of 100</span>
        </p>
        <p className="mt-2 text-[0.8125rem] leading-5 text-ink-3">
          <span className="font-medium text-ink">{MEANING[run.decision]}</span> {run.because}
        </p>
      </div>
    );
  }

  const source = NODES.find((n) => n.id === origin);
  if (!source) {
    return (
      <p className="text-sm leading-6 text-ink-3">
        Send one of the changes across, or click any part of the bridge to see what relies on it.
      </p>
    );
  }

  const { hops } = planBlast(NODES, EDGES, origin);
  const reached = NODES.filter((n) => hops.get(n.id)).sort(
    (a, b) => hops.get(a.id)! - hops.get(b.id)!,
  );
  return (
    <div className="text-sm">
      <p className="text-[0.9375rem] font-semibold text-ink">{source.label}</p>
      <p className="mt-1 leading-6 text-ink-3">
        {reached.length
          ? 'If this changes, all of these could be affected:'
          : 'Nothing on this map relies on it. Click a part further back.'}
      </p>
      {reached.length > 0 && (
        <ol className="mt-2.5 border-t border-line">
          {reached.map((n) => (
            <li key={n.id} className="flex gap-3 border-b border-line py-1">
              <span className="min-w-0 flex-1 text-ink-2">{n.label}</span>
              <span className="nums shrink-0 text-ink-muted">
                {count(hops.get(n.id)!, 'step')} away
              </span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
