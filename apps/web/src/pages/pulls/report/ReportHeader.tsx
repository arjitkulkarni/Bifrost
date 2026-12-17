import {
  ArrowUpRight,
  GitMerge,
  GitPullRequest,
  GitPullRequestClosed,
  GitPullRequestArrow,
} from 'lucide-react';
import { Link } from 'react-router';
import { Button, CopyButton, PageHeader } from '@/components/ui';
import { useProject } from '@/data/hooks';
import type { PullRequestReport } from '@/data/types';
import { shortSha } from '@/lib/format';
import { When } from './links';
import { useAdvice, useReportActions } from './ReportActions';
import { RerunButton } from './RerunButton';

const STATE = {
  open: { word: 'Open', icon: GitPullRequest },
  merged: { word: 'Merged', icon: GitMerge },
  closed: { word: 'Closed', icon: GitPullRequestClosed },
} as const;

/** What this pull request is, and what can be done with it whatever the decision says. */
export function ReportHeader({
  report,
  back,
}: {
  report: PullRequestReport;
  back: { to: string; label: string };
}) {
  const pull = report.pullRequest;
  const project = useProject(pull.projectId);
  const { word, icon: StateIcon } = STATE[pull.githubState];
  return (
    <PageHeader
      back={back}
      title={<span className="[overflow-wrap:anywhere]">{pull.title}</span>}
      actions={<HeaderActions report={report} />}
      meta={
        <>
          <span className="inline-flex items-center gap-1.5 text-ink-3">
            <StateIcon aria-hidden className="size-4" />
            {word}
          </span>
          <span className="[overflow-wrap:anywhere]">
            <span className="font-mono text-ink-3">
              {pull.repoFullName}#{pull.number}
            </span>
            {project.data && (
              <>
                {' in '}
                <Link
                  to={`/app/projects/${pull.projectId}`}
                  className="font-medium text-accent-fg underline-offset-4 hover:underline"
                >
                  {project.data.name}
                </Link>
              </>
            )}
          </span>
          <span>
            {pull.author}, opened <When at={pull.openedAt} />
          </span>
          <span className="inline-flex min-w-0 items-center gap-1">
            <span className="font-mono break-all">{pull.headBranch}</span> at
            <span key={pull.headSha} className="settle font-mono text-ink-3">
              {shortSha(pull.headSha)}
            </span>
            <CopyButton value={pull.headSha} what="commit SHA" variant="ghost" className="size-7" />
          </span>
        </>
      }
    />
  );
}

function HeaderActions({ report }: { report: PullRequestReport }) {
  const { runIn, reportEnd } = useReportActions();
  const { actions } = useAdvice(report);
  const { htmlUrl } = report.pullRequest;
  // What the next step already offers is not repeated here.
  const endsHere = reportEnd !== null && !actions.includes('end');
  const opensHere = htmlUrl !== null && !actions.includes('open_github');
  if (runIn !== 'header' && !endsHere && !opensHere) return null;
  return (
    <>
      {opensHere && (
        <Button asChild>
          <a href={htmlUrl} target="_blank" rel="noreferrer">
            Open on GitHub
            <ArrowUpRight aria-hidden />
          </a>
        </Button>
      )}
      {endsHere && (
        <Button icon={<GitPullRequestArrow aria-hidden />} onClick={() => reportEnd(null)}>
          Mark as merged or closed
        </Button>
      )}
      {runIn === 'header' && <RerunButton report={report} />}
    </>
  );
}
