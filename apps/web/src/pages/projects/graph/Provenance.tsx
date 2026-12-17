import { Info } from 'lucide-react';
import type { ProjectGraphDTO } from '@bifrost/shared';
import { formatDateTime, formatRelativeTime, pluralize, shortSha } from '@/lib/format';
import { repoName } from './parts';

/** Where the graph came from and what it cannot see. */
export function Provenance({ data, hiddenCount }: { data: ProjectGraphDTO; hiddenCount: number }) {
  const { stats, limitations, snapshots, generatedAt } = data;
  const commits = Object.entries(snapshots);
  return (
    <div className="mt-4 grid gap-x-10 gap-y-3 text-[0.8125rem] leading-5 text-ink-muted lg:grid-cols-2">
      <div className="space-y-1">
        <p>
          {pluralize(stats.nodes, 'node')} and {pluralize(stats.edges, 'link')}
          {generatedAt && (
            <>
              , built{' '}
              <time dateTime={generatedAt} title={formatDateTime(generatedAt)}>
                {formatRelativeTime(generatedAt)}
              </time>
            </>
          )}
          {commits.length > 0 && ' from '}
          {commits.map(([repo, sha], i) => (
            <span key={repo} className="whitespace-nowrap">
              {i > 0 && ', '}
              {repoName(repo)} <span className="font-mono text-xs">{shortSha(sha)}</span>
            </span>
          ))}
          .
        </p>
        {hiddenCount > 0 && (
          <p>
            {pluralize(hiddenCount, 'part')} hidden. Links that pass through a hidden part are
            joined up, so the reach of a change stays the same.
          </p>
        )}
      </div>
      {limitations.length > 0 && (
        <div className="flex gap-2">
          <Info aria-hidden className="mt-0.5 size-3.5 shrink-0" />
          <div className="min-w-0">
            <p className="font-medium text-ink-3">What this map cannot see for certain</p>
            <ul className="mt-0.5 space-y-0.5">
              {limitations.map((text) => (
                <li key={text} className="break-words">
                  {text}
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}
    </div>
  );
}
