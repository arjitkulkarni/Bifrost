import { useEffect, useRef, useState } from 'react';
import { FilterX } from 'lucide-react';
import { useSearchParams } from 'react-router';
import type { EvidenceCategory, EvidenceRecordDTO } from '@bifrost/shared';
import { Button, EmptyState, SegmentedControl, Select, useParamState } from '@/components/ui';
import type { PullRequestReport } from '@/data/types';
import { pluralize } from '@/lib/format';
import { CATEGORY_LABEL } from './crossing';
import { EvidenceRow, WaitingRow } from './EvidenceRow';
import { useJump } from './links';
import { isMissing, mainReason } from './verdict';

const FILTERS = ['all', 'problems', 'missing', 'passed'] as const;
type Filter = (typeof FILTERS)[number];
const FILTER_WORD: Record<Filter, string> = {
  all: 'All',
  problems: 'Problems',
  missing: 'No result',
  passed: 'Passed',
};

const matches = (e: EvidenceRecordDTO, filter: Filter) => {
  if (filter === 'problems') return e.status === 'failed' || e.status === 'warning';
  if (filter === 'missing') return isMissing(e.status) || e.status === 'skipped';
  return filter === 'all' || e.status === 'passed';
};

export function EvidenceTab({ report }: { report: PullRequestReport }) {
  const { evidence, waiting } = report;
  const categories = [...new Set([...evidence, ...waiting].map((e) => e.category))];
  const [filter, setFilter] = useParamState<Filter>('status', FILTERS, 'all');
  const [category, setCategory] = useParamState<'all' | EvidenceCategory>(
    'category',
    ['all', ...categories],
    'all',
  );
  const [linked, setLinked] = useParamState<string>('evidence', null, '');
  const [, setParams] = useSearchParams();
  const { target, key } = useJump();
  // Without a link, the evidence that decided is the one worth reading first.
  const [open, setOpen] = useState<ReadonlySet<string>>(
    () => new Set([linked || (mainReason(report).evidenceId ?? '')]),
  );

  const list = useRef<HTMLUListElement>(null);
  useEffect(() => {
    if (!target?.startsWith('E-')) return;
    setOpen((current) => new Set([...current, target]));
    const row = list.current?.querySelector<HTMLElement>(`[data-evidence="${target}"]`);
    row?.scrollIntoView({ block: 'start' });
    row?.querySelector('button')?.focus({ preventScroll: true });
  }, [target, key]);

  const toggle = (id: string) => {
    const next = new Set(open);
    if (!next.delete(id)) next.add(id);
    setOpen(next);
    setLinked(next.has(id) ? id : '');
  };
  const clear = () => setParams({ tab: 'evidence' }, { replace: true, preventScrollReset: true });

  const inCategory = (e: { category: EvidenceCategory }) =>
    category === 'all' || e.category === category;
  const shown = evidence.filter((e) => matches(e, filter) && inCategory(e));
  // A check that is still out has no result, whatever it is going to say.
  const out = filter === 'all' || filter === 'missing' ? waiting.filter(inCategory) : [];
  const count = (value: Filter) =>
    evidence.filter((e) => matches(e, value)).length +
    (value === 'all' || value === 'missing' ? waiting.length : 0);

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <SegmentedControl
          label="Filter by result"
          value={filter}
          onValueChange={setFilter}
          options={FILTERS.map((value) => ({
            value,
            label: (
              <>
                {FILTER_WORD[value]}
                <span className="nums font-normal text-ink-muted">{count(value)}</span>
              </>
            ),
          }))}
        />
        <Select
          aria-label="Filter by category"
          size="sm"
          className="w-44"
          value={category}
          onValueChange={setCategory}
          options={[
            { value: 'all', label: 'All categories' },
            ...categories.map((value) => ({ value, label: CATEGORY_LABEL[value] })),
          ]}
        />
        <p role="status" className="ml-auto text-sm text-ink-muted">
          {pluralize(shown.length, 'record')}
          {out.length > 0 && `, ${out.length} waiting`}
        </p>
      </div>
      {evidence.length + waiting.length === 0 ? (
        <EmptyState
          title="No evidence for this commit yet"
          description={
            report.progress
              ? 'The change is being read. Each check is listed here as soon as it is planned.'
              : 'Evidence comes from checks, and none has run for this commit.'
          }
        />
      ) : shown.length + out.length === 0 ? (
        <EmptyState
          title="No evidence matches these filters"
          description={
            filter === 'problems' ? 'No check reported a failure or a warning.' : undefined
          }
          action={
            <Button size="sm" icon={<FilterX aria-hidden />} onClick={clear}>
              Show all evidence
            </Button>
          }
        />
      ) : (
        <ul ref={list} className="divide-y divide-line rounded-lg border border-line bg-surface">
          {shown.map((e) => (
            <EvidenceRow
              key={e.evidenceId}
              record={e}
              report={report}
              open={open.has(e.evidenceId)}
              onToggle={() => toggle(e.evidenceId)}
            />
          ))}
          {out.map((check) => (
            <WaitingRow key={check.checkId} check={check} />
          ))}
        </ul>
      )}
    </div>
  );
}
