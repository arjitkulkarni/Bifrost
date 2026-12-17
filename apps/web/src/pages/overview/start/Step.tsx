import type { ReactNode } from 'react';
import { Check } from 'lucide-react';
import { Spinner } from '@/components/ui';
import { cn } from '@/lib/cn';

export interface StepProps {
  number: number;
  title: string;
  state: 'done' | 'current' | 'later';
  /** Work that goes on in this step right now. It takes the place of the children. */
  doing?: string | null;
  /** This step goes on by itself, and its result says how far it is. */
  busy?: boolean;
  /** What this step has led to so far. */
  result?: ReactNode;
  /** What it is about and how to do it. Left out once it is done. */
  children?: ReactNode;
}

/** One of the steps to the first decision. Its place in the list never changes, only its state. */
export function Step({ number, title, state, doing, busy, result, children }: StepProps) {
  const works = Boolean(doing || busy);
  const done = state === 'done';
  const current = state === 'current';
  return (
    <li
      aria-current={current ? 'step' : undefined}
      className={cn('flex gap-3 px-4 py-4 sm:px-5', state === 'later' && 'bg-surface-2')}
    >
      <span
        aria-hidden
        className={cn(
          'nums mt-px grid size-6 shrink-0 place-items-center rounded-full border text-[0.8125rem] leading-none font-semibold',
          done && 'border-transparent bg-success-tint text-success-fg',
          current && !works && 'border-transparent bg-(--ui-accent-solid) text-on-accent',
          current && works && 'border-transparent text-accent-fg',
          state === 'later' && 'border-(--ui-control-line) text-ink-muted',
        )}
      >
        {done ? (
          <Check className="size-3.5 stroke-[2.5]" />
        ) : works ? (
          <Spinner className="size-5" />
        ) : (
          number
        )}
      </span>
      <div className="min-w-0 flex-1">
        <h2
          className={cn(
            'text-base leading-6',
            current ? 'font-semibold text-ink' : 'font-medium',
            state === 'later' && 'text-ink-3',
          )}
        >
          {title}
          {done && <span className="sr-only">, done</span>}
        </h2>
        <p role="status" className={cn(doing && 'mt-1 text-sm leading-6 text-ink-3')}>
          {doing}
        </p>
        {result && <div className="mt-1.5 text-sm leading-6 text-ink-3">{result}</div>}
        {!done && !doing && children && (
          <div className="mt-1.5 text-sm leading-6 text-ink-4">{children}</div>
        )}
      </div>
    </li>
  );
}
