import { cn } from '@/lib/cn';

export interface HashDigitsProps {
  value: string;
  /** Digits that differ from this hash are marked. */
  against?: string;
  className?: string;
}

const GROUPS = [0, 1, 2, 3, 4, 5, 6, 7];

/** A SHA-256 in eight groups of eight digits, so two of them can be compared by eye. */
export function HashDigits({ value, against, className }: HashDigitsProps) {
  return (
    <div className={cn('font-mono text-[0.8125rem] leading-6', className)}>
      <span className="sr-only">{value}</span>
      <div aria-hidden className="grid w-fit grid-cols-4 gap-x-2.5 select-all sm:grid-cols-8">
        {GROUPS.map((group) => (
          <span key={group}>
            {[...value.slice(group * 8, group * 8 + 8)].map((digit, i) => {
              const differs = against !== undefined && against[group * 8 + i] !== digit;
              return (
                <span key={i} className={differs ? 'font-medium text-danger-fg' : undefined}>
                  {digit}
                </span>
              );
            })}
          </span>
        ))}
      </div>
    </div>
  );
}

export const countDifferences = (a: string, b: string) =>
  [...a].filter((digit, i) => digit !== b[i]).length;
