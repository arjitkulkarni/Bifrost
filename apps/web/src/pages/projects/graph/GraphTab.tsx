import { useMemo, useState } from 'react';
import type { ComponentDTO, ProjectGraphDTO, RepositoryDTO } from '@bifrost/shared';
import { ErrorState, Skeleton } from '@/components/ui';
import { useComponents, useProjectGraph, useRepositories } from '@/data/hooks';
import { cn } from '@/lib/cn';
import { GraphInspector } from './GraphInspector';
import { GraphMap } from './GraphMap';
import { GraphTable } from './GraphTable';
import { GraphToolbar } from './GraphToolbar';
import { BehindNotes, NoGraph } from './NoGraph';
import { PART_KINDS, type Part } from './parts';
import { Provenance } from './Provenance';
import { useGraphView } from './useGraphView';

interface GraphTabProps {
  projectId: string;
  /** Opens the dialog that connects a repository. */
  onConnect: () => void;
}

export function GraphTab({ projectId, onConnect }: GraphTabProps) {
  const graph = useProjectGraph(projectId);
  const components = useComponents(projectId);
  const repositories = useRepositories(projectId);
  const failed = [graph, components, repositories].find((q) => q.isError);
  if (failed)
    return (
      <ErrorState
        title="Could not load the graph"
        error={failed.error}
        onRetry={() => void failed.refetch()}
      />
    );
  if (!graph.data || !components.data || !repositories.data)
    return (
      <div aria-busy>
        <Skeleton className="h-[34rem] w-full rounded-lg" />
      </div>
    );
  const hasParts = graph.data.graph.nodes.some((n) =>
    (PART_KINDS as readonly string[]).includes(n.kind),
  );
  // After the last repository is gone, the graph of before can still be on its way out.
  if (!hasParts || repositories.data.length === 0)
    return (
      <NoGraph
        projectId={projectId}
        repositories={repositories.data}
        limitations={graph.data.limitations}
        onConnect={onConnect}
      />
    );
  return (
    <>
      <BehindNotes repositories={repositories.data} snapshots={graph.data.snapshots} />
      <Graph data={graph.data} components={components.data} repositories={repositories.data} />
    </>
  );
}

interface GraphProps {
  data: ProjectGraphDTO;
  components: ComponentDTO[];
  repositories: RepositoryDTO[];
}

/** The file of a part at the commit that the graph was built from. */
function useFileLinks({ snapshots }: ProjectGraphDTO, repositories: readonly RepositoryDTO[]) {
  return useMemo(() => {
    const urls = new Map(repositories.map((r) => [r.repoKey, r.htmlUrl]));
    return ({ repoKeys: [repoKey = ''], file }: Part): string | null => {
      const [url, sha] = [urls.get(repoKey), snapshots[repoKey]];
      return url && sha && file
        ? `${url}/blob/${sha}/${file.split('/').map(encodeURIComponent).join('/')}`
        : null;
    };
  }, [snapshots, repositories]);
}

function Graph({ data, components, repositories }: GraphProps) {
  const view = useGraphView(data, components);
  const hrefOf = useFileLinks(data, repositories);
  const [pointed, setPointed] = useState<string | null>(null);
  const hiddenCount = [...view.parts.values()].filter((p) => view.hidden.has(p.kind)).length;
  // On a phone the results of a search are below the map, out of sight. They take its place.
  const isSearching = view.query !== '' && !view.selected;
  return (
    <>
      <div className="overflow-hidden rounded-lg border border-line bg-surface">
        <GraphToolbar view={view} />
        <div className="grid lg:h-[38rem] lg:grid-cols-[minmax(0,1fr)_21rem]">
          <div className={cn('relative min-h-0 min-w-0', isSearching && 'max-lg:hidden')}>
            {view.mode === 'map' ? (
              <GraphMap view={view} pointed={pointed} />
            ) : (
              <GraphTable view={view} />
            )}
          </div>
          <aside
            aria-label={view.selected ? 'What depends on the selected part' : 'Parts of the graph'}
            className={cn(
              'flex min-h-0 min-w-0 flex-col border-t border-line lg:border-t-0 lg:border-l',
              isSearching && 'max-lg:border-t-0',
            )}
          >
            <GraphInspector view={view} onPoint={setPointed} hrefOf={hrefOf} />
          </aside>
        </div>
      </div>
      <Provenance data={data} hiddenCount={view.mode === 'map' ? hiddenCount : 0} />
    </>
  );
}
