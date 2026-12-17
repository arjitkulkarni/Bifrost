import { useState } from 'react';
import { GitPullRequest } from 'lucide-react';
import { Link } from 'react-router';
import { useHasRole } from '@/components/domain/permissions';
import { Button, EmptyState, ErrorState, PageHeader, useParamState } from '@/components/ui';
import { useIsLive, usePullRequests } from '@/data/hooks';
import type { PullRequestReport } from '@/data/types';
import { pluralize } from '@/lib/format';
import { AnalyseDialog } from '../pulls/AnalyseDialog';
import { reportPath } from '../pulls/report/links';
import { nextStep } from '../pulls/report/verdict';
import '../pulls/pulls.css';
import { Lately } from './Lately';
import { isFirstRun, splitQueue, stuckBecause, type QueueSplit } from './queue';
import { DecisionMark, QueueList } from './QueueList';
import { QueueSkeleton } from './QueueSkeleton';
import { Stage } from './Stage';
import { StoppedExample } from './start/ExampleOffer';
import { FirstSteps } from './start/FirstSteps';
import { useOpenReports, type OpenReports } from './useOpenReports';
import { useOverviewTitle } from './useOverviewTitle';

/**
 * Answers one question: what can I move forward right now? Everything else is below the fold. In an
 * organisation that never had a decision, the answer is the next step towards the first one.
 */
export default function OverviewPage() {
  const open = useOpenReports();
  const undecided = !open.loading && !open.error && open.reports.every(isFirstRun);
  return undecided ? <MaybeTheBeginning open={open} /> : <Overview open={open} />;
}

/** Nothing that is open was ever decided. Only what is closed can tell whether anything was. */
function MaybeTheBeginning({ open }: { open: OpenReports }) {
  const title = useOverviewTitle();
  const merged = usePullRequests({ state: 'merged', pageSize: 1 });
  const closed = usePullRequests({ state: 'closed', pageSize: 1 });
  if (merged.isPending || closed.isPending)
    return (
      <>
        <PageHeader title={title} />
        <QueueSkeleton />
      </>
    );
  // Without an answer about the past, the ordinary overview claims less than "your first steps".
  const past = (merged.data?.total ?? 1) + (closed.data?.total ?? 1);
  return past === 0 ? <FirstSteps open={open} /> : <Overview open={open} />;
}

function Overview({ open }: { open: OpenReports }) {
  const title = useOverviewTitle();
  const split = splitQueue(open.reports);
  const known = !open.loading && !open.error;
  return (
    <>
      <PageHeader title={title} description={known ? summary(split, open) : undefined} />
      <StoppedExample className="mb-6" />
      {open.error ? (
        <ErrorState
          title="Could not load the open pull requests"
          error={open.error}
          onRetry={open.retry}
        />
      ) : open.loading || (open.arriving > 0 && open.reports.length === 0) ? (
        <QueueSkeleton />
      ) : open.total === 0 ? (
        <NothingOpen />
      ) : split.mine.length > 0 ? (
        <Triage reports={split.mine} />
      ) : (
        // What is not on this page could wait for somebody as well.
        open.beyond + open.unavailable === 0 && <NothingWaiting />
      )}
      {known && split.others.length > 0 && <WaitingOnOthers reports={split.others} />}
      {known && <NotShown open={open} />}
      <Lately open={open} />
    </>
  );
}

const waits = (n: number) => (n === 1 ? 'waits' : 'wait');

function summary({ mine, others }: QueueSplit, open: OpenReports): string | undefined {
  if (open.reports.length === 0) return undefined;
  if (open.beyond > 0)
    return `${open.total} pull requests are open. Here are the ${open.reports.length} that have the highest risk or no decision yet.`;
  const running = mine.filter((r) => nextStep(r).kind === 'running').length;
  const waiting = mine.length - running;
  return [
    waiting > 0
      ? `${pluralize(waiting, 'pull request')} ${waits(waiting)} for a fix, a missing check or a review, riskiest first.`
      : running === 0 && 'No pull request waits for a decision.',
    running > 0 &&
      `${waiting > 0 ? running : pluralize(running, 'pull request')} ${running === 1 ? 'is' : 'are'} being analysed.`,
    others.length > 0 && `${others.length} ${waits(others.length)} on someone else.`,
  ]
    .filter(Boolean)
    .join(' ');
}

