import { ArrowRight, CircleAlert, CircleDashed, Hourglass } from 'lucide-react';
import { Link } from 'react-router';
import { useHasRole } from '@/components/domain/permissions';
import { Button, DECISION_LOOK, Spinner } from '@/components/ui';
import type { PullRequestReport } from '@/data/types';
import { cn } from '@/lib/cn';
import { formatScore } from '@/lib/format';
import { DecisionPlate } from '../pulls/report/DecisionPlate';
import { Cited, EvidenceRef, ReportPath, reportPath, When } from '../pulls/report/links';
import { RerunButton, StepText } from '../pulls/report/NextStepBar';
import { failureOf, mainReason, tally } from '../pulls/report/verdict';
import { doorway, isWorthRunningAgain, stuckBecause } from './queue';

const ICON_TONE = {
  READY: 'text-success-fg',
  READY_WITH_WARNINGS: 'text-warning-fg',
  BLOCKED: 'text-danger-fg',
  INCOMPLETE: 'text-ink-muted',
} as const;

/** The state as an icon with its word for screen readers, for rows that have no room for both. */
export function DecisionMark({ report }: { report: PullRequestReport }) {
  const [icon, word] = markOf(report);
  return (
    <>
      <span aria-hidden className="mt-0.5 grid size-5 shrink-0 place-items-center">
        {icon}
      </span>
      <span className="sr-only">{word}: </span>
    </>
  );
}

function markOf(report: PullRequestReport) {
  const { risk, progress } = report;
  if (progress?.stalled)
    return [<Hourglass key="stalled" className="size-5 text-warning-fg" />, 'Waiting for too long'];
  if (progress)
    return [<Spinner key="running" className="size-5 text-accent-fg" />, 'Checks running'];
  if (risk) {
    const { icon: Icon, label } = DECISION_LOOK[risk.decision];
    return [<Icon key="decision" className={cn('size-5', ICON_TONE[risk.decision])} />, label];
  }
  return failureOf(report)
    ? [<CircleAlert key="failed" className="size-5 text-warning-fg" />, 'Analysis failed']
    : [<CircleDashed key="none" className="size-5 text-ink-muted" />, 'No decision'];
}

export interface QueueListProps {
  reports: readonly PullRequestReport[];
  openId: string;
  onOpen: (id: string) => void;
}

/** One entry is always open; the scene beside the list shows that one. */
export function QueueList({ reports, openId, onOpen }: QueueListProps) {
  return (
    <ol className="min-w-0 divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface">
      {reports.map((report) => {
        const { id, title, number, repoFullName, author, openedAt } = report.pullRequest;
        const open = id === openId;
        return (
          <li key={id}>
            <h3 className="text-base font-normal">
              <button
                type="button"
                aria-expanded={open}
                aria-controls={open ? `queue-${id}` : undefined}
                onClick={() => onOpen(id)}
                className={cn(
                  'flex w-full items-start gap-3 px-4 py-3.5 text-left -outline-offset-2 transition-colors duration-150 sm:px-5',
                  open ? 'cursor-default pb-2' : 'hover:bg-surface-2',
                )}
              >
                <DecisionMark report={report} />
                <span className="min-w-0 flex-1">
                  <span className="block leading-6 font-medium text-pretty [overflow-wrap:anywhere] text-ink">
                    {title}
                  </span>
                  <span className="mt-0.5 block text-sm text-wrap [overflow-wrap:anywhere] text-ink-muted">
                    {open ? (
                      <>
                        {repoFullName}#{number}, opened <When at={openedAt} /> by {author}
                      </>
                    ) : (
                      stuckBecause(report)
                    )}
                  </span>
                </span>
              </button>
            </h3>
            {open && <Details report={report} />}
          </li>
        );
      })}
    </ol>
  );
}

function Details({ report }: { report: PullRequestReport }) {
  const { pullRequest, risk, progress } = report;
  const door = doorway(report, useHasRole('reviewer'));
  const { done, planned } = tally(report);
  const mayRun = useHasRole('developer');
  return (
    <ReportPath value={reportPath(pullRequest.id)}>
      <div
        id={`queue-${pullRequest.id}`}
        className="animate-fade-in px-4 pb-5 sm:pr-5 sm:pl-[3.25rem]"
      >
        <div className="flex flex-wrap items-center gap-x-4 gap-y-3 pt-1 pb-4">
          <DecisionPlate
            size="sm"
            decision={risk?.decision ?? null}
            deciding={progress !== null}
            progress={planned === null ? undefined : `${done} of ${planned}`}
          />
          {risk && !progress && (
            <p className="text-sm text-ink-muted">
              <span className="nums text-lg font-semibold text-ink">{formatScore(risk.score)}</span>{' '}
              risk, of 100
            </p>
          )}
        </div>
        {!progress && <Why report={report} />}
        <div className="mt-4 border-l-2 border-accent pl-3 text-sm leading-6">
          <StepText report={report} />
        </div>
        <div className="mt-4 flex flex-wrap gap-2">
          <Button asChild variant="primary">
            <Link to={door.to} data-tour="open-report">
              {door.label}
              <ArrowRight aria-hidden />
            </Link>
          </Button>
          {mayRun && isWorthRunningAgain(report) && <RerunButton report={report} />}
        </div>
      </div>
    </ReportPath>
  );
}

/** The main reason: facts where the evidence has some, otherwise a sentence. */
function Why({ report }: { report: PullRequestReport }) {
  const { evidence } = report;
  const { headline, detail, facts, evidenceId } = mainReason(report);
  const source = evidenceId && <EvidenceRef id={evidenceId} evidence={evidence} />;
  return (
    <>
      <p className="font-semibold [overflow-wrap:anywhere] text-ink">{headline}</p>
      {facts.length > 0 ? (
        <>
          <dl className="mt-2 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-sm leading-6">
            {facts.map(({ label, value, code }) => (
              <div key={label} className="contents">
                <dt className="text-ink-muted">{label}</dt>
                <dd
                  className={cn(
                    '[overflow-wrap:anywhere] text-ink-2',
                    code && 'font-mono text-[0.8125rem]',
                  )}
                >
                  {value}
                </dd>
              </div>
            ))}
          </dl>
          {source && (
            <p className="mt-2 text-sm leading-6 text-ink-muted">All of it is in {source}</p>
          )}
        </>
      ) : (
        detail && (
          <p className="mt-1 text-sm leading-6 [overflow-wrap:anywhere] text-ink-4">
            <Cited evidence={evidence}>{detail}</Cited> {source}
          </p>
        )
      )}
    </>
  );
}
