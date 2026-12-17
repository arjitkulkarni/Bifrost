import { useId, type ReactNode } from 'react';
import { cn } from '@/lib/cn';

export interface SegmentedOption<V extends string = string> {
  value: V;
  label: ReactNode;
  disabled?: boolean;
}

export interface SegmentedControlProps<V extends string = string> {
  /** Names the group for screen readers. */
  label: string;
  options: ReadonlyArray<SegmentedOption<V>>;
  value: V;
  onValueChange: (value: V) => void;
  size?: 'sm' | 'md';
  className?: string;
}

/** One choice out of a few, all visible. Native radio buttons, so arrow keys work for free. */
export function SegmentedControl<V extends string>({
  label,
  options,
  value,
  onValueChange,
  size = 'sm',
  className,
}: SegmentedControlProps<V>) {
  const name = useId();
  return (
    <fieldset
      className={cn(
        // A fieldset is never narrower than its content unless told so, which would widen the page.
        'inline-flex max-w-full min-w-0 overflow-x-auto rounded-md bg-surface-3 p-0.5',
        className,
      )}
    >
      <legend className="sr-only">{label}</legend>
      {options.map((option) => (
        <label
          key={option.value}
          className={cn(
            'relative inline-flex cursor-pointer items-center gap-1.5 rounded-[5px] px-3 font-medium whitespace-nowrap text-ink-muted transition-colors duration-150 select-none',
            'hover:text-ink has-checked:bg-surface has-checked:text-ink has-checked:shadow-[0_1px_2px_#1e3c7826]',
            'has-disabled:cursor-not-allowed has-disabled:opacity-45',
            'has-focus-visible:outline-2 has-focus-visible:outline-accent [&_svg]:size-3.5',
            size === 'sm' ? 'h-7 text-[0.8125rem]' : 'h-9 text-sm',
          )}
        >
          <input
            type="radio"
            name={name}
            value={option.value}
            checked={option.value === value}
            disabled={option.disabled}
            onChange={() => onValueChange(option.value)}
            className="absolute inset-0 cursor-[inherit] appearance-none outline-none"
          />
          {option.label}
        </label>
      ))}
    </fieldset>
  );
}
