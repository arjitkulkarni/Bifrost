import { ArrowRight, X } from 'lucide-react';
import type { PullRequestReport } from '@/data/types';
import { Badge, DecisionBadge, IconButton, StatusBadge } from '@/components/ui';
import { cn } from '@/lib/cn';
import { Facts } from './Facts';
import { Cited, JumpLink, toEvidence, toTab } from './links';
import { decisionOf, inShort, mainReason, type CheckSlot } from './verdict';

/** Shown over the scene for the two things the hop list does not contain: checks and the gate. */
export function CheckCard({
  report,
  check,
  onClose,
  className,
}: {
  report: PullRequestReport;
  /** Null for the gate itself. */
  check: CheckSlot | null;
  onClose: () => void;
  className?: string;
}) {
  const deciding = report.progress !== null;
  const record = check?.record ?? null;
  const short = record && inShort(record);
  const planned = report.waiting.find((c) => c.checkId === check?.key);
  const title = check
    ? (record?.title ?? check.name)
    : deciding
      ? 'No decision until every check has reported'
      : mainReason(report).headline;
  return (
    <div
      role="status"
      className={cn(
        'z-10 animate-pop-in rounded-lg border border-line bg-surface p-4 pr-12 text-sm shadow-pop',
        className,
      )}
    >
      {record ? (
        <StatusBadge status={record.status} />
      ) : check || deciding ? (
        <Badge dashed>{check ? 'Waiting' : 'Checking'}</Badge>
      ) : (
        <DecisionBadge decision={decisionOf(report)} />
      )}
      <p className="mt-2 font-semibold [overflow-wrap:anywhere] text-ink">{title}</p>
      {short && short.facts.length > 0 ? (
        <Facts facts={short.facts} className="mt-2" />
      ) : (
        <p className="mt-1 [overflow-wrap:anywhere] text-ink-4">
          {short ? (
            <Cited evidence={report.evidence}>{short.detail ?? ''}</Cited>
          ) : (
            (planned?.reason ??
            'The gate to production follows the decision. It opens when no gate is closed and every required check has a result.')
          )}
        </p>
      )}
      <JumpLink
        to={record ? toEvidence(record.evidenceId) : toTab(check ? 'evidence' : 'risk')}
        jump={record ? record.evidenceId : check ? 'evidence' : 'risk'}
        className="mt-3 inline-flex items-center gap-1.5"
      >
        {record ? `Open evidence ${record.evidenceId}` : check ? 'See all checks' : 'See the gates'}
        <ArrowRight aria-hidden />
      </JumpLink>
      <IconButton label="Close" size="sm" className="absolute top-2 right-2" onClick={onClose}>
        <X aria-hidden />
      </IconButton>
    </div>
  );
}
