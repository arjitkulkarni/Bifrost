import type { ComponentPropsWithRef, ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';
import { cn } from '@/lib/cn';
import { useFieldControl } from './Field';

/** Shared look of text inputs, text areas and selects. 16px on phones stops iOS zooming in. */
export const CONTROL_CLASS =
  'block w-full rounded-md border border-(--ui-control-line) bg-surface px-3 text-base text-ink sm:text-sm ' +
  'transition-[border-color] duration-150 placeholder:text-ink-muted hover:border-(--ui-control-line-hover) ' +
  'focus-visible:border-accent focus-visible:outline-2 focus-visible:outline-offset-0 ' +
  'aria-invalid:border-danger-fg disabled:cursor-not-allowed disabled:bg-surface-2 disabled:opacity-60';

export interface InputProps extends ComponentPropsWithRef<'input'> {
  /** Element pinned inside the right edge, such as a show-password button. */
  trailing?: ReactNode;
}

export function Input({ className, trailing, ...props }: InputProps) {
  const control = useFieldControl(props);
  const input = (
    <input
      className={cn(CONTROL_CLASS, 'h-10 read-only:bg-surface-2', trailing && 'pr-11', className)}
      {...props}
      {...control}
    />
  );
  if (!trailing) return input;
  return (
    <div className="relative">
      {input}
      <div className="absolute inset-y-0 right-1 flex items-center">{trailing}</div>
    </div>
  );
}

export function Textarea({ className, rows = 4, ...props }: ComponentPropsWithRef<'textarea'>) {
  const control = useFieldControl(props);
  return (
    <textarea
      rows={rows}
      className={cn(CONTROL_CLASS, 'resize-y py-2 leading-6 read-only:bg-surface-2', className)}
      {...props}
      {...control}
    />
  );
}

export interface SelectOption<V extends string = string> {
  value: V;
  label: string;
  disabled?: boolean;
}

export interface SelectProps<V extends string = string> extends Omit<
  ComponentPropsWithRef<'select'>,
  'value' | 'onChange' | 'children' | 'size'
> {
  options: ReadonlyArray<SelectOption<V>>;
  value: V;
  onValueChange: (value: V) => void;
  size?: 'sm' | 'md';
  /** Required when the select is not inside a Field. */
  'aria-label'?: string;
}

/** A native select: full keyboard and phone support without shipping a listbox. */
export function Select<V extends string>({
  options,
  value,
  onValueChange,
  size = 'md',
  className,
  ...props
}: SelectProps<V>) {
  const control = useFieldControl(props);
  return (
    <div className={cn('relative w-full', className)}>
      <select
        {...props}
        {...control}
        value={value}
        onChange={(e) => onValueChange(e.target.value as V)}
        className={cn(
          CONTROL_CLASS,
          'ui-select cursor-pointer appearance-none truncate pr-9',
          size === 'sm' ? 'h-8 pl-2.5 sm:text-[0.8125rem]' : 'h-10',
        )}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value} disabled={option.disabled}>
            {option.label}
          </option>
        ))}
      </select>
      <ChevronDown
        aria-hidden
        className="pointer-events-none absolute top-1/2 right-2.5 size-4 -translate-y-1/2 text-ink-muted"
      />
    </div>
  );
}