function Triage({ reports }: { reports: PullRequestReport[] }) {
  const acts = useHasRole('developer');
  // In the URL, so that Back from a report returns to the same entry.
  const [wanted, setWanted] = useParamState<string>('pr', null, '');
  // A finished run changes the order. The entry somebody is reading must not change with it.
  const [first] = useState(reports[0]!.pullRequest.id);
  const byId = (id: string) => reports.find((r) => r.pullRequest.id === id);
  const current = byId(wanted) ?? byId(first) ?? reports[0]!;
  const { id } = current.pullRequest;
  return (
    <section
      aria-labelledby="mine"
      className="grid items-start gap-x-8 gap-y-6 lg:grid-cols-[25rem_minmax(0,1fr)] xl:grid-cols-[28rem_minmax(0,1fr)]"
    >
      <h2 id="mine" className="sr-only">
        {acts ? 'Waiting for you' : 'Waiting for a decision'}
      </h2>
      <Stage key={id} report={current} className="min-w-0 lg:sticky lg:top-18 lg:order-last" />
      <QueueList reports={reports} openId={id} onOpen={setWanted} />
    </section>
  );
}

function WaitingOnOthers({ reports }: { reports: PullRequestReport[] }) {
  return (
    <section aria-labelledby="others" className="mt-12">
      <h2 id="others" className="text-lg leading-7 font-semibold">
        Waiting on someone else
      </h2>
      <ul className="mt-3 divide-y divide-line border-y border-line">
        {reports.map((report) => {
          const { id, title, repoFullName, number } = report.pullRequest;
          return (
            <li key={id} className="flex gap-3 py-3">
              <DecisionMark report={report} />
              <div className="grid min-w-0 flex-1 gap-x-8 gap-y-1 md:grid-cols-2">
                <div className="min-w-0">
                  <Link
                    to={reportPath(id)}
                    className="font-medium text-pretty [overflow-wrap:anywhere] text-ink underline-offset-4 hover:underline"
                  >
                    {title}
                  </Link>
                  <p className="text-[0.8125rem] leading-5 break-words text-ink-muted">
                    {repoFullName}#{number}
                  </p>
                </div>
                <p className="text-sm leading-6 [overflow-wrap:anywhere] text-ink-4">
                  {stuckBecause(report)}
                </p>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** What is open but not on this page, so that nobody takes the part for the whole. */
function NotShown({ open }: { open: OpenReports }) {
  const { total, beyond, unavailable, retry } = open;
  if (beyond === 0 && unavailable === 0) return null;
  return (
    <div className="mt-4 space-y-1.5 text-sm text-ink-muted">
      {beyond > 0 && (
        <p>
          {pluralize(beyond, 'more pull request')} {beyond === 1 ? 'is' : 'are'} open.{' '}
          <Link
            to="/app/pull-requests?sort=risk"
            className="font-medium text-accent-fg underline-offset-4 hover:underline"
          >
            See all {total}, riskiest first
          </Link>
        </p>
      )}
      {unavailable > 0 && (
        <p>
          {pluralize(unavailable, 'open pull request')} could not be loaded and{' '}
          {unavailable === 1 ? 'is' : 'are'} missing here.{' '}
          <button
            type="button"
            onClick={retry}
            className="font-medium text-accent-fg underline-offset-4 hover:underline"
          >
            Try again
          </button>
        </p>
      )}
    </div>
  );
}

const FRAME = 'rounded-xl border border-dashed border-line-strong';

function NothingOpen() {
  const [analysing, setAnalysing] = useState(false);
  const mayAnalyse = useHasRole('developer');
  const isLive = useIsLive();
  return (
    <>
      <EmptyState
        className={FRAME}
        title="No pull request is open"
        description="The next one appears here with its decision, and with the reason for it."
        action={
          <>
            {isLive && mayAnalyse && (
              <Button
                size="sm"
                variant="primary"
                icon={<GitPullRequest aria-hidden />}
                onClick={() => setAnalysing(true)}
              >
                Analyse a change
              </Button>
            )}
            <Button asChild size="sm">
              <Link to="/app/pull-requests?state=all">See merged and closed ones</Link>
            </Button>
          </>
        }
      />
      {isLive && <AnalyseDialog open={analysing} onOpenChange={setAnalysing} />}
    </>
  );
}

const NothingWaiting = () => (
  <EmptyState
    className={FRAME}
    title="Nothing waits for you"
    description="Every open pull request is approved or waits for its author."
    action={
      <Button asChild size="sm">
        <Link to="/app/pull-requests">See all pull requests</Link>
      </Button>
    }
  />
);
