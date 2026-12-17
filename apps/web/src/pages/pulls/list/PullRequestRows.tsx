import { CircleDashed, GitMerge, GitPullRequest, GitPullRequestClosed } from 'lucide-react';
import { Link } from 'react-router';
import type { PrGithubState, PullRequestSummaryDTO } from '@bifrost/shared';
import { Badge, DecisionBadge, Table, TBody, TD, TH, THead, TR } from '@/components/ui';
import { cn } from '@/lib/cn';
import { formatPercent, formatScore, humanize, pluralize } from '@/lib/format';
import { reportPath, When } from '../report/links';
import { BAND_FILL } from '../report/ScoreMeter';
import type { ListParams, SortKey } from './useListParams';

const STATE_ICON = {
  open: GitPullRequest,
  merged: GitMerge,
  closed: GitPullRequestClosed,
} as const satisfies Record<PrGithubState, unknown>;

const STATE_TONE: Record<PrGithubState, string> = {
  open: 'text-success-fg',
  merged: 'text-purple-fg',
  closed: 'text-ink-muted',
};

function StateIcon({ state }: { state: PrGithubState }) {
  const Icon = STATE_ICON[state];
  return (
    <>
      <Icon aria-hidden className={cn('mt-1 size-4 shrink-0', STATE_TONE[state])} />
      <span className="sr-only">{humanize(state)}: </span>
    </>
  );
}

/** A run in progress has no decision to show; the last one belongs to other evidence. */
const Verdict = ({ pull }: { pull: PullRequestSummaryDTO }) =>
  pull.pipelineState === 'validating' ? (
    <Badge dashed icon={<CircleDashed aria-hidden className="motion-safe:animate-pulse-dot" />}>
      Checking
    </Badge>
  ) : (
    <DecisionBadge decision={pull.decision} />
  );

function Risk({ pull, className }: { pull: PullRequestSummaryDTO; className?: string }) {
  if (pull.riskScore === null || pull.riskBand === null)
    return <span className="text-ink-muted">No score yet</span>;
  return (
    <span className={cn('flex items-center gap-2.5', className)}>
      <span className="nums w-6 text-right font-medium text-ink">
        {formatScore(pull.riskScore)}
      </span>
      <span aria-hidden className="h-1.5 w-16 rounded-full bg-surface-3">
        <span
          className={cn('block h-full min-w-1.5 rounded-full', BAND_FILL[pull.riskBand])}
          style={{ width: `${pull.riskScore}%` }}
        />
      </span>
      <span className="text-[0.8125rem] text-ink-muted">{humanize(pull.riskBand)}</span>
    </span>
  );
}

const coverage = (pull: PullRequestSummaryDTO) =>
  pull.affectedComponents === 0
    ? 'No component affected'
    : `${formatPercent(pull.impactCoveragePercent)} of ${pluralize(pull.affectedComponents, 'component')}`;

const Facts = ({ pull }: { pull: PullRequestSummaryDTO }) => (
  <>
    <span className="whitespace-nowrap">
      {pull.repoFullName}#{pull.number}
    </span>
    <span>{pull.author}</span>
  </>
);

/** The link covers its whole row, so a row is one large target and one tab stop. */
const ROW_LINK =
  'underline-offset-4 outline-none after:absolute after:inset-0 group-hover:underline';
const ROW_FOCUS =
  'has-[a:focus-visible]:outline-2 has-[a:focus-visible]:-outline-offset-2 has-[a:focus-visible]:outline-accent';

export function PullRequestTable({
  items,
  params,
}: {
  items: PullRequestSummaryDTO[];
  params: ListParams;
}) {
  const sorted = (key: SortKey) => ({
    sort: params.sort === key ? params.order : null,
    onSort: () => params.toggleSort(key),
  });
  return (
    <Table label="Pull requests" className="table-fixed">
      <THead>
        <TR>
          <TH {...sorted('number')} className="pl-5">
            Pull request
          </TH>
          <TH className="w-48">Decision</TH>
          <TH className="w-52" {...sorted('risk')}>
            Risk
          </TH>
          <TH className="w-44 max-xl:hidden">Validated</TH>
          <TH className="w-36" {...sorted('updated')}>
            Updated
          </TH>
        </TR>
      </THead>
      <TBody>
        {items.map((pull) => (
          <TR key={pull.id} interactive className={cn('group relative', ROW_FOCUS)}>
            <TD className="py-3.5 pl-5">
              <div className="flex gap-3">
                <StateIcon state={pull.githubState} />
                <div className="min-w-0">
                  <Link
                    to={reportPath(pull.id)}
                    className={cn(
                      'block text-[0.9375rem] leading-6 font-medium text-pretty text-ink',
                      ROW_LINK,
                    )}
                  >
                    {pull.title}
                  </Link>
                  <p className="mt-0.5 flex gap-x-3 truncate text-[0.8125rem] text-ink-muted">
                    <Facts pull={pull} />
                    <span className="truncate font-mono text-xs leading-5 max-2xl:hidden">
                      {pull.headBranch}
                    </span>
                  </p>
                </div>
              </div>
            </TD>
            <TD>
              <Verdict pull={pull} />
            </TD>
            <TD>
              <Risk pull={pull} />
            </TD>
            <TD className="nums text-[0.8125rem] text-ink-muted max-xl:hidden">{coverage(pull)}</TD>
            <TD className="text-[0.8125rem] whitespace-nowrap text-ink-muted">
              <When at={pull.updatedAt} />
            </TD>
          </TR>
        ))}
      </TBody>
    </Table>
  );
}

/** The same rows for narrow screens, where a table would hide its last columns. */
export function PullRequestCards({ items }: { items: PullRequestSummaryDTO[] }) {
  return (
    <ul aria-label="Pull requests" className="divide-y divide-line">
      {items.map((pull) => (
        <li key={pull.id} className={cn('group relative px-4 py-4 hover:bg-surface-2', ROW_FOCUS)}>
          <div className="flex gap-3">
            <StateIcon state={pull.githubState} />
            <div className="min-w-0 flex-1">
              <Link to={reportPath(pull.id)} className={cn('font-medium text-ink', ROW_LINK)}>
                {pull.title}
              </Link>
              <p className="mt-0.5 flex flex-wrap gap-x-3 text-[0.8125rem] text-ink-muted">
                <Facts pull={pull} />
                <When at={pull.updatedAt} />
              </p>
              <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-2">
                <Verdict pull={pull} />
                <span className="flex items-center text-sm">
                  <span className="text-[0.8125rem] text-ink-muted">Risk</span>
                  <Risk pull={pull} className="gap-2" />
                </span>
              </div>
            </div>
          </div>
        </li>
      ))}
    </ul>
  );
}
