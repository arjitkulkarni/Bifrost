import { cn } from '@/lib/cn';
import { CopyButton } from './CopyButton';

export interface CodeProps {
  children: string;
  /** A scrolling block instead of inline code. */
  block?: boolean;
  /** Add a copy button to a block and name what it copies, e.g. "command". */
  copy?: string;
  /** Break anywhere, for long paths and hashes in narrow places. */
  wrap?: boolean;
  className?: string;
}

/** Real code, ids, SHAs and paths only. */
export function Code({ children, block = false, copy, wrap = false, className }: CodeProps) {
  if (!block) {
    return (
      <code
        className={cn(
          'rounded bg-surface-3 px-1.5 py-0.5 font-mono text-[0.8125em] text-ink-2',
          wrap ? 'break-all' : 'whitespace-nowrap',
          className,
        )}
      >
        {children}
      </code>
    );
  }
  return (
    <div className={cn('relative rounded-md border border-line bg-surface-2', className)}>
      <pre
        tabIndex={0}
        className={cn(
          'overflow-x-auto p-3 font-mono text-[0.8125rem] leading-6 text-ink-2 -outline-offset-2',
          copy && 'pr-12',
          wrap && 'break-all whitespace-pre-wrap',
        )}
      >
        {children}
      </pre>
      {copy && (
        <CopyButton
          value={children}
          what={copy}
          className="absolute top-1.5 right-1.5 bg-surface-2"
        />
      )}
    </div>
  );
}
