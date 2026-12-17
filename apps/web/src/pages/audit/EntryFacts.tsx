import type { ReactNode } from 'react';
import { ArrowUpRight, ListFilter } from 'lucide-react';
import { Link } from 'react-router';
import type { AuditLogDTO } from '@bifrost/shared';
import { useIsLive, useProjectOfRepository } from '@/data/hooks';
import { formatDateTime, formatNumber } from '@/lib/format';
import { describeEntry, showValue, type Described } from './describe';
import { ACTOR_KIND, actorName, fieldLabel } from './labels';

/** Written by a person, so they are set as text and not as code. */
const PROSE: ReadonlySet<string> = new Set(['comment', 'message', 'name', 'reason']);

const ACTION_LINK =
  'inline-flex items-center gap-1 text-sm font-medium text-accent-fg underline-offset-4 hover:underline';

export interface EntryFactsProps {
  entry: AuditLogDTO;
  /** Filters the log by what this entry is about. */
  onShowRelated: (entry: AuditLogDTO) => void;
}

/** What one entry says, in words first and then field by field. */
export function EntryFacts({ entry, onShowRelated }: EntryFactsProps) {
  const described = describeEntry(entry, useIsLive());
  const { title, detail } = described;
  const kind = ACTOR_KIND[entry.actor.type];
  return (
    <section aria-label={`Entry ${entry.seq}`} className="min-w-0">
      <p className="nums text-sm text-ink-muted">Entry {formatNumber(entry.seq)}</p>
      <h2 className="mt-0.5 text-lg leading-7 font-semibold [overflow-wrap:anywhere]">{title}</h2>
      {detail && <p className="text-sm text-ink-4 [overflow-wrap:anywhere]">{detail}</p>}
      <dl className="mt-4 grid grid-cols-[auto_minmax(0,1fr)] gap-x-6 gap-y-2 text-sm">
        <Fact name="When">{formatDateTime(entry.createdAt)}</Fact>
        <Fact name="Who">
          <span className="[overflow-wrap:anywhere]">{actorName(entry.actor)}</span>
          {kind && ` (${kind})`}
        </Fact>
        {entry.ip && (
          <Fact name="Address">
            <Value>{entry.ip}</Value>
          </Fact>
        )}
        <Fact name="Event">
          <Value>{entry.action}</Value>
        </Fact>
        {Object.entries(entry.metadata).map(([key, value]) => (
          <Fact key={key} name={fieldLabel(key)}>
            {PROSE.has(key) ? (
              <span className="[overflow-wrap:anywhere]">{showValue(value)}</span>
            ) : (
              <Value>{showValue(value)}</Value>
            )}
          </Fact>
        ))}
      </dl>
      <div className="mt-4 flex flex-wrap gap-x-5 gap-y-2">
        <EntryLink {...described} />
        {entry.target.id && (
          <button type="button" onClick={() => onShowRelated(entry)} className={ACTION_LINK}>
            <ListFilter aria-hidden className="size-3.5" />
            Every entry about the same thing
          </button>
        )}
      </div>
    </section>
  );
}

const Fact = ({ name, children }: { name: string; children: ReactNode }) => (
  <>
    <dt className="text-ink-muted">{name}</dt>
    <dd className="min-w-0 text-ink-2">{children}</dd>
  </>
);

const Value = ({ children }: { children: ReactNode }) => (
  <code className="text-[0.8125rem] [overflow-wrap:anywhere]">{children}</code>
);

function EntryLink({ link, place }: Pick<Described, 'link' | 'place'>) {
  const project = useProjectOfRepository(place?.repository ?? null);
  const target =
    link ??
    (place && project.data
      ? { to: `/app/projects/${project.data}?tab=${place.tab}`, label: place.label }
      : null);
  if (target) {
    return (
      <Link to={target.to} className={ACTION_LINK}>
        {target.label}
        <ArrowUpRight aria-hidden className="size-3.5" />
      </Link>
    );
  }
  return place && project.data === null ? (
    <p className="text-sm text-ink-muted">This repository is not connected any more.</p>
  ) : null;
}
