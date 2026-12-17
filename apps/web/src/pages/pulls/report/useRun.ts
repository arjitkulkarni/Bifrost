import { useState } from 'react';
import { toast } from 'sonner';
import { isConflict, useRerunValidation } from '@/data/hooks';
import type { PullRequestReport } from '@/data/types';
import { errorMessage } from '@/lib/api';

export interface Run {
  start: () => void;
  isStarting: boolean;
  /** Why the last attempt for this commit did not start, where a page has a place to say it. */
  refusal: string | null;
  dismiss: () => void;
}

/**
 * Starts a run and knows what to do when it is refused. A branch that is gone needs a person, so
 * that reason stays on the page until it is dismissed. Without a place for it, it is a toast.
 */
export function useRun({ pullRequest, progress }: PullRequestReport, keepsRefusal: boolean): Run {
  const { id, headSha } = pullRequest;
  const rerun = useRerunValidation(id);
  const [refused, setRefused] = useState<{ headSha: string; why: string } | null>(null);
  return {
    start: () => {
      setRefused(null);
      rerun.mutate(undefined, {
        onError: (error) => {
          const why = errorMessage(error);
          // By now the page was read again and shows the run, or the end, that was in the way.
          if (isConflict(error) || !keepsRefusal)
            toast.warning('The checks were not started', { description: why });
          else setRefused({ headSha, why });
        },
      });
    },
    isStarting: rerun.isPending,
    refusal: !progress && refused?.headSha === headSha ? refused.why : null,
    dismiss: () => setRefused(null),
  };
}
