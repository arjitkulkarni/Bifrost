import { CircleAlert, CircleCheck } from 'lucide-react';
import { Link } from 'react-router';
import { toast } from 'sonner';
import type { RepositoryDTO } from '@bifrost/shared';
import { useHasRole } from '@/components/domain/permissions';
import { Button, Spinner } from '@/components/ui';
import { useSyncRepository } from '@/data/hooks';
import type { PullRequestReport } from '@/data/types';
import { errorMessage } from '@/lib/api';
import { reportPath } from '../../pulls/report/links';
import { StepText } from '../../pulls/report/NextStepBar';
import { isRead, isReading } from './steps';

/** A connected repository, and whether it was read. A failure comes with its reason and a retry. */
export function RepositoryLine({ repository }: { repository: RepositoryDTO }) {
  const { id, projectId, fullName, syncError } = repository;
  const sync = useSyncRepository();
  const canRead = useHasRole('developer');
  const reading = isReading(repository) || sync.isPending;
  // A repository that was read before keeps its place on the map when reading it again fails.
  const failed = !reading && syncError;
  const again = () =>
    sync.mutate(
      { projectId, repositoryId: id },
      {
        onError: (error) =>
          toast.error(`${fullName} was not read again`, { description: errorMessage(error) }),
      },
    );
  return (
    <li className="flex gap-2">
      <span aria-hidden className="mt-1 grid size-4 shrink-0 place-items-center">
        {reading ? (
          <Spinner className="text-accent-fg" />
        ) : failed ? (
          <CircleAlert className="size-4 text-warning-fg" />
        ) : (
          <CircleCheck className="size-4 text-success-fg" />
        )}
      </span>
      <div className="min-w-0 flex-1">
        <span className="font-medium break-words text-ink">{fullName}</span>{' '}
        <span className="text-ink-muted">
          {reading ? 'is being read' : isRead(repository) ? 'is read' : 'could not be read'}
        </span>
        {failed && (
          <>
            <p className="mt-0.5 [overflow-wrap:anywhere] text-ink-4">{failed}</p>
            {canRead && (
              <Button size="sm" className="mt-2" onClick={again}>
                Read it again
              </Button>
            )}
          </>
        )}
      </div>
    </li>
  );
}

/** A pull request on the way to its first decision. */
export function RunLine({ report }: { report: PullRequestReport }) {
  const { id, title, repoFullName, number } = report.pullRequest;
  return (
    <li>
      <Link
        to={reportPath(id)}
        className="font-medium text-pretty text-ink underline-offset-4 hover:underline"
      >
        {title}
      </Link>
      <p className="text-[0.8125rem] leading-5 text-ink-muted">
        {repoFullName}#{number}
      </p>
      <div className="mt-1.5">
        <StepText report={report} />
      </div>
    </li>
  );
}
