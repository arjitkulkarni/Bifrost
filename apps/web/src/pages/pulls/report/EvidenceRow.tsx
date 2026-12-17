import { ChevronRight } from 'lucide-react';
import type { EvidenceRecordDTO, PlannedCheck } from '@bifrost/shared';
import { Badge, StatusBadge } from '@/components/ui';
import type { PullRequestReport } from '@/data/types';
import { cn } from '@/lib/cn';
import { formatDuration } from '@/lib/format';
import { EvidenceDetail } from '../evidence/EvidenceDetail';
import { isMissing } from './verdict';

export interface EvidenceRowProps {
  record: EvidenceRecordDTO;
  report: PullRequestReport;
  open: boolean;
  onToggle: () => void;
}

/** One piece of evidence: the result in one line, everything behind it when opened. */
export function EvidenceRow({ record, report, open, onToggle }: EvidenceRowProps) {
  const overridden = report.overriddenEvidenceIds.includes(record.evidenceId);
  const panelId = `evidence-${record.evidenceId}`;
  return (
    <li
      data-evidence={record.evidenceId}
      className="scroll-mt-20 overflow-hidden first:rounded-t-lg last:rounded-b-lg"
    >
      <h3 className="text-base font-normal">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={open ? panelId : undefined}
          onClick={onToggle}
          className={cn(
            'flex w-full items-start gap-x-4 px-4 py-3.5 text-left -outline-offset-2 transition-colors duration-150 hover:bg-surface-2 sm:px-5',
            isMissing(record.status) && 'hatch',
          )}
        >
          <span className="flex min-w-0 flex-1 flex-col gap-x-4 gap-y-2 sm:flex-row">
            {/* One width for every badge, so titles line up from row to row. */}
            <span className="shrink-0 sm:w-24 sm:pt-0.5">
              <StatusBadge status={record.status} />
            </span>
            <span className="min-w-0">
              <span className="block text-[0.9375rem] leading-6 font-medium text-ink">
                {record.title}
              </span>
              <span className="mt-0.5 flex flex-wrap gap-x-3 gap-y-0.5 text-[0.8125rem] leading-5 text-ink-muted">
                <span className="font-mono">{record.evidenceId}</span>
                <span>{record.checkName}</span>
                <span>{record.required ? 'Required' : 'Optional'}</span>
                {record.durationMs !== undefined && (
                  <span className="nums">{formatDuration(record.durationMs)}</span>
                )}
                {overridden && <span className="font-medium text-warning-fg">Set by hand</span>}
              </span>
            </span>
          </span>
          <ChevronRight
            aria-hidden
            className={cn(
              'mt-1 size-4 shrink-0 text-ink-muted transition-transform duration-150',
              open && 'rotate-90',
            )}
          />
        </button>
      </h3>
      {open && (
        <div
          id={panelId}
          className="animate-fade-in px-4 pt-2 pb-7 sm:px-5 sm:pl-[calc(6rem+2.25rem)]"
        >
          <EvidenceDetail record={record} report={report} />
        </div>
      )}
    </li>
  );
}

/** A planned check that has not answered yet: what it is and why it was chosen. */
export function WaitingRow({ check }: { check: PlannedCheck }) {
  return (
    <li className="hatch flex flex-col gap-x-4 gap-y-2 px-4 py-3.5 first:rounded-t-lg last:rounded-b-lg sm:flex-row sm:px-5">
      <span className="shrink-0 sm:w-24 sm:pt-0.5">
        <Badge dashed>Waiting</Badge>
      </span>
      <span className="min-w-0">
        <span className="block text-[0.9375rem] leading-6 font-medium text-ink">{check.name}</span>
        <span className="mt-0.5 flex flex-wrap gap-x-3 gap-y-0.5 text-[0.8125rem] leading-5 text-ink-muted">
          <span>{check.required ? 'Required' : 'Optional'}</span>
          <span>{check.reason}</span>
        </span>
      </span>
    </li>
  );
}
