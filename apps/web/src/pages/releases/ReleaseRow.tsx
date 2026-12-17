import { ExternalLink, Rocket } from 'lucide-react';
import { Link } from 'react-router';
import type { DeploymentDTO, ReleaseDTO } from '@bifrost/shared';
import { Button, CopyButton, DecisionBadge } from '@/components/ui';
import { cn } from '@/lib/cn';
import { formatDate, formatDateTime, formatRelativeTime, pluralize, shortSha } from '@/lib/format';
import { OUTCOME_LOOK, OutcomeBadge } from './outcomes';

const MARK: Record<ReleaseDTO['outcome'], string> = {
  pending: 'border-dashed border-ink-muted text-ink-muted',
  healthy: 'border-success-strong text-success-fg',
  degraded: 'border-warning text-warning-fg',
  incident: 'border-danger-fg bg-danger-fg text-surface',
  rolled_back: 'border-danger-fg bg-danger-fg text-surface',
};

const DEPLOYED: Record<DeploymentDTO['state'], string> = {
  success: 'deployed',
  inactive: 'replaced by another version',
  pending: 'deploying',
  failure: 'failed to deploy',
  error: 'failed to deploy',
};

/** How the release was allowed through, when that is not the ordinary way. */
function exception(r: ReleaseDTO): string | null {
  if (!r.approvedForRelease) return 'Merged without the approvals it needed';
  if (r.decisionAtMerge === 'BLOCKED' || r.decisionAtMerge === 'INCOMPLETE')
    return 'Merged with an override';
  return null;
}

interface ReleaseRowProps {
  release: ReleaseDTO;
  onRecord: (release: ReleaseDTO) => void;
}

export function ReleaseRow({ release: r, onRecord }: ReleaseRowProps) {
  const Icon = OUTCOME_LOOK[r.outcome].icon;
  const waiting = r.outcome === 'pending';
  const note = exception(r);
  const date = formatDate(r.mergedAt);
  // After a week the relative time is the date again.
  const age = formatRelativeTime(r.mergedAt);
  return (
    <li className="group relative grid grid-cols-[1.5rem_minmax(0,1fr)] gap-x-4 pb-8 last:pb-2 md:max-xl:grid-cols-[1.5rem_minmax(0,1fr)_14rem] xl:grid-cols-[5.5rem_1.5rem_minmax(0,1fr)_12.5rem_14rem] xl:gap-x-5">
      <time
        dateTime={r.mergedAt}
        title={`Merged ${formatDateTime(r.mergedAt)}`}
        className="max-xl:col-start-2 max-xl:mb-1 max-xl:flex max-xl:gap-2 max-xl:text-[0.8125rem] xl:pt-0.5 xl:text-right"
      >
        <span className="block text-sm font-medium text-ink-2">{date}</span>
        {age !== date && <span className="block text-[0.8125rem] text-ink-muted">{age}</span>}
      </time>
      {/* The thread that joins the releases, with the outcome as the bead. */}
      <span
        aria-hidden
        className="relative col-start-1 row-start-1 row-end-5 flex justify-center before:absolute before:top-7 before:-bottom-7 before:w-px before:bg-line group-last:before:hidden xl:col-start-2 xl:row-end-2"
      >
        <span
          className={cn(
            'relative grid size-6 place-items-center rounded-full border bg-canvas',
            MARK[r.outcome],
          )}
        >
          <Icon className="size-3.5" />
        </span>
      </span>

      <div className="min-w-0 max-xl:col-start-2">
        <h3 className="text-[0.9375rem] leading-6 font-medium">
          <Link
            to={`/app/pull-requests/${r.pullRequestId}`}
            className="underline-offset-4 hover:text-accent-fg hover:underline"
          >
            {r.title}
          </Link>
        </h3>
        <p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[0.8125rem] leading-6 text-ink-muted">
          <span>
            {r.repoFullName} #{r.prNumber}
          </span>
          <span className="inline-flex items-center">
            <span className="font-mono text-xs">{shortSha(r.mergeSha)}</span>
            <CopyButton value={r.mergeSha} what="merge commit" />
          </span>
          {r.deployments.map((d) => (
            <span key={d.id} className="inline-flex items-center gap-1.5">
              <Rocket aria-hidden className="size-3.5" />
              {d.environment}: {DEPLOYED[d.state]}
            </span>
          ))}
        </p>
        {r.outcomeNote && (
          <p className="mt-2 max-w-[64ch] border-l-2 border-line pl-3 text-sm leading-6 text-ink-4">
            {r.outcomeNote}
          </p>
        )}
        {r.incidentUrl && (
          <a
            href={r.incidentUrl}
            target="_blank"
            rel="noreferrer"
            className="mt-2 inline-flex items-center gap-1.5 text-sm font-medium text-accent-fg underline-offset-4 hover:underline"
          >
            Incident
            <ExternalLink aria-hidden className="size-3.5" />
            <span className="sr-only">(opens in a new tab)</span>
          </a>
        )}
      </div>

      <div className="max-xl:col-start-2 max-xl:mt-3 max-xl:flex max-xl:flex-wrap max-xl:items-center max-xl:gap-x-3 max-xl:gap-y-1">
        <DecisionBadge decision={r.decisionAtMerge} />
        <p className="nums flex flex-wrap gap-x-3 text-[0.8125rem] leading-5 text-ink-muted xl:mt-1 xl:flex-col">
          {r.riskScoreAtMerge !== null && (
            <span>
              Score {r.riskScoreAtMerge}, {r.riskBandAtMerge} risk
            </span>
          )}
          <span className={cn(note && 'text-warning-fg')}>
            {note ?? pluralize(r.approvals, 'approval')}
          </span>
        </p>
      </div>

      <div className="max-md:col-start-2 max-md:mt-3 md:text-right md:max-xl:col-start-3 md:max-xl:row-span-3 md:max-xl:row-start-1">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 md:justify-end">
          <OutcomeBadge outcome={r.outcome} />
          <Button
            data-tour="record-outcome"
            size="sm"
            variant={waiting ? 'secondary' : 'ghost'}
            className={cn(!waiting && 'px-2')}
            onClick={() => onRecord(r)}
          >
            {waiting ? 'Record outcome' : 'Change'}
            <span className="sr-only">
              {' '}
              of {r.repoFullName} #{r.prNumber}
            </span>
          </Button>
        </div>
        {r.outcomeRecordedAt && (
          <p className="mt-1 text-[0.8125rem] text-ink-muted">
            Recorded {formatRelativeTime(r.outcomeRecordedAt)}
          </p>
        )}
      </div>
    </li>
  );
}
