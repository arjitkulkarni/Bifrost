import { useState } from 'react';
import { Link, useParams } from 'react-router';
import type { ProjectDTO, RiskPolicy } from '@bifrost/shared';
import { usePageTitle } from '@/app/pageTitle';
import {
  Button,
  DecisionBadge,
  ErrorState,
  PageHeader,
  Skeleton,
  Tabs,
  type TabItem,
} from '@/components/ui';
import { isWorkspaceError, useProject } from '@/data/hooks';
import { formatDate, pluralize } from '@/lib/format';
import { ComponentsTab } from './ComponentsTab';
import { ConnectRepositoryDialog } from './ConnectRepositoryDialog';
import { GraphTab } from './graph/GraphTab';
import { LeaveGuard } from './policy/LeaveGuard';
import { PolicyTab } from './policy/PolicyTab';
import { RepositoriesTab } from './RepositoriesTab';

type Section = 'graph' | 'repositories' | 'components' | 'policy';

export default function ProjectPage() {
  const { id } = useParams();
  const project = useProject(id);
  usePageTitle(project.data?.name);

  if (project.isError) {
    const missing = isWorkspaceError(project.error) && project.error.code === 'not_found';
    return (
      <>
        <PageHeader title="Project" back={{ to: '/app/projects', label: 'Projects' }} />
        <ErrorState
          title={missing ? 'There is no project at this address' : 'Could not load this project'}
          error={project.error}
          onRetry={missing ? undefined : project.refetch}
          action={
            missing && (
              <Button asChild size="sm">
                <Link to="/app/projects">See all projects</Link>
              </Button>
            )
          }
        />
      </>
    );
  }
  if (!project.data) return <Loading />;
  // Keyed, so that an unsaved policy draft never follows the visitor into another project.
  return <Project key={project.data.id} project={project.data} />;
}

function Project({ project }: { project: ProjectDTO }) {
  // Lives above the tabs: looking something up in the graph must not throw the draft away.
  const [draft, setDraft] = useState<RiskPolicy | null>(null);
  const [isConnecting, setConnecting] = useState(false);
  const sections: Array<TabItem<Section>> = [
    { value: 'graph', label: 'Graph' },
    { value: 'repositories', label: 'Repositories', count: project.repositoryCount },
    { value: 'components', label: 'Components', count: project.componentCount },
    {
      value: 'policy',
      label: (
        <>
          Policy
          {draft && (
            <span className="text-xs font-normal text-warning-fg">
              <span className="sr-only">, </span>unsaved
            </span>
          )}
        </>
      ),
    },
  ];
  return (
    <>
      <PageHeader
        // A visitor can type a name without spaces, and it must not widen the page.
        className="wrap-anywhere"
        title={project.name}
        description={project.description || undefined}
        back={{ to: '/app/projects', label: 'Projects' }}
        meta={
          <>
            <Link
              to={`/app/pull-requests?project=${project.id}&state=open`}
              className="text-ink-3 underline-offset-4 hover:text-ink hover:underline"
            >
              {pluralize(project.openPullRequests, 'open pull request')}
            </Link>
            <span>Created {formatDate(project.createdAt)}</span>
            {project.lastDecision && (
              <span className="inline-flex items-center gap-2">
                Latest decision <DecisionBadge decision={project.lastDecision} />
              </span>
            )}
          </>
        }
      />
      <Tabs label="Project sections" param="tab" items={sections}>
        {(active) => {
          if (active === 'graph')
            return <GraphTab projectId={project.id} onConnect={() => setConnecting(true)} />;
          if (active === 'repositories')
            return <RepositoriesTab projectId={project.id} onConnect={() => setConnecting(true)} />;
          if (active === 'components') return <ComponentsTab project={project} />;
          return <PolicyTab project={project} draft={draft} onDraftChange={setDraft} />;
        }}
      </Tabs>
      <LeaveGuard active={draft !== null} />
      <ConnectRepositoryDialog
        projectId={project.id}
        open={isConnecting}
        onOpenChange={setConnecting}
      />
    </>
  );
}

function Loading() {
  return (
    <div aria-busy>
      <PageHeader title="Project" back={{ to: '/app/projects', label: 'Projects' }} />
      <Skeleton className="h-10 w-96 max-w-full" />
      <Skeleton className="mt-5 h-[34rem] rounded-lg" />
    </div>
  );
}
