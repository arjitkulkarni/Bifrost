import { toast } from 'sonner';
import type { RepositoryDTO } from '@bifrost/shared';
import { useSyncRepository } from '@/data/hooks';
import { errorMessage } from '@/lib/api';

/**
 * Reads the default branch of a repository again and says what came of it. The answer can take a
 * while, so it is told in a toast: the page it was asked on may be gone by then.
 */
export function useReadAgain(projectId: string) {
  const sync = useSyncRepository();

  const read = async ({ id, fullName }: RepositoryDTO): Promise<void> => {
    try {
      const now = await sync.mutateAsync({ projectId, repositoryId: id });
      if (!now) toast(`${fullName} is no longer connected to this project`);
      else if (now.syncError)
        toast.error(`${fullName} could not be read`, { description: now.syncError });
      else if (now.finished) toast.success(`${fullName} was read. The map is up to date.`);
      else toast(`Still reading ${fullName}. This page follows when it is done.`);
    } catch (error) {
      toast.error(`${fullName} was not read again`, { description: errorMessage(error) });
    }
  };

  return {
    read: (repository: RepositoryDTO) => void read(repository),
    isPending: sync.isPending,
    /** The repository that is being read, when there are several buttons. */
    readingId: sync.isPending ? sync.variables.repositoryId : null,
  };
}
