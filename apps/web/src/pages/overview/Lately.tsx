import { useEffect, useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useReleases, useWorkspaceView } from '@/data/hooks';
import { rootKey } from '@/data/source';
import { cn } from '@/lib/cn';
import { Health } from './Health';
import { RecentReleases, SHOWN } from './RecentReleases';
import type { OpenReports } from './useOpenReports';

/**
 * Below the queue: what went out last, and whether the process is healthy. Before the first release
 * there is nothing to list, so the numbers take the width and the releases become one line.
 */
export function Lately({ open }: { open: OpenReports }) {
  useKeepUpWith(open);
  const releases = useReleases({ pageSize: SHOWN });
  const none = releases.data?.total === 0;
  return (
    <div
      className={cn(
        'mt-14 grid items-start gap-x-14 gap-y-12',
        !none && 'lg:grid-cols-[minmax(0,1fr)_22rem]',
      )}
    >
      {none ? (
        <>
          <Health wide />
          <RecentReleases releases={releases} />
        </>
      ) : (
        <>
          <RecentReleases releases={releases} />
          <Health />
        </>
      )}
    </div>
  );
}

/**
 * Releases and numbers follow from pull requests and are not asked for regularly. When one is
 * decided or merged while this page is open, they are read again, or the page would contradict
 * itself.
 */
function useKeepUpWith({ loading, total, reports }: OpenReports): void {
  const client = useQueryClient();
  const view = useWorkspaceView();
  const state = loading
    ? null
    : [
        total,
        ...reports.map(({ pullRequest: p }) => `${p.id} ${p.headSha} ${p.decision}`).sort(),
      ].join();
  const before = useRef(state);
  useEffect(() => {
    const changed = before.current !== null && before.current !== state;
    before.current = state;
    if (!changed || view.kind !== 'live') return;
    for (const name of ['releases', 'analytics'])
      void client.invalidateQueries({ queryKey: [...rootKey(view), name] });
  }, [client, state, view]);
}
