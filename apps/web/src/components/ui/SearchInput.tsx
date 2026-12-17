import { useRef, type ComponentPropsWithRef } from 'react';
import { Search, X } from 'lucide-react';
import { cn } from '@/lib/cn';
import { CONTROL_CLASS } from './Input';

type NativeProps = Omit<
  ComponentPropsWithRef<'input'>,
  'value' | 'onChange' | 'type' | 'size' | 'ref'
>;

export interface SearchInputProps extends NativeProps {
  /** Accessible name, e.g. "Search pull requests". Also the placeholder unless one is given. */
  label: string;
  value: string;
  onValueChange: (value: string) => void;
  size?: 'sm' | 'md';
}

export function SearchInput({
  label,
  value,
  onValueChange,
  size = 'md',
  placeholder,
  className,
  onKeyDown,
  ...props
}: SearchInputProps) {
  const ref = useRef<HTMLInputElement>(null);
  const clear = () => {
    onValueChange('');
    ref.current?.focus();
  };
  return (
    <div role="search" className={cn('relative w-full', className)}>
      <Search
        aria-hidden
        className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-muted"
      />
      <input
        ref={ref}
        type="text"
        inputMode="search"
        autoComplete="off"
        spellCheck={false}
        aria-label={label}
        placeholder={placeholder ?? label}
        value={value}
        onChange={(e) => onValueChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && value) {
            e.stopPropagation();
            clear();
          }
          onKeyDown?.(e);
        }}
        className={cn(
          CONTROL_CLASS,
          'pr-9 pl-9',
          size === 'sm' ? 'h-8 sm:text-[0.8125rem]' : 'h-10',
        )}
        {...props}
      />
      {value && (
        <button
          type="button"
          onClick={clear}
          aria-label="Clear search"
          className="absolute top-1/2 right-1.5 grid size-7 -translate-y-1/2 place-items-center rounded text-ink-muted hover:text-ink"
        >
          <X aria-hidden className="size-3.5" />
        </button>
      )}
    </div>
  );
}
