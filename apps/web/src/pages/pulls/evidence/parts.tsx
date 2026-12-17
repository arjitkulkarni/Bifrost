import { useState, type Key, type ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';
import { Button } from '@/components/ui';
import type { Place } from '@/components/domain/evidence/readings';
import { cn } from '@/lib/cn';
import { formatNumber } from '@/lib/format';
import { CodePlace, type CodePlaceProps } from './CodePlace';

/** Layout shared by the views of the different kinds of evidence. */

export function Section({
  title,
  aside,
  tour,
  children,
}: {
  title: ReactNode;
  /** Where the code behind this section is, or how much of it there is. */
  aside?: ReactNode;
  /** Name under which the guided tour finds this section. */
  tour?: string;
  children: ReactNode;
}) {
  return (
    <section data-tour={tour}>
      <div className="mb-2 flex flex-wrap items-baseline gap-x-4 gap-y-0.5">
        <h4 className="text-sm font-semibold [overflow-wrap:anywhere]">{title}</h4>
        {aside && <div className="min-w-0 text-[0.8125rem] text-ink-muted">{aside}</div>}
      </div>
      {children}
    </section>
  );
}

export interface RowsProps<T> {
  items: readonly T[];
  keyOf: (item: T, index: number) => Key;
  children: (item: T) => ReactNode;
  /** What the rows are, for the button that shows the rest: "failures". */
  noun: string;
  /** How many are shown before that. */
  max?: number;
  /** How many there really are, when the API only stores the first ones. */
  total?: number;
}

/** A framed list that does not become a wall: the first rows, and the rest on request. */
export function Rows<T>({ items, keyOf, children, noun, max = 6, total = 0 }: RowsProps<T>) {
  const [all, setAll] = useState(false);
  // A button for a single hidden row would take the place of that row.
  const isCut = !all && items.length > max + 1;
  const shown = isCut ? items.slice(0, max) : items;
  return (
    <>
      <ul className="divide-y divide-line overflow-hidden rounded-md border border-line">
        {shown.map((item, i) => (
          <li key={keyOf(item, i)} className="px-3 py-2.5 text-[0.8125rem] leading-5">
            {children(item)}
          </li>
        ))}
      </ul>
      {isCut && (
        <Button size="sm" className="mt-2" onClick={() => setAll(true)}>
          Show all {formatNumber(items.length)} {noun}
        </Button>
      )}
      {!isCut && total > items.length && (
        <p className="mt-2 text-[0.8125rem] text-ink-muted">
          These are the first {formatNumber(items.length)} of {formatNumber(total)}. The rest is not
          stored.
        </p>
      )}
    </>
  );
}

/** One place per line, so that paths can be compared and clicked. */
export function Places({
  places,
  side,
  className,
}: {
  places: readonly Place[];
  side?: CodePlaceProps['side'];
  className?: string;
}) {
  if (places.length === 0) return null;
  return (
    <ul className={cn('space-y-0.5', className)}>
      {places.map((place, i) => (
        <li key={i}>
          <CodePlace place={place} side={side} />
        </li>
      ))}
    </ul>
  );
}

/** A sentence that limits what the result above it says. */
export const Note = ({ children, className }: { children: ReactNode; className?: string }) => (
  <p className={cn('max-w-[68ch] text-[0.8125rem] leading-5 text-ink-muted', className)}>
    {children}
  </p>
);

/** Closed until somebody wants it. The browser's own element, so that "find in page" opens it. */
export function Disclosure({ label, children }: { label: string; children: ReactNode }) {
  return (
    <details className="group/more">
      <summary className="inline-flex cursor-pointer list-none items-center gap-1.5 rounded-sm text-[0.8125rem] font-medium text-ink-3 hover:text-ink [&::-webkit-details-marker]:hidden">
        <ChevronRight
          aria-hidden
          className="size-3.5 text-ink-muted transition-transform duration-150 group-open/more:rotate-90"
        />
        {label}
      </summary>
      <div className="mt-2">{children}</div>
    </details>
  );
}
