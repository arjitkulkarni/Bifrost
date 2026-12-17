import type { CSSProperties } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import type { AuditLogDTO } from '@bifrost/shared';
import { IconButton } from '@/components/ui';
import { useIsLive } from '@/data/hooks';
import { formatDate, formatNumber } from '@/lib/format';
import { useWidth } from '../projects/useWidth';
import type { ChainCheck, EntryState } from './chain';
import { describeEntry } from './describe';
import { ENTRY_LOOK } from './entryState';

export interface ChainScrubberProps {
  /** Numbers of the first and the last entry that are loaded. */
  first: number;
  last: number;
  entryAt: (seq: number) => AuditLogDTO | undefined;
  /** The entry in the middle of the stage. */
  seq: number;
  stateOf: (seq: number) => EntryState;
  check: ChainCheck | null;
  replaying: boolean;
  onChange: (seq: number) => void;
}

/** Narrower than this, single ticks blur into a pattern that has nothing to do with the entries. */
const MIN_TICK_PX = 3;

/**
 * Every entry as one tick, which doubles as the progress of a check, with a native slider on top:
 * the keyboard and screen reader way through the chain.
 */
export function ChainScrubber({
  first,
  last,
  entryAt,
  seq,
  stateOf,
  check,
  replaying,
  onChange,
}: ChainScrubberProps) {
  const isLive = useIsLive();
  const [strip, width] = useWidth<HTMLDivElement>(1000);
  const count = last - first + 1;
  const entry = entryAt(seq);
  /** Share of the strip up to the end of this entry. */
  const percent = (n: number) => `${((n - first + 1) / count) * 100}%`;
  const matched = replaying ? seq - 1 : check ? check.first + check.matched - 1 : first - 1;
  const broken = check?.brokenSeq ?? matched;
  const end = (n: number) => {
    const at = entryAt(n);
    return `Entry ${formatNumber(n)}${at ? `, ${formatDate(at.createdAt)}` : ''}`;
  };

  return (
    <div className="flex items-start gap-2">
      <IconButton
        label="Previous entry"
        size="sm"
        disabled={seq <= first}
        onClick={() => onChange(seq - 1)}
      >
        <ChevronLeft aria-hidden />
      </IconButton>
      <div className="min-w-0 flex-1">
        <div
          ref={strip}
          className="relative rounded has-focus-visible:outline-2 has-focus-visible:outline-offset-4 has-focus-visible:outline-accent"
        >
          <div
            aria-hidden
            data-ticks={width / count >= MIN_TICK_PX || undefined}
            className="chain-strip h-7"
            style={
              {
                '--count': count,
                '--matched': percent(matched),
                '--broken': percent(broken),
                // What comes after a break keeps the unchecked colour: nothing is known about it.
                '--rest': 'color-mix(in oklab, var(--bf-ink-muted) 38%, var(--bf-bg))',
              } as CSSProperties
            }
          />
          <div
            aria-hidden
            className="pointer-events-none absolute -inset-y-1.5 w-0.5 -translate-x-1/2 rounded-full bg-ink"
            style={{ left: percent(seq - 0.5) }}
          />
          {check?.brokenSeq && (
            <div
              aria-hidden
              className="pointer-events-none absolute -inset-y-1.5 w-[3px] -translate-x-1/2 rounded-full bg-danger"
              style={{ left: percent(check.brokenSeq - 0.5) }}
            />
          )}
          <input
            type="range"
            min={first}
            max={last}
            value={seq}
            onChange={(e) => onChange(Number(e.target.value))}
            aria-label="Entry in the chain"
            aria-valuetext={
              entry
                ? `Entry ${seq} of ${last}: ${describeEntry(entry, isLive).title}. ${ENTRY_LOOK[stateOf(seq)].label}.`
                : `Entry ${seq} of ${last} is missing.`
            }
            className="absolute inset-0 size-full cursor-pointer opacity-0 outline-none"
          />
        </div>
        <div aria-hidden className="mt-2 flex justify-between gap-3 text-xs text-ink-muted">
          <span>{end(first)}</span>
          {count > 1 && (
            <>
              <span className="hidden sm:inline">Drag the chain or this strip to look around</span>
              <span>{end(last)}</span>
            </>
          )}
        </div>
      </div>
      <IconButton
        label="Next entry"
        size="sm"
        disabled={seq >= last}
        onClick={() => onChange(seq + 1)}
      >
        <ChevronRight aria-hidden />
      </IconButton>
    </div>
  );
}
