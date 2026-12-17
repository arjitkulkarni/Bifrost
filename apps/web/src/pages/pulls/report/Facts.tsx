import type { EvidenceFact } from '@/components/domain/evidenceFacts';
import { cn } from '@/lib/cn';

/** What a piece of evidence comes down to, as a short list instead of its paragraph. */
export function Facts({
  facts,
  className,
}: {
  facts: readonly EvidenceFact[];
  className?: string;
}) {
  return (
    <dl
      className={cn(
        'grid gap-x-5 text-sm leading-5 sm:grid-cols-[max-content_minmax(0,1fr)] sm:gap-y-1.5',
        'max-sm:[&>div:not(:first-child)>dt]:mt-2.5',
        className,
      )}
    >
      {facts.map(({ label, value, code }) => (
        <div key={label} className="contents">
          <dt className="text-ink-muted">{label}</dt>
          <dd
            className={cn(
              'min-w-0 [overflow-wrap:anywhere] text-ink-3',
              code && 'font-mono text-[0.8125rem]',
            )}
          >
            {value}
          </dd>
        </div>
      ))}
    </dl>
  );
}
