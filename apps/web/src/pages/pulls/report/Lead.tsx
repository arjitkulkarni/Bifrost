import type { ReactNode } from 'react';
import { ArrowUpRight, GitCommitVertical, TriangleAlert, X } from 'lucide-react';
import { Button, DECISION_LOOK, IconButton } from '@/components/ui';
import { useIsLive } from '@/data/hooks';
import type { PullRequestReport, RunProgress } from '@/data/types';
import { cn } from '@/lib/cn';
import { formatScore, pluralize, shortSha } from '@/lib/format';
import { Facts } from './Facts';
import { Cited, EvidenceRef } from './links';
import { movedOn, useReportActions } from './ReportActions';
import { RerunButton } from './RerunButton';
import { failureOf, inSentence, listOf, type Reason } from './verdict';

const TITLE = 'text-xl leading-7 font-semibold text-balance sm:text-[1.375rem]';
const TEXT = 'mt-1.5 max-w-[62ch] text-ink-4';

/** The first thing to read: why the decision is what it is, or what the checks are doing. */
export function Lead({ report, reason }: { report: PullRequestReport; reason: Reason }) {
  const { progress } = report;
  return (
    <>
      {progress ? (
        <Running report={report} progress={progress} />
      ) : (
        <Decided report={report} reason={reason} />
      )}
      <EarlierCommit report={report} />
      <Doubts report={report} />
    </>
  );
}

function Decided({ report, reason }: { report: PullRequestReport; reason: Reason }) {
  const { evidence } = report;
  const { facts, others, evidenceId } = reason;
  return (
    <>
      <h2 className={cn(TITLE, '[overflow-wrap:anywhere]')}>{reason.headline}</h2>
      {facts.length > 0 ? (
        <Facts facts={facts} className="mt-3 max-w-[66ch]" />
      ) : (
        reason.detail && (
          <p className={cn(TEXT, '[overflow-wrap:anywhere]')}>
            <Cited evidence={evidence}>{reason.detail}</Cited>
          </p>
        )
      )}
      {evidenceId && (
        <p className="mt-3 flex flex-wrap items-center gap-x-2 gap-y-1.5 text-sm text-ink-muted">
          Evidence
          <EvidenceRef id={evidenceId} evidence={evidence} />
          {others.length > 0 && (
            <>
              and {pluralize(others.length, 'more cause')}
              {others.map((id) => (
                <EvidenceRef key={id} id={id} evidence={evidence} />
              ))}
            </>
          )}
        </p>
      )}
    </>
  );
}

// ── while a run is in progress ──

const STAGE: Record<RunProgress['stage'], { title: string; text: string }> = {
  waiting: {
    title: 'Waiting to check commit',
    text: 'The analysis starts as soon as the commit is picked up.',
  },
  reading: {
    title: 'Reading commit',
    text: 'Both sides of the change are compared across the connected repositories. That decides which checks are needed.',
  },
  checking: {
    title: 'Checking commit',
    text: 'The decision is made when every check has reported. A check that has not answered does not count as passed.',
  },
  deciding: {
    title: 'Deciding on commit',
    text: 'Every check has answered or given up. The evidence is being put together.',
  },
};

const RUNNER: Record<NonNullable<RunProgress['runner']>, string> = {
  github_actions: 'They run on GitHub Actions.',
  local: 'They run on the same computer as the API.',
  static_only: 'Nothing is executed for it, the results come from reading the code.',
};

function Running({ report, progress }: { report: PullRequestReport; progress: RunProgress }) {
  const isLive = useIsLive();
  const { title, text } = STAGE[progress.stage];
  // A rerun: the last result of this commit stays in place until there is a new one.
  const standing = report.provisional ? null : report.risk;
  const out = progress.stage === 'checking' ? stillOut(report, progress) : null;
  return (
    <>
      <h2 className={TITLE}>
        {title}{' '}
        <span className="font-mono text-[0.9em] font-medium">{shortSha(progress.headSha)}</span>
      </h2>
      {out && (
        <p className={cn(TEXT, 'text-ink-3')}>
          {out}{' '}
          {isLive ? progress.runner && RUNNER[progress.runner] : 'The sample plays their results.'}
        </p>
      )}
      <p className={TEXT}>{text}</p>
      {standing && (
        <p className={TEXT}>
          Until then the last result of this commit stays:{' '}
          {DECISION_LOOK[standing.decision].label.toLowerCase()} at {formatScore(standing.score)}.
        </p>
      )}
      {progress.runUrl && (
        <p className="mt-2 text-sm">
          <a
            href={progress.runUrl}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 font-medium text-accent-fg underline-offset-4 hover:underline"
          >
            See the run on GitHub
            <ArrowUpRight aria-hidden className="size-3.5" />
          </a>
        </p>
      )}
    </>
  );
}

