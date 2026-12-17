import { useState, type ReactNode } from 'react';
import { Button } from '@/components/ui';
import { cn } from '@/lib/cn';
import { KindMark } from './kinds';
import type { Part } from './parts';
import type { GraphView } from './useGraphView';

export interface InspectorProps {
  view: GraphView;
  /** Pointer or focus is on a part in the list, so the map can ring it. */
  onPoint: (id: string | null) => void;
  /** Address of the file of a part at the commit that was read. Null when it has none. */
  hrefOf: (part: Part) => string | null;
}

interface PartRowProps {
  part: Part;
  onSelect: (id: string) => void;
  /** Pointer or focus is on the row, so the map can ring the part. */
  onPoint: (id: string | null) => void;
  /** Full name and path, for what a narrow column cuts off. */
  title?: string;
  className?: string;
  children: ReactNode;
}

/** One part in a list next to the map. */
export const PartRow = ({ part, onSelect, onPoint, title, className, children }: PartRowProps) => (
  <button
    type="button"
    className={cn(
      'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left transition-colors duration-150 hover:bg-surface-2 -outline-offset-2',
      className,
    )}
    title={title ?? [part.repoKeys.join(', '), part.title].filter(Boolean).join('\n')}
    onClick={() => onSelect(part.id)}
    onPointerEnter={() => onPoint(part.id)}
    onPointerLeave={() => onPoint(null)}
    onFocus={() => onPoint(part.id)}
    onBlur={() => onPoint(null)}
  >
    <KindMark kind={part.kind} />
    {children}
  </button>
);

const STEP = 100;

/**
 * The first hundred entries of a list and a button for more: thousands of rows would slow every
 * keystroke down. `key` starts again at the top when the list is another one.
 */
export function useSteps<T>(items: readonly T[], key: string) {
  const [shown, setShown] = useState({ key, count: STEP });
  const count = shown.key === key ? shown.count : STEP;
  const left = items.length - count;
  const more = left > 0 && (
    <Button size="sm" className="mx-2 mt-2" onClick={() => setShown({ key, count: count + STEP })}>
      Show {Math.min(STEP, left)} more of {left}
    </Button>
  );
  return [items.slice(0, count), more] as const;
}
