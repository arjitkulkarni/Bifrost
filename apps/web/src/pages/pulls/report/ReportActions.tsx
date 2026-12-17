import { createContext, useContext, useState, type ReactNode } from 'react';
import { hasRole, useActingUser, useIsLive, useRepositories } from '@/data/hooks';
import type { PullRequestReport } from '@/data/types';
import { adviseOn, homeOf, type Advice, type Home } from './advice';
import { EndDialog, type End } from './EndDialog';
import { useRun, type Run } from './useRun';

/**
 * What a person can do with a report, for its header and its decision panel together: the same
 * button is never on the page twice, and a run that was refused is explained in one place.
 */
interface ReportActions {
  home: Home;
  run: Run;
  /** The one place that offers a run, or null when this person cannot start one. */
  runIn: 'bar' | 'notice' | 'header' | null;
  /** Null unless this person has to report the end of the pull request here. */
  reportEnd: ((how: End | null) => void) | null;
}

const Context = createContext<ReportActions | null>(null);

export function useReportActions(): ReportActions {
  const actions = useContext(Context);
  if (!actions) throw new Error('useReportActions needs ReportActionsProvider around it');
  return actions;
}

/** The run of the report on this page, or null on pages that only quote one. */
export const useSharedRun = (): Run | null => useContext(Context)?.run ?? null;

/**
 * The next step for the person looking. Pages that only quote a report have not loaded its
 * repository, so there the advice leaves open how a new commit gets known.
 */
export function useAdvice(report: PullRequestReport): Advice {
  const actions = useContext(Context);
  const isLive = useIsLive();
  const me = useActingUser();
  return adviseOn(report, actions?.home ?? homeOf(report.pullRequest, isLive), me);
}

/** Repositories this result was compared with that have newer commits than it knows. */
export const movedOn = ({ comparedWith, pullRequest, progress }: PullRequestReport) =>
  pullRequest.githubState === 'open' && !progress
    ? (comparedWith ?? []).filter((r) => r.movedOn)
    : [];

export function ReportActionsProvider({
  report,
  children,
}: {
  report: PullRequestReport;
  children: ReactNode;
}) {
  const { pullRequest } = report;
  const me = useActingUser();
  const isLive = useIsLive();
  const repositories = useRepositories(isLive ? pullRequest.projectId : null);
  const run = useRun(report, true);
  // Counting the openings gives each one a fresh form, and lets the last one fade out.
  const [ending, setEnding] = useState<{ open: boolean; how: End | null; count: number }>({
    open: false,
    how: null,
    count: 0,
  });

  const home = homeOf(pullRequest, isLive, repositories.data);
  const advice = adviseOn(report, home, me);
  const mayAct =
    pullRequest.githubState === 'open' && home.connected !== false && hasRole(me, 'developer');

  const value: ReportActions = {
    home,
    run,
    runIn: !mayAct
      ? null
      : advice.actions.includes('run')
        ? 'bar'
        : movedOn(report).length > 0
          ? 'notice'
          : 'header',
    reportEnd:
      mayAct && home.kind === 'local'
        ? (how) => setEnding(({ count }) => ({ open: true, how, count: count + 1 }))
        : null,
  };
  return (
    <Context value={value}>
      {children}
      <EndDialog
        key={ending.count}
        report={report}
        initial={ending.how}
        open={ending.open}
        onOpenChange={(open) => setEnding((current) => ({ ...current, open }))}
      />
    </Context>
  );
}
