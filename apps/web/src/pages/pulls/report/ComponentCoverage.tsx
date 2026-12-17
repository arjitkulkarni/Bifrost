import type { EvidenceStatus } from '@bifrost/shared';
import { Panel } from '@/components/ui';
import { useComponents } from '@/data/hooks';
import type { PullRequestReport } from '@/data/types';
import { humanize } from '@/lib/format';
import { EvidenceRef, JumpLink, StatusIcon, toNode } from './links';
import { shortRepo } from './nodeWords';
import { evidenceAbout } from './verdict';

/** Which affected components something actually looked at, and with what result. */
export function ComponentCoverage({ report }: { report: PullRequestReport }) {
  const { risk, evidence, impactGraph, pullRequest } = report;
  const components = useComponents(pullRequest.projectId);
  const coverage = risk?.impactCoverage;
  if (!coverage || coverage.total === 0) return null;

  const rows = (
    [
      ['failed', coverage.failedComponents, 'A check failed'],
      ['not_run', coverage.uncoveredComponents, 'Nothing validated it'],
      ['passed', coverage.coveredComponents, 'Validated'],
    ] as Array<[EvidenceStatus, string[], string]>
  ).flatMap(([status, ids, word]) => ids.map((id) => ({ id, status, word })));

  return (
    <Panel
      title={`${coverage.covered} of ${coverage.total} affected components validated`}
      description="A component counts when a check that looked at it ran and none of them failed."
      padded={false}
    >
      <ul className="divide-y divide-line">
        {rows.map(({ id, status, word }) => {
          const component = components.data?.find((c) => c.nodeId === id);
          const mapped = impactGraph?.nodes.some((n) => n.id === id);
          const name = component?.name ?? id;
          return (
            <li
              key={id}
              className="grid gap-x-6 gap-y-2 px-4 py-3.5 text-sm sm:grid-cols-[minmax(0,1fr)_12rem_minmax(0,1fr)] sm:items-center sm:px-5"
            >
              <div className="min-w-0">
                {mapped ? (
                  <JumpLink to={toNode(id)} jump={id}>
                    {name}
                  </JumpLink>
                ) : (
                  <span className="font-medium">{name}</span>
                )}
                <p className="text-[0.8125rem] text-ink-muted">
                  {shortRepo(component?.repoKey)}
                  {component && `, ${humanize(component.criticality).toLowerCase()} criticality`}
                </p>
              </div>
              <p className="flex items-center gap-2 text-ink-3">
                <StatusIcon status={status} />
                {word}
              </p>
              <p className="flex flex-wrap gap-1.5 sm:justify-end">
                {evidenceAbout(evidence, id).map((e) => (
                  <EvidenceRef key={e.evidenceId} id={e.evidenceId} evidence={evidence} />
                ))}
              </p>
            </li>
          );
        })}
      </ul>
    </Panel>
  );
}