/** "Waiting for type check and unit tests." */
function stillOut({ waiting, plan }: PullRequestReport, { done, planned }: RunProgress) {
  const count = (planned ?? 0) - done;
  // A rerun leaves the last results on the page, so which checks are out is only known at first.
  const checks = waiting.length > 0 ? waiting : count === plan?.checks.length ? plan.checks : [];
  const names = [...new Set(checks.map((check) => inSentence(check.name)))];
  if (names.length === 0)
    return count > 0
      ? `${pluralize(count, 'check')} ${count === 1 ? 'is' : 'are'} still out.`
      : null;
  return `Waiting for ${listOf(names.length > 4 ? [...names.slice(0, 3), `${names.length - 3} more checks`] : names)}.`;
}

// ── what else belongs to the decision ──

function EarlierCommit({ report }: { report: PullRequestReport }) {
  const { earlierDecision: earlier } = report;
  if (!earlier) return null;
  return (
    <p className="mt-2 text-sm text-ink-muted">
      The commit before, <span className="font-mono">{shortSha(earlier.headSha)}</span>, was{' '}
      {DECISION_LOOK[earlier.decision].label.toLowerCase()} at {formatScore(earlier.score)}.
    </p>
  );
}

/** Why this result may not be the whole truth any more, and what to do about it. */
function Doubts({ report }: { report: PullRequestReport }) {
  const { run, runIn, reportEnd } = useReportActions();
  const failure = failureOf(report);
  const behind = movedOn(report);
  return (
    <>
      {failure && report.risk && (
        <Doubt>
          The newest run did not finish, so this is still the result of the one before it. {failure}
        </Doubt>
      )}
      {behind.length > 0 && (
        <Doubt
          icon={<GitCommitVertical aria-hidden />}
          action={runIn === 'notice' && <RerunButton report={report} size="sm" />}
        >
          {listOf(behind.map((r) => r.repoFullName))} {behind.length === 1 ? 'has' : 'have'} newer
          commits on {listOf([...new Set(behind.map((r) => r.branch))])} than this result knows. A
          new run compares with them.
        </Doubt>
      )}
      {run.refusal && (
        <Doubt
          isAlert
          action={
            <>
              {reportEnd && (
                <Button size="sm" onClick={() => reportEnd(null)}>
                  Mark as merged or closed
                </Button>
              )}
              <IconButton label="Dismiss" size="sm" onClick={run.dismiss}>
                <X aria-hidden />
              </IconButton>
            </>
          }
        >
          The checks did not start. {run.refusal}
          {reportEnd && ' If the pull request has ended, say so here.'}
        </Doubt>
      )}
    </>
  );
}

function Doubt({
  children,
  icon = <TriangleAlert aria-hidden />,
  action,
  isAlert = false,
}: {
  children: ReactNode;
  icon?: ReactNode;
  action?: ReactNode;
  isAlert?: boolean;
}) {
  return (
    <div
      role={isAlert ? 'alert' : undefined}
      className="mt-4 flex max-w-[66ch] flex-wrap items-center gap-x-4 gap-y-2 border-t border-line pt-3 text-sm text-ink-3"
    >
      <p className="flex min-w-0 flex-1 basis-64 gap-2 [overflow-wrap:anywhere] [&_svg]:mt-0.5 [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-warning-fg">
        {icon}
        <span className="min-w-0">{children}</span>
      </p>
      {action && <div className="flex items-center gap-1">{action}</div>}
    </div>
  );
}
