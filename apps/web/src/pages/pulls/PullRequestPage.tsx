import { useEffect, useRef } from 'react';
import { Link, useParams } from 'react-router';
import { toast } from 'sonner';
import { usePageTitle } from '@/app/pageTitle';
import { WorkspaceHint } from '@/components/domain/WorkspaceHint';
import {
  Button,
  DECISION_LOOK,
  EmptyState,
  ErrorState,
  PageHeader,
  Skeleton,
  Tabs,
} from '@/components/ui';
import { isNotFound, usePullRequest } from '@/data/hooks';
import type { PullRequestReport } from '@/data/types';
import { humanize } from '@/lib/format';
import { ApprovalsTab } from './report/ApprovalsTab';
import { DecisionPanel } from './report/DecisionPanel';
import { EvidenceTab } from './report/EvidenceTab';
import { ExplanationTab } from './report/ExplanationTab';
import { ImpactTab } from './report/ImpactTab';
import { useJump } from './report/links';
import { ReportActionsProvider } from './report/ReportActions';
import { ReportHeader } from './report/ReportHeader';
import { RiskTab } from './report/RiskTab';
import { SteadyPage } from './report/SteadyPage';
import { TimelineTab } from './report/TimelineTab';
import { failureOf, mainReason } from './report/verdict';
import './pulls.css';

const BACK = { to: '/app/pull-requests', label: 'Pull requests' };
const TABS = ['impact', 'evidence', 'risk', 'explanation', 'approvals', 'timeline'] as const;
type TabName = (typeof TABS)[number];

/** The report of one pull request: the decision on top, everything behind it in the tabs. */
export default function PullRequestPage() {
  const { id } = useParams();
  const query = usePullRequest(id);
  const report = query.data;
  usePageTitle(report && `#${report.pullRequest.number} ${report.pullRequest.title}`);

  if (query.isError) {
    const seeAll = (
      <Button asChild size="sm">
        <Link to={BACK.to}>See all pull requests</Link>
      </Button>
    );
    return isNotFound(query.error) ? (
      <>
        <PageHeader title="Pull request not found" back={BACK} />
        <EmptyState
          title="There is no pull request at this address"
          description="Its project may have been deleted, or the address is not complete."
          action={seeAll}
        />
        <WorkspaceHint />
      </>
    ) : (
      <>
        <PageHeader title="Pull request" back={BACK} />
        <ErrorState
          title="Could not load this pull request"
          error={query.error}
          onRetry={() => void query.refetch()}
          action={seeAll}
        />
      </>
    );
  }
  if (!report) return <Loading />;
  // A new key per pull request: open rows, filters and turned plates must not carry over.
  return (
    <ReportActionsProvider key={report.pullRequest.id} report={report}>
      <Report report={report} />
    </ReportActionsProvider>
  );
}

function Report({ report }: { report: PullRequestReport }) {
  const tabs = useRef<HTMLDivElement>(null);
  const { target, key } = useJump();
  useAnnouncedDecision(report);

  // Links such as "See the gates" lead to a tab further down the page.
  useEffect(() => {
    if (!target || !(TABS as readonly string[]).includes(target)) return;
    tabs.current?.scrollIntoView({ block: 'start', behavior: 'smooth' });
    tabs.current
      ?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')
      ?.focus({ preventScroll: true });
  }, [target, key]);

  return (
    <>
      <ReportHeader report={report} back={BACK} />
      <DecisionPanel report={report} />
      <div ref={tabs} className="mt-8 scroll-mt-16">
        <SteadyPage>
          <Tabs<TabName>
            label="Report sections"
            param="tab"
            items={TABS.map((value) => ({
              value,
              label: humanize(value),
              count:
                value === 'evidence'
                  ? report.evidence.length + report.waiting.length
                  : value === 'approvals'
                    ? report.approvals.length
                    : undefined,
            }))}
          >
            {(active) => {
              switch (active) {
                case 'impact':
                  return <ImpactTab report={report} />;
                case 'evidence':
                  return <EvidenceTab report={report} />;
                case 'risk':
                  return <RiskTab report={report} />;
                case 'explanation':
                  return <ExplanationTab report={report} />;
                case 'approvals':
                  return <ApprovalsTab report={report} />;
                case 'timeline':
                  return <TimelineTab report={report} />;
              }
            }}
          </Tabs>
        </SteadyPage>
      </div>
    </>
  );
}

/** A run can finish while the reader is further down the page, so its outcome is also a toast. */
function useAnnouncedDecision(report: PullRequestReport) {
  const running = useRef(report.progress !== null);
  useEffect(() => {
    const finished = running.current && report.progress === null;
    running.current = report.progress !== null;
    if (!finished || report.pullRequest.githubState !== 'open') return;
    const failure = failureOf(report);
    if (failure) {
      toast.error(`#${report.pullRequest.number}: the analysis did not finish`, {
        description: failure,
      });
      return;
    }
    if (!report.risk) return;
    const { decision } = report.risk;
    const say =
      decision === 'READY' ? toast.success : decision === 'BLOCKED' ? toast.error : toast.warning;
    say(`#${report.pullRequest.number}: ${DECISION_LOOK[decision].label.toLowerCase()}`, {
      description: `${mainReason(report).headline}.`,
    });
  }, [report]);
}

function Loading() {
  return (
    <div aria-busy="true">
      <PageHeader
        title="Pull request"
        back={BACK}
        meta={<Skeleton className="w-72 max-w-full" />}
      />
      <Skeleton className="h-80 rounded-xl" />
      <Skeleton className="mt-10 h-96 rounded-lg" />
    </div>
  );
}
