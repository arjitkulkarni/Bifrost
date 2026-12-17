import type { ComponentPropsWithRef, ReactNode } from 'react';
import { cn } from '@/lib/cn';

export interface ChoiceProps extends Omit<ComponentPropsWithRef<'input'>, 'type' | 'title'> {
  title: ReactNode;
  /** What choosing it means, or why it cannot be chosen. */
  children?: ReactNode;
}

/** One row of a list in which exactly one thing can be chosen. The whole row is the target. */
export function Choice({ title, children, disabled = false, ...input }: ChoiceProps) {
  return (
    <label
      className={cn(
        'flex gap-3 px-4 py-3 transition-colors duration-150 has-checked:bg-accent-dim sm:px-5',
        'has-focus-visible:outline-2 has-focus-visible:-outline-offset-2 has-focus-visible:outline-accent',
        disabled ? 'cursor-not-allowed' : 'cursor-pointer not-has-checked:hover:bg-surface-2',
      )}
    >
      <input
        type="radio"
        disabled={disabled}
        className="mt-0.5 size-4 shrink-0 accent-(--bf-accent) outline-none"
        {...input}
      />
      <span className="min-w-0 flex-1 text-sm [overflow-wrap:anywhere]">
        <span className={cn('block font-medium', disabled ? 'text-ink-muted' : 'text-ink')}>
          {title}
        </span>
        {children && (
          <span className="mt-0.5 block text-[0.8125rem] leading-5 text-ink-muted">{children}</span>
        )}
      </span>
    </label>
  );
}
