import { ArrowRight } from 'lucide-react';
import { Link } from 'react-router';
import type { Decision, ProjectDTO } from '@bifrost/shared';
import { DecisionBadge, EmptyState, ErrorState, PageHeader, Skeleton } from '@/components/ui';
import { useComponents, useProjectGraph, useProjects, usePullRequests } from '@/data/hooks';
import { pluralize } from '@/lib/format';
import { CreateProjectDialog } from './CreateProjectDialog';
import { GraphGlyph } from './GraphGlyph';

/** Worst first: what stops a release is what the list is read for. */
const DECISIONS: readonly Decision[] = ['BLOCKED', 'INCOMPLETE', 'READY_WITH_WARNINGS', 'READY'];

export default function ProjectsPage() {
  const projects = useProjects();
  return (
    <>
      <PageHeader
        title="Projects"
        description="Repositories that ship together, the map between them, and the policy that decides."
        actions={<CreateProjectDialog />}
      />
      {projects.isError ? (
        <ErrorState
          title="Could not load the projects"
          error={projects.error}
          onRetry={projects.refetch}
        />
      ) : !projects.data ? (
        <div aria-busy className="space-y-4">
          <Skeleton className="h-44 rounded-lg" />
          <Skeleton className="h-44 rounded-lg" />
        </div>
      ) : projects.data.length === 0 ? (
        <EmptyState
          title="No projects yet"
          description="Create the first one to set a risk policy."
          action={<CreateProjectDialog />}
        />
      ) : (
        <ul className="-mx-4 divide-y divide-line border-y border-line">
          {projects.data.map((project) => (
            <ProjectRow key={project.id} project={project} />
          ))}
        </ul>
      )}
    </>
  );
}

function ProjectRow({ project }: { project: ProjectDTO }) {
  const graph = useProjectGraph(project.id);
  const components = useComponents(project.id);
  const open = usePullRequests({ projectId: project.id, state: 'open', pageSize: 100 });
  const counts = DECISIONS.map(
    (d) => [d, open.data?.items.filter((p) => p.decision === d).length ?? 0] as const,
  ).filter(([, count]) => count > 0);
  return (
    <li className="group relative grid gap-x-10 gap-y-5 px-4 py-6 transition-colors duration-150 hover:bg-surface sm:grid-cols-[minmax(0,1fr)_17rem] lg:grid-cols-[minmax(0,1fr)_14rem_18rem] lg:items-center">
      <div className="min-w-0 wrap-anywhere max-lg:sm:col-start-1">
        <h2 className="text-lg font-semibold">
          <Link
            to={`/app/projects/${project.id}`}
            // The whole row opens the project; links inside it sit above this layer.
            className="after:absolute after:inset-0 focus-visible:outline-none focus-visible:after:rounded-lg focus-visible:after:outline-2 focus-visible:after:outline-accent"
          >
            {project.name}
            <ArrowRight
              aria-hidden
              className="ml-2 inline size-4 -translate-x-1 text-accent-fg opacity-0 transition-[opacity,translate] duration-200 ease-out-soft group-focus-within:translate-x-0 group-focus-within:opacity-100 group-hover:translate-x-0 group-hover:opacity-100"
            />
          </Link>
        </h2>
        {project.description && (
          <p className="mt-1 max-w-[56ch] text-sm leading-6 text-ink-4">{project.description}</p>
        )}
        <p className="mt-3 text-[0.8125rem] text-ink-muted">
          {pluralize(project.repositoryCount, 'repository', 'repositories')},{' '}
          {pluralize(project.componentCount, 'component')},{' '}
          <span className="font-mono text-xs">{project.policy.version}</span>
        </p>
      </div>
      <div className="max-lg:sm:col-start-1">
        <p className="text-[0.8125rem] text-ink-muted">
          {pluralize(project.openPullRequests, 'open pull request')}
        </p>
        {counts.length > 0 && (
          <ul className="mt-2 space-y-1.5">
            {counts.map(([decision, count]) => (
              <li key={decision} className="flex items-center gap-2.5">
                <span className="nums w-3 text-right text-sm font-semibold text-ink">{count}</span>
                <DecisionBadge decision={decision} />
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="max-lg:sm:col-start-2 max-lg:sm:row-span-2 max-lg:sm:row-start-1">
        {graph.data && components.data ? (
          graph.data.graph.nodes.length > 0 ? (
            <GraphGlyph data={graph.data} components={components.data} />
          ) : (
            <p className="text-[0.8125rem] leading-5 text-ink-muted">
              No repository connected, so there is no graph yet.
            </p>
          )
        ) : (
          <Skeleton className="h-28" />
        )}
      </div>
    </li>
  );
}
