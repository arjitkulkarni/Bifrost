import { memo, useEffect } from 'react';
import { Bot, KeyRound, ListFilter, UserRound, Webhook, X, type LucideIcon } from 'lucide-react';
import type { AuditLogDTO } from '@bifrost/shared';
import {
  Button,
  EmptyState,
  ErrorState,
  Pagination,
  Panel,
  SearchInput,
  Select,
  Skeleton,
  Table,
  TBody,
  TD,
  TH,
  THead,
  TR,
} from '@/components/ui';
import { AUDIT_ACTIONS, AUDIT_TARGET_TYPES, useAuditLog, useIsLive } from '@/data/hooks';
import { cn } from '@/lib/cn';
import { formatDateTime, formatRelativeTime } from '@/lib/format';
import type { EntryState } from './chain';
import { describeEntry } from './describe';
import { ENTRY_LOOK } from './entryState';
import {
  ACTION_LABEL,
  ACTOR_KIND,
  actorName,
  LIVE_ACTIONS,
  LIVE_TARGET_TYPES,
  TARGET_LABEL,
  wordsOf,
} from './labels';
import type { useAuditFilters } from './useAuditFilters';

const PAGE_SIZE = 15;
/** The API refuses a longer search. */
const MAX_SEARCH = 100;

/** A value from the address that is not in the list stays visible, because it does filter. */
function optionsOf(
  values: readonly string[],
  labels: Record<string, string>,
  all: string,
  selected: string,
) {
  const listed = selected && !values.includes(selected) ? [...values, selected] : values;
  return [
    { value: '', label: all },
    ...listed
      .map((value) => ({ value, label: labels[value] ?? wordsOf(value) }))
      .sort((a, b) => a.label.localeCompare(b.label)),
  ];
}

const ACTOR_ICON: Record<AuditLogDTO['actor']['type'], LucideIcon> = {
  user: UserRound,
  system: Bot,
  api_key: KeyRound,
  webhook: Webhook,
};

export interface AuditLogTableProps {
  filters: ReturnType<typeof useAuditFilters>;
  stateOf: (seq: number) => EntryState;
  selected: number;
  onSelect: (seq: number) => void;
}

/** The log for reading: newest first, filterable, every row opening its block in the chain. */
export const AuditLogTable = memo(function AuditLogTable({
  filters: { values, update, search, setSearch, reset },
  stateOf,
  selected,
  onSelect,
}: AuditLogTableProps) {
  const isLive = useIsLive();
  const log = useAuditLog({
    q: values.q,
    action: values.action,
    targetType: values.type,
    targetId: values.target,
    page: values.page,
    pageSize: PAGE_SIZE,
  });
  const filtered = Boolean(values.q || values.action || values.type || values.target);

  // An old link, or a log that a filter has made shorter. The API then answers with no rows.
  const lastPage = log.data && !log.isPlaceholderData ? log.data.totalPages : null;
  useEffect(() => {
    if (lastPage !== null && values.page > lastPage) update({ page: lastPage });
  }, [lastPage, values.page, update]);

  return (
    <Panel
      title="The log"
      description="Newest first. Choose a row to see its block and its hash."
      padded={false}
      className="mt-8"
    >
      <div className="grid gap-3 border-b border-line px-4 py-3 sm:grid-cols-[minmax(0,1fr)_13rem_11rem] sm:px-5">
        <SearchInput
          label="Search the log"
          placeholder="Search by person, number or word"
          size="sm"
          maxLength={MAX_SEARCH}
          value={search}
          onValueChange={setSearch}
        />
        <Select
          aria-label="Filter by action"
          size="sm"
          options={optionsOf(
            isLive ? LIVE_ACTIONS : AUDIT_ACTIONS,
            ACTION_LABEL,
            'Every action',
            values.action,
          )}
          value={values.action}
          onValueChange={(action) => update({ action })}
        />
        <Select
          aria-label="Filter by what was affected"
          size="sm"
          options={optionsOf(
            isLive ? LIVE_TARGET_TYPES : AUDIT_TARGET_TYPES,
            TARGET_LABEL,
            'Everything',
            values.type,
          )}
          value={values.type}
          // Entries about one thing are all about the same kind of thing.
          onValueChange={(type) => update({ type, target: '' })}
        />
        {values.target && (
          <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[0.8125rem] text-ink-muted sm:col-span-3">
            Only entries about one thing, the one whose entry you opened.
            <Button
              size="sm"
              variant="ghost"
              icon={<X aria-hidden />}
              onClick={() => update({ target: '', type: '' })}
            >
              Show everything
            </Button>
          </p>
        )}
      </div>

      {log.isError ? (
        <ErrorState
          title="Could not load the log"
          error={log.error}
          onRetry={() => void log.refetch()}
        />
      ) : !log.data ? (
        <div aria-busy className="space-y-5 p-5">
          {Array.from({ length: 8 }, (_, i) => (
            <Skeleton key={i} className="h-8" />
          ))}
        </div>
      ) : log.data.total === 0 ? (
        <EmptyState
          icon={<ListFilter aria-hidden />}
          title="No entries match these filters"
          description="Try fewer words, or show every action."
          action={filtered && <Button onClick={() => reset()}>Clear filters</Button>}
        />
      ) : (
        <div
          className={cn('transition-opacity duration-150', log.isPlaceholderData && 'opacity-60')}
        >
          <Table label="Audit log entries">
            <THead>
              <TR>
                <TH className="w-0">Entry</TH>
                <TH>What happened</TH>
                <TH className="hidden md:table-cell">Who</TH>
                <TH className="hidden md:table-cell">When</TH>
                <TH className="w-0">Hash</TH>
              </TR>
            </THead>
            <TBody>
              {log.data.items.map((entry) => (
                <LogRow
                  key={entry.id}
                  entry={entry}
                  isLive={isLive}
                  state={stateOf(entry.seq)}
                  selected={entry.seq === selected}
                  onSelect={onSelect}
                />
              ))}
            </TBody>
          </Table>
          <Pagination
            className="border-t border-line px-4 py-3 sm:px-5"
            page={log.data.page}
            pageSize={log.data.pageSize}
            total={log.data.total}
            onPageChange={(page) => update({ page })}
            noun={log.data.total === 1 ? 'entry' : 'entries'}
          />
        </div>
      )}
    </Panel>
  );
});

