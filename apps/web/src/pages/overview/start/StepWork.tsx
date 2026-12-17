import { useState, type ReactNode } from 'react';
import { GitPullRequest, Plus } from 'lucide-react';
import { Link } from 'react-router';
import type { ProjectDTO, RepositoryDTO } from '@bifrost/shared';
import { useHasRole, useIsAdmin } from '@/components/domain/permissions';
import { Button } from '@/components/ui';
import { ConnectRepositoryDialog } from '../../projects/ConnectRepositoryDialog';
import { CreateProjectDialog } from '../../projects/CreateProjectDialog';
import { AnalyseDialog } from '../../pulls/AnalyseDialog';
import { ENOUGH_REPOSITORIES, isRead, isReading } from './steps';
import { WhoCan } from './WhoCan';

/** What each step to the first decision is for, and the one thing to press in it. */

const Action = ({ children }: { children: ReactNode }) => <div className="mt-3.5">{children}</div>;

const LINK = 'font-medium break-words text-accent-fg underline-offset-4 hover:underline';

export function ProjectLink({ project, total }: { project: ProjectDTO; total: number }) {
  return (
    <p>
      <Link to={`/app/projects/${project.id}`} className={LINK}>
        {project.name}
      </Link>
      {total > 1 && (
        <>
          , one of{' '}
          <Link to="/app/projects" className={LINK}>
            {total} projects
          </Link>
        </>
      )}
    </p>
  );
}

export function CreateProject() {
  const isAdmin = useIsAdmin();
  return (
    <>
      <p>It groups the repositories that ship together. One risk policy holds for all of them.</p>
      <Action>
        {isAdmin ? <CreateProjectDialog /> : <WhoCan what="Creating a project" minimum="admin" />}
      </Action>
    </>
  );
}

export function ConnectRepositories({
  projectId,
  repositories,
}: {
  projectId: string | null;
  repositories: readonly RepositoryDTO[];
}) {
  const [open, setOpen] = useState(false);
  const isAdmin = useIsAdmin();
  const missing = ENOUGH_REPOSITORIES - repositories.length;
  // All that is missing is that they are read, and the lines above say how far that is.
  if (missing <= 0 && repositories.some(isReading)) return null;
  return (
    <>
      {missing > 0 && (
        <p>
          {repositories.length === 0
            ? 'One that offers something and one that uses it, such as an API and its web app. What breaks between two repositories is what nobody sees by looking at one.'
            : 'Now the other side: what uses this repository, or what it uses. With one alone, a break in between stays invisible.'}
        </p>
      )}
      {projectId && (
        <Action>
          {isAdmin ? (
            <Button
              variant={missing > 0 ? 'primary' : 'secondary'}
              icon={<Plus aria-hidden />}
              onClick={() => setOpen(true)}
            >
              {repositories.length === 0
                ? 'Connect a repository'
                : missing > 0
                  ? 'Connect the other repository'
                  : 'Connect another repository'}
            </Button>
          ) : (
            <WhoCan what="Connecting a repository" minimum="admin" />
          )}
          <ConnectRepositoryDialog projectId={projectId} open={open} onOpenChange={setOpen} />
        </Action>
      )}
    </>
  );
}

export function AnalyseChange({
  projectId,
  repositories,
  primary,
}: {
  projectId: string | undefined;
  repositories: readonly RepositoryDTO[];
  /** It is the step to take now. Before that it is possible as well, but not the way to go. */
  primary: boolean;
}) {
  const [open, setOpen] = useState(false);
  const canAnalyse = useHasRole('developer');
  const reporting = repositories.filter((r) => r.webhookStatus === 'active').map((r) => r.fullName);
  return (
    <>
      <p>
        Choose an open pull request, or a branch of a local repository. Bifröst follows the change
        through every connected repository and runs the checks that say something about it.
      </p>
      {reporting.length > 0 && (
        <p className="mt-2 [overflow-wrap:anywhere]">
          New pull requests of {new Intl.ListFormat('en').format(reporting)} are analysed by
          themselves.
        </p>
      )}
      {/* A change is compared with what was read, so there has to be something. */}
      {repositories.some(isRead) && (
        <Action>
          {canAnalyse ? (
            <Button
              variant={primary ? 'primary' : 'secondary'}
              icon={<GitPullRequest aria-hidden />}
              onClick={() => setOpen(true)}
            >
              Analyse a change
            </Button>
          ) : (
            <WhoCan what="Analysing a change" minimum="developer" />
          )}
          <AnalyseDialog projectId={projectId} open={open} onOpenChange={setOpen} />
        </Action>
      )}
    </>
  );
}
