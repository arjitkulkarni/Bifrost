import { lazy, Suspense, useMemo, type ReactNode } from 'react';
import type { RepositoryDTO } from '@bifrost/shared';
import { useComponents, useProjectGraph, useRepositories } from '@/data/hooks';
import { cn } from '@/lib/cn';
import { sayWhatWasFound } from './links';
import { buildShores } from './shoreScene';

const ImpactScene = lazy(() => import('@/scene'));

const NONE: never[] = [];

export interface ShoresProps {
  /** Null while there is no project. The shores then stand for any two repositories. */
  projectId: string | null;
  /** Replaces the sentence about what was found between the repositories. */
  caption?: ReactNode;
  /** Must give the scene a height. */
  sceneClassName: string;
  className?: string;
}

/** The repositories of a project as the shores of a bridge, and what was found between them. */
export function Shores({ projectId, caption, sceneClassName, className }: ShoresProps) {
  const repositories = useRepositories(projectId).data ?? NONE;
  const components = useComponents(projectId).data ?? NONE;
  const graph = useProjectGraph(projectId).data;
  const scene = useMemo(
    () => buildShores(repositories, graph, components),
    [repositories, graph, components],
  );
  return (
    <div className={className}>
      <div
        className={cn(
          // The scene has its own words for checks and gates. Nothing was checked here: the raised
          // bridge says that no way across is known, and the labels of the towers say why.
          "[&_[data-node='#gate']]:hidden [&_[data-node]>.text-2xs]:hidden",
          sceneClassName,
        )}
      >
        <Suspense fallback={null}>
          <ImpactScene
            mode="panel"
            nodes={scene.nodes}
            edges={scene.edges}
            layers={scene.layers}
            origin={null}
            ariaLabel={describe(repositories, scene.connected)}
          />
        </Suspense>
      </div>
      <p
        aria-live="polite"
        className="mx-auto mt-2 min-h-12 max-w-[62ch] text-center text-sm text-ink-muted"
      >
        {caption ?? sayWhatWasFound(repositories, graph)}
      </p>
    </div>
  );
}

const describe = (repositories: readonly RepositoryDTO[], connected: boolean) =>
  repositories.length === 0
    ? 'Two shores with a raised drawbridge between them'
    : `${repositories.map((r) => r.fullName).join(' and ')} as shores of a bridge that is ${connected ? 'down' : 'raised'}`;