interface LogRowProps {
  entry: AuditLogDTO;
  isLive: boolean;
  state: EntryState;
  selected: boolean;
  onSelect: (seq: number) => void;
}

function LogRow({ entry, isLive, state, selected, onSelect }: LogRowProps) {
  const { title, detail } = describeEntry(entry, isLive);
  const look = ENTRY_LOOK[state];
  const ActorIcon = ACTOR_ICON[entry.actor.type] ?? UserRound;
  const name = actorName(entry.actor);
  const kind = ACTOR_KIND[entry.actor.type];
  return (
    // The whole row can be clicked. The button in it is the way for the keyboard, and its click
    // arrives here as well.
    <TR
      interactive
      selected={selected}
      onClick={() => onSelect(entry.seq)}
      className="cursor-pointer"
    >
      <TD className="nums font-mono text-[0.8125rem] text-ink-muted">{entry.seq}</TD>
      <TD className="min-w-52">
        <button
          type="button"
          aria-current={selected || undefined}
          className="text-left font-medium text-ink [overflow-wrap:anywhere] underline-offset-4 hover:underline"
        >
          {title}
        </button>
        {detail && (
          <p className="max-w-[72ch] text-[0.8125rem] text-ink-muted [overflow-wrap:anywhere]">
            {detail}
          </p>
        )}
        <p className="text-[0.8125rem] text-ink-muted md:hidden">
          {name}, {formatRelativeTime(entry.createdAt)}
        </p>
      </TD>
      <TD className="hidden md:table-cell">
        <span className="flex items-center gap-2">
          <ActorIcon aria-hidden className="size-4 shrink-0 text-ink-muted" />
          <span className="max-w-44 truncate" title={name}>
            {name}
          </span>
          {kind && <span className="sr-only">({kind})</span>}
        </span>
      </TD>
      <TD className="hidden whitespace-nowrap text-ink-muted md:table-cell">
        <time dateTime={entry.createdAt} title={formatDateTime(entry.createdAt)}>
          {formatRelativeTime(entry.createdAt)}
        </time>
      </TD>
      <TD className="whitespace-nowrap">
        <span className={cn('flex items-center gap-1.5 text-[0.8125rem]', look.text)}>
          <look.icon aria-hidden className="size-4 shrink-0" />
          <span className="max-sm:sr-only">{look.label}</span>
        </span>
      </TD>
    </TR>
  );
}
