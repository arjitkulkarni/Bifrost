import { TriangleAlert } from 'lucide-react';
import type { PullRequestReport } from '@/data/types';
import { EmptyState, Panel, useParamState } from '@/components/ui';
import { pluralize } from '@/lib/format';
import { CheckCard } from './CheckCard';
import { CrossingScene } from './CrossingScene';
import { checkAt, PRODUCTION_ID } from './crossing';
import { FileList } from './FileList';
import { HopList } from './HopList';
import { Cited } from './links';

/** What the change touches: the scene and the same map as a list, side by side. */
export function ImpactTab({ report }: { report: PullRequestReport }) {
  const [selected, setSelected] = useParamState<string>('node', null, '');
  const { impact, impactGraph, plan, changes, pullRequest } = report;
  if (!impact || !impactGraph || impact.impacted.length === 0)
    return (
      <EmptyState
        title={
          impact || !report.progress
            ? 'No impact map for this commit'
            : 'The change is still being read'
        }
        description={
          impact
            ? 'None of the changed files is part of a mapped component.'
            : report.progress
              ? 'The map appears here as soon as both sides of the change have been compared.'
              : 'This commit has not been analysed.'
        }
      />
    );

  const changed = impact.impacted.filter((n) => n.distance === 0).length;
  const dependents = impact.impacted.length - changed;
  const repositories = new Set(impactGraph.nodes.map((n) => n.repoKey).filter(Boolean)).size;
  const check = checkAt(report, selected);
  const limits = [...impact.limitations, ...(plan?.notes ?? [])];

  return (
    <div className="space-y-8">
      <div className="grid gap-x-6 gap-y-4 xl:grid-cols-[minmax(0,1fr)_23rem]">
        <div className="relative min-w-0">
          <CrossingScene
            report={report}
            selected={selected || null}
            onSelect={(id) => setSelected(id ?? '')}
            className="h-[26rem] sm:h-[32rem] xl:h-[35rem]"
          />
          {(check || selected === PRODUCTION_ID) && (
            <CheckCard
              report={report}
              check={check ?? null}
              onClose={() => setSelected('')}
              className="sm:absolute sm:right-0 sm:bottom-2 sm:w-80"
            />
          )}
        </div>
        <div className="flex min-h-0 flex-col overflow-hidden rounded-lg border border-line bg-surface xl:h-[35rem]">
          <div className="border-b border-line px-4 py-3">
            <h2 className="text-[0.9375rem] leading-6 font-semibold">
              {pluralize(changed, 'part')} changed, {dependents} more{' '}
              {dependents === 1 ? 'depends' : 'depend'} on {changed === 1 ? 'it' : 'them'}
            </h2>
            <p className="text-sm text-ink-muted">
              Across {pluralize(repositories, 'repository', 'repositories')}. Choose one to see why
              it is here.
            </p>
          </div>
          <HopList
            report={report}
            selected={selected || null}
            onSelect={(id) => setSelected(id ?? '')}
          />
        </div>
      </div>

      {limits.length > 0 && (
        <div className="flex gap-3 border-l-2 border-warning py-0.5 pl-4 text-sm">
          <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0 text-warning-fg" />
          <div>
            <h2 className="font-semibold">What this map cannot show</h2>
            {limits.map((text) => (
              <p key={text} className="mt-0.5 text-ink-4">
                {text}
              </p>
            ))}
          </div>
        </div>
      )}

      <div className="grid items-start gap-6 lg:grid-cols-2">
        <section aria-labelledby="pr-description">
          <h2 id="pr-description" className="text-[0.9375rem] font-semibold">
            From the author
          </h2>
          {pullRequest.body.split(/\n{2,}/).map((paragraph) => (
            <p key={paragraph} className="mt-2 max-w-[68ch] text-ink-3">
              <Cited evidence={[]}>{paragraph}</Cited>
            </p>
          ))}
        </section>
        <Panel title={pluralize(changes.length, 'file')} padded={false}>
          <FileList files={changes} />
        </Panel>
      </div>
    </div>
  );
}
