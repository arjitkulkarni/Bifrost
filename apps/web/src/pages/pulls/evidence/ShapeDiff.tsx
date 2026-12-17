import { useState, type ReactNode } from 'react';
import { UnfoldVertical } from 'lucide-react';
import { cn } from '@/lib/cn';
import { pluralize } from '@/lib/format';
import { foldLines, type LineChange, type ShapeLine } from './shape';

const LOOK: Record<LineChange, { mark: string; tone: string; spoken: string }> = {
  same: { mark: '', tone: 'text-ink-3', spoken: '' },
  removed: { mark: '−', tone: 'bg-danger-tint text-danger-fg', spoken: 'Removed: ' },
  added: { mark: '+', tone: 'bg-success-tint text-success-fg', spoken: 'Added: ' },
  missing: { mark: '?', tone: 'hatch text-danger-fg', spoken: 'Not in the response: ' },
};

/** "[] | null" says it to a developer. This says it to everybody. */
const CONTAINER: Record<string, string> = {
  '': 'object',
  '[]': 'list of objects',
  ' | null': 'object or null',
  '[] | null': 'list of objects or null',
};

/** A response of this many fields is quicker to read whole than to unfold. */
const SHORT = 9;

export interface ShapeDiffProps {
  lines: readonly ShapeLine[];
  label: string;
  /** What to say next to a field: who reads it, or what it may have been called before. */
  noteFor?: (line: ShapeLine) => ReactNode;
}

/** The fields of a response, one per line, with what a change takes away and what it adds. */
export function ShapeDiff({ lines, label, noteFor }: ShapeDiffProps) {
  return (
    <ul
      aria-label={label}
      className="overflow-hidden rounded-md border border-line py-1 font-mono text-[0.8125rem] leading-5"
    >
      {foldLines(lines, lines.length > SHORT ? undefined : SHORT).map((group, i) =>
        group.folded ? (
          <Folded key={i} lines={group.lines} noteFor={noteFor} />
        ) : (
          group.lines.map((line) => (
            <Line key={line.path + line.change} line={line} note={noteFor?.(line)} />
          ))
        ),
      )}
    </ul>
  );
}

function Folded({ lines, noteFor }: Pick<ShapeDiffProps, 'lines' | 'noteFor'>) {
  const [open, setOpen] = useState(false);
  if (open) return lines.map((line) => <Line key={line.path} line={line} note={noteFor?.(line)} />);
  return (
    <li>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="flex w-full items-center gap-2 px-3 py-1.5 text-left font-sans text-ink-muted -outline-offset-2 hover:bg-surface-2 hover:text-ink-2"
      >
        <UnfoldVertical aria-hidden className="size-3.5 shrink-0" />
        Show {pluralize(lines.length, 'unchanged field')}
      </button>
    </li>
  );
}

function Line({ line, note }: { line: ShapeLine; note: ReactNode }) {
  const { mark, tone, spoken } = LOOK[line.change];
  return (
    <li className={cn('flex flex-wrap items-baseline justify-between gap-x-6 px-3 py-1', tone)}>
      <span className="flex min-w-0 gap-2.5">
        <span aria-hidden className="w-2 shrink-0 select-none">
          {mark}
        </span>
        <span
          className="min-w-0 [overflow-wrap:anywhere]"
          style={{ paddingInlineStart: `${line.depth * 1.125}rem` }}
        >
          <span className="sr-only">{spoken}</span>
          <span className={cn(line.change !== 'same' && 'font-semibold')}>
            {line.name}
            {line.optional && '?'}
          </span>
          {line.isParent ? (
            <span className="ml-2 font-sans text-xs opacity-80">
              {CONTAINER[line.type] ?? `{ … }${line.type}`}
            </span>
          ) : (
            line.type && `: ${line.type}`
          )}
        </span>
      </span>
      {note && <span className="pl-4.5 font-sans text-xs leading-5 sm:pl-0">{note}</span>}
    </li>
  );
}
