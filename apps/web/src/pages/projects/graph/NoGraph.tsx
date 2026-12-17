import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { CircleX, Link2, RotateCw } from 'lucide-react';
import type { RepositoryDTO } from '@bifrost/shared';
import { RoleNote, useHasRole, useIsAdmin } from '@/components/domain/permissions';
import { Button, EmptyState, Spinner } from '@/components/ui';
import { isBeingRead, useIsLive, useProjects } from '@/data/hooks';
import { Notice } from '@/pages/settings/Notice';
import { OwnProjects } from '../OwnProjects';
import { useReadAgain } from '../useReadAgain';

const FRAME = 'rounded-lg border border-dashed border-(--ui-control-line)';

interface NoGraphProps {
  projectId: string;
  repositories: readonly RepositoryDTO[];
  limitations: readonly string[];
  onConnect: () => void;
}

/** Why there is no map, and what brings it about. */
export function NoGraph({ projectId, repositories, limitations, onConnect }: NoGraphProps) {
  const isLive = useIsLive();
  if (repositories.length === 0)
    return isLive ? <NothingConnected onConnect={onConnect} /> : <EmptySample id={projectId} />;

  const names = (list: readonly RepositoryDTO[]) => list.map((r) => r.fullName).join(' and ');
  const reading = repositories.filter(isBeingRead);
  if (reading.length > 0)
    return (
      <div role="status" aria-busy>
        <EmptyState
          className={FRAME}
          icon={<Spinner />}
          title={`Reading ${names(reading)}`}
          description="Its default branch is searched for files, endpoints, collections, tests and calls between repositories. The map appears here when that is done."
        />
      </div>
    );

  const failed = repositories.filter((r) => r.syncError);
  if (failed.length > 0)
    return <ReadingFailed projectId={projectId} failed={failed} names={names(failed)} />;

  return (
    <EmptyState
      className={FRAME}
      title={`Nothing was found to map in ${names(repositories)}`}
      description={
        <>
          <p>
            Bifröst maps JavaScript and TypeScript: files, Express endpoints, MongoDB collections
            and the calls between them.
          </p>
          {limitations.map((text) => (
            <p key={text} className="mt-1">
              {text}
            </p>
          ))}
        </>
      }
      action={<ToRepositories />}
    />
  );
}

const ToRepositories = ({ children = 'See the repositories' }: { children?: ReactNode }) => (
  <Button asChild size="sm">
    <Link to="?tab=repositories">{children}</Link>
  </Button>
);

function NothingConnected({ onConnect }: { onConnect: () => void }) {
  const isAdmin = useIsAdmin();
  return (
    <EmptyState
      className={FRAME}
      icon={<Link2 aria-hidden />}
      title="No repository is connected"
      description="Connect the repositories that ship together, such as an API and the app that calls it. The map shows what a change in one of them reaches in the other."
      action={
        isAdmin ? (
          <Button variant="primary" size="sm" onClick={onConnect}>
            Connect a repository
          </Button>
        ) : (
          <RoleNote what="Connecting a repository" />
        )
      }
    />
  );
}

/** A project that was created in the sample. Nothing can be connected to it there. */
function EmptySample({ id }: { id: string }) {
  const projects = useProjects();
  const example = projects.data?.find((p) => p.id !== id && p.repositoryCount > 0);
  return (
    <EmptyState
      className={FRAME}
      title="This project has no repositories"
      description="The sample works without a server, so nothing can be connected to it. Your own organisation can read real repositories."
      action={
        <>
          <OwnProjects />
          {example && (
            <Button asChild size="sm">
              <Link to={`/app/projects/${example.id}`}>See the map of {example.name}</Link>
            </Button>
          )}
        </>
      }
    />
  );
}

function ReadingFailed({
  projectId,
  failed,
  names,
}: {
  projectId: string;
  failed: readonly RepositoryDTO[];
  names: string;
}) {
  const again = useReadAgain(projectId);
  const canSync = useHasRole('developer');
  return (
    <EmptyState
      className={FRAME}
      icon={<CircleX aria-hidden className="text-danger-fg" />}
      title={`${names} could not be read`}
      description={failed.map((r) => (
        <p key={r.id} className="mt-1 wrap-anywhere">
          {r.syncError}
        </p>
      ))}
      action={
        <>
          {canSync && (
            <Button
              variant="primary"
              size="sm"
              icon={<RotateCw aria-hidden />}
              loading={again.isPending}
              onClick={() => again.read(failed[0]!)}
            >
              Read again
            </Button>
          )}
          <ToRepositories />
        </>
      }
    />
  );
}

/** The map is there but lacks something: a repository that failed or is still being read. */
export function BehindNotes({
  repositories,
  snapshots,
}: {
  repositories: readonly RepositoryDTO[];
  snapshots: Readonly<Record<string, string>>;
}) {
  const failed = repositories.filter((r) => r.syncError);
  const reading = repositories.filter(isBeingRead);
  if (failed.length === 0 && reading.length === 0) return null;
  return (
    <div className="mb-4 space-y-2">
      {reading.length > 0 && (
        <Notice role="status">
          Reading {reading.map((r) => r.fullName).join(' and ')}. The map follows when that is done.
        </Notice>
      )}
      {failed.map((r) => (
        <Notice
          key={r.id}
          tone="warning"
          title={
            snapshots[r.repoKey]
              ? `${r.fullName} is shown as it was at the last successful reading`
              : `${r.fullName} is missing on this map`
          }
        >
          {r.syncError}{' '}
          <Link
            to="?tab=repositories"
            className="font-medium text-accent-fg underline-offset-4 hover:underline"
          >
            See the repositories
          </Link>
        </Notice>
      ))}
    </div>
  );
}
