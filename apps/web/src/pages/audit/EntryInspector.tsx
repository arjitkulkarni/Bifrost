import { memo } from 'react';
import { Unlink } from 'lucide-react';
import type { AuditLogDTO } from '@bifrost/shared';
import { EmptyState, ErrorState, Skeleton } from '@/components/ui';
import { useAuditEntry } from '@/data/hooks';
import { formatNumber } from '@/lib/format';
import { Calculation } from './Calculation';
import { contentOf, type EntryState } from './chain';
import { EntryFacts } from './EntryFacts';

export interface EntryInspectorProps {
  organizationId: string;
  entry: AuditLogDTO;
  state: EntryState;
  /** The entry as it was before the tamper demonstration changed it, if it is this one. */
  original: AuditLogDTO | null;
  onShowRelated: (entry: AuditLogDTO) => void;
}

/** One entry: what it says, and the calculation that ties it to the entry before. */
export const EntryInspector = memo(function EntryInspector({
  organizationId,
  entry,
  state,
  original,
  onShowRelated,
}: EntryInspectorProps) {
  const content = contentOf(organizationId, entry);
  return (
    <div className="grid gap-x-10 gap-y-8 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
      <EntryFacts entry={entry} onShowRelated={onShowRelated} />
      {/* A new key drops any edit when another entry is chosen or this one is altered. */}
      <Calculation key={`${entry.seq}:${content}`} {...{ entry, state, original, content }} />
    </div>
  );
});

/**
 * An entry that is not among the loaded ones: an old one from the log or from a link, or a number
 * that nothing was recorded under.
 */
export function DistantEntry({
  seq,
  first,
  last,
  ...props
}: Pick<EntryInspectorProps, 'organizationId' | 'onShowRelated'> & {
  seq: number;
  /** The loaded part of the chain. */
  first: number;
  last: number;
}) {
  const entry = useAuditEntry(seq);
  if (entry.isError) {
    return (
      <ErrorState
        title={`Could not load entry ${formatNumber(seq)}`}
        error={entry.error}
        onRetry={() => void entry.refetch()}
      />
    );
  }
  if (entry.data === undefined) {
    return (
      <div aria-busy className="grid gap-10 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
        <Skeleton lines={6} />
        <Skeleton className="h-72" />
      </div>
    );
  }
  if (entry.data === null) {
    const wasRemoved = seq < last;
    return (
      <EmptyState
        icon={<Unlink aria-hidden />}
        title={`There is no entry ${formatNumber(seq)}`}
        description={
          wasRemoved
            ? 'Every entry gets the next number, so one with this number was written and is missing now.'
            : `The latest one is entry ${formatNumber(last)}.`
        }
      />
    );
  }
  return (
    <>
      {seq < first && (
        <p className="mb-6 text-sm text-ink-muted">
          The chain above is drawn from entry {formatNumber(first)} on, so this entry is not in it.
          Its own hash can be calculated here, and the API checks the whole chain.
        </p>
      )}
      <EntryInspector entry={entry.data} state="unchecked" original={null} {...props} />
    </>
  );
}
