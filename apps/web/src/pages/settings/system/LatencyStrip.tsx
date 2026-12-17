import { useState } from 'react';
import { cn } from '@/lib/cn';
import type { Probe } from './useProbes';

const SLOTS = 40;
const HEIGHT = 56;

const clock = new Intl.DateTimeFormat('en-GB', { timeStyle: 'medium' });
export const formatMs = (ms: number) => (ms < 10 ? `${ms.toFixed(1)} ms` : `${Math.round(ms)} ms`);

/** The next round number above the slowest answer, so the scale does not jump at every check. */
function scaleFor(values: number[]) {
  const top = Math.max(0, ...values);
  return [10, 20, 50, 100, 200, 500, 1000, 2000].find((step) => step >= top) ?? 5000;
}

/** Round-trip time of the recent checks, newest on the right. Point at a bar to read it. */
export function LatencyStrip({ probes }: { probes: Probe[] }) {
  const [hovered, setHovered] = useState<number | null>(null);
  const times = probes.flatMap((p) => p.ms ?? []);
  const scale = scaleFor(times);
  const sorted = [...times].sort((a, b) => a - b);
  const median = sorted.length
    ? (sorted[(sorted.length - 1) >> 1]! + sorted[sorted.length >> 1]!) / 2
    : undefined;
  const failures = probes.length - times.length;
  const shown = hovered === null ? undefined : probes[hovered - (SLOTS - probes.length)];

  return (
    <div>
      <div className="flex items-baseline justify-between gap-4 text-[0.8125rem] text-ink-muted">
        <p className="nums">
          {shown
            ? `${clock.format(shown.at)}: ${shown.ms === null ? 'no answer' : formatMs(shown.ms)}`
            : `${probes.length === 1 ? '1 check' : `${probes.length} checks`}${
                median === undefined ? '' : `, median ${formatMs(median)}`
              }${failures ? `, ${failures} without an answer` : ''}`}
        </p>
        <p className="nums shrink-0">{scale} ms</p>
      </div>
      <div
        role="img"
        aria-label={`Round trip of the last ${probes.length} checks${
          median === undefined
            ? ''
            : `: fastest ${formatMs(sorted[0]!)}, median ${formatMs(median)}, slowest ${formatMs(sorted.at(-1)!)}`
        }${failures ? `. ${failures} got no answer` : ''}.`}
        onPointerLeave={() => setHovered(null)}
        className="mt-1 flex items-end border-t border-b border-t-line border-b-line-strong"
        style={{ height: HEIGHT }}
      >
        {Array.from({ length: SLOTS }, (_, slot) => {
          const item = probes[slot - (SLOTS - probes.length)];
          return (
            // The whole column reacts, because the bars are too thin to aim at.
            <span
              key={item?.at ?? `empty-${slot}`}
              onPointerEnter={() => setHovered(item ? slot : null)}
              className="flex h-full flex-1 items-end px-px"
            >
              {item && (
                <span
                  className={cn(
                    'mx-auto w-full max-w-2 origin-bottom transition-transform duration-200 ease-out-soft starting:scale-y-0 rounded-t-[3px]',
                    item.ms === null
                      ? 'border border-b-0 border-dashed border-danger'
                      : hovered === slot
                        ? 'bg-accent-fg'
                        : 'bg-accent',
                  )}
                  style={{
                    height: item.ms === null ? '100%' : `${Math.max(4, (item.ms / scale) * 100)}%`,
                  }}
                />
              )}
            </span>
          );
        })}
      </div>
    </div>
  );
}
