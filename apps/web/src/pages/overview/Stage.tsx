import { useState } from 'react';
import { ArrowRight } from 'lucide-react';
import { Link } from 'react-router';
import type { PullRequestReport } from '@/data/types';
import { CrossingScene } from '../pulls/report/CrossingScene';
import { checkAt, PRODUCTION_ID } from '../pulls/report/crossing';
import { reportPath } from '../pulls/report/links';
import { Shores } from './start/Shores';

/**
 * The open entry of the queue as a bridge. Choosing a part leads to that part in the report. Until
 * the change was read there is nothing to mark, so the repositories it could reach are shown.
 */
export function Stage({ report, className }: { report: PullRequestReport; className?: string }) {
  const height = 'h-72 sm:h-[26rem] xl:h-[34rem]';
  if (report.impact && report.impactGraph)
    return <Crossing report={report} className={className} sceneClassName={height} />;
  return (
    <Shores
      projectId={report.pullRequest.projectId}
      className={className}
      sceneClassName={height}
      caption={
        report.progress
          ? 'The repositories of this project. What the change reaches is marked as soon as it was read.'
          : 'The repositories of this project. The analysis did not finish, so nothing is marked.'
      }
    />
  );
}

function Crossing({
  report,
  className,
  sceneClassName,
}: {
  report: PullRequestReport;
  className?: string;
  sceneClassName: string;
}) {
  const [selected, setSelected] = useState<string | null>(null);
  const part = describe(report, selected);
  return (
    <div className={className}>
      <CrossingScene
        report={report}
        selected={selected}
        onSelect={setSelected}
        className={sceneClassName}
      />
      <p aria-live="polite" className="mt-2 min-h-6 text-center text-sm text-ink-muted">
        {part ? (
          <Link
            to={`${reportPath(report.pullRequest.id)}${part.search}`}
            className="inline-flex items-center gap-1.5 font-medium text-accent-fg underline-offset-4 hover:underline"
          >
            {part.label}
            <ArrowRight aria-hidden className="size-3.5" />
          </Link>
        ) : (
          'Changed parts on the left, production on the right. Select anything to look closer.'
        )}
      </p>
    </div>
  );
}

function describe(report: PullRequestReport, id: string | null) {
  if (!id) return null;
  if (id === PRODUCTION_ID)
    return { label: 'See what the decision is made of', search: '?tab=risk' };
  const check = checkAt(report, id);
  if (check)
    return check.record
      ? {
          label: `${check.record.title} (${check.record.evidenceId})`,
          search: `?tab=evidence&evidence=${check.record.evidenceId}`,
        }
      : { label: `${check.name} has not answered yet`, search: '?tab=evidence' };
  const node = report.impactGraph?.nodes.find((n) => n.id === id);
  return node
    ? { label: `See why ${node.label} is affected`, search: `?node=${encodeURIComponent(id)}` }
    : null;
}
