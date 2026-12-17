import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowRight, ArrowUpRight, GitCommitHorizontal, GitMerge } from 'lucide-react';
import { Link } from 'react-router';
import { toast } from 'sonner';
import { RoleNote, useHasRole } from '@/components/domain/permissions';
import { Button } from '@/components/ui';
import { useApplyFix } from '@/data/hooks';
import type { PullRequestReport, SuggestedFix } from '@/data/types';
import { errorMessage } from '@/lib/api';
import type { Act } from './advice';
import { FixDialog } from './FixDialog';
import { JumpLink, toTab } from './links';
import { useAdvice, useReportActions } from './ReportActions';
import { RerunButton } from './RerunButton';
import { StepText } from './StepText';
import { nextStep } from './verdict';

// The overview quotes the next step and offers the same run.
export { RerunButton } from './RerunButton';
export { StepText } from './StepText';

/** What has to happen now, with the buttons that do it for the person looking. */
export function NextStepBar({ report }: { report: PullRequestReport }) {
  const advice = useAdvice(report);
  const step = nextStep(report);
  const fix = 'fix' in step ? step.fix : null;
  const bar = useRef<HTMLDivElement>(null);
  const { githubState, headSha } = report.pullRequest;
  // First the author changes something outside of this page, so no button is the main thing.
  const waitsForCommit = step.kind === 'rework' || step.kind === 'answer_review';

  // The button that was pressed is gone. Keyboard users stay here, next to what follows it.
  const moment = `${step.kind} ${githubState} ${headSha}`;
  const before = useRef(moment);
  useEffect(() => {
    if (before.current === moment) return;
    before.current = moment;
    const timer = setTimeout(() => {
      if (document.activeElement === document.body) bar.current?.focus({ preventScroll: true });
    }, 250);
    return () => clearTimeout(timer);
  }, [moment]);

  return (
    <div
      ref={bar}
      tabIndex={-1}
      role="group"
      aria-label="Next step"
      className="flex min-h-[4.75rem] flex-wrap items-center gap-x-6 gap-y-3 bg-surface-2 px-4 py-4 outline-none sm:px-6"
    >
      <div className="min-w-0 flex-1 basis-72 text-sm">
        <StepText report={report} />
        {advice.lacking && <RoleNote className="mt-2" {...advice.lacking} />}
      </div>
      {(advice.actions.length > 0 || fix) && (
        <div className="flex flex-wrap items-center gap-2">
          {fix && step.kind !== 'apply_fix' && <FixActions report={report} fix={fix} />}
          {/* The main button is the last one, where the eye and the thumb end up. */}
          {[...advice.actions].reverse().map((act, i, all) => (
            <Action
              key={act}
              act={act}
              report={report}
              isMain={i === all.length - 1 && !waitsForCommit}
            />
          ))}
          {step.kind === 'apply_fix' && advice.lacking && (
            <FixActions report={report} fix={step.fix} />
          )}
        </div>
      )}
    </div>
  );
}

function Action({ act, report, isMain }: { act: Act; report: PullRequestReport; isMain: boolean }) {
  const { reportEnd } = useReportActions();
  const { pullRequest, suggestedFix } = report;
  const variant = isMain ? 'primary' : 'secondary';
  const link = (inner: ReactNode) => (
    <Button asChild variant={variant}>
      {inner}
    </Button>
  );
  switch (act) {
    case 'push_fix':
      return suggestedFix && <FixActions report={report} fix={suggestedFix} isMain />;
    case 'run':
      return <RerunButton report={report} variant={variant} />;
    case 'review':
    case 'override':
      return link(
        <JumpLink
          to={toTab('approvals')}
          jump="approvals"
          className={
            isMain
              ? 'text-on-accent hover:no-underline [&_svg]:size-4'
              : 'text-ink-2 hover:no-underline [&_svg]:size-4'
          }
        >
          {act === 'override'
            ? 'Override the decision'
            : nextStep(report).kind === 'approve'
              ? 'Review and approve'
              : 'Change your review'}
        </JumpLink>,
      );
    case 'end':
      return (
        <Button
          variant={variant}
          icon={<GitMerge aria-hidden />}
          onClick={() => reportEnd?.('merged')}
        >
          Mark as merged
        </Button>
      );
    case 'open_github':
      return link(
        <a href={pullRequest.htmlUrl ?? undefined} target="_blank" rel="noreferrer">
          Open on GitHub
          <ArrowUpRight aria-hidden />
        </a>,
      );
    case 'see_release':
      return link(
        <Link to={releasePath(report)}>
          See the release
          <ArrowRight aria-hidden />
        </Link>,
      );
    case 'connect':
      return link(
        <Link to={`/app/projects/${pullRequest.projectId}?tab=repositories`}>
          Go to the repositories
        </Link>,
      );
    case 'see_system':
      return link(<Link to="/app/settings?tab=system">See the background work</Link>);
  }
}

/** The list of releases with a search that only this one answers to. */
const releasePath = ({ pullRequest: { repoFullName, number } }: PullRequestReport) =>
  `/app/releases?${new URLSearchParams({ q: `${repoFullName} #${number}` })}`;

/** Sample only: the fix that comes with a pull request, to read and to push. */
function FixActions({
  report,
  fix,
  isMain = false,
}: {
  report: PullRequestReport;
  fix: SuggestedFix;
  isMain?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const mayPush = useHasRole('developer');
  const apply = useApplyFix(report.pullRequest.id);
  const push = () =>
    apply.mutateAsync().then(
      () => setOpen(false),
      (error: unknown) => {
        toast.error('The fix was not pushed', { description: errorMessage(error) });
      },
    );
  return (
    <>
      <FixDialog
        open={open}
        onOpenChange={setOpen}
        trigger={
          <Button
            data-tour="read-fix"
            variant={isMain ? 'secondary' : 'ghost'}
            // Without a border the label itself has to line up with the text above it.
            className={isMain ? undefined : 'max-sm:-ml-4'}
          >
            {isMain ? 'Read the fix' : 'See a prepared fix'}
          </Button>
        }
        fix={fix}
        branch={report.pullRequest.headBranch}
        busy={apply.isPending}
        onPush={mayPush ? () => void push() : null}
      />
      {isMain && (
        <Button
          data-tour="push-fix"
          variant="primary"
          icon={<GitCommitHorizontal aria-hidden />}
          loading={apply.isPending && !open}
          onClick={() => void push()}
        >
          Push fix and check again
        </Button>
      )}
    </>
  );
}
