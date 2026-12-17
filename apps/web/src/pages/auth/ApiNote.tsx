import { useQuery } from '@tanstack/react-query';
import { DatabaseZap, Unplug } from 'lucide-react';
import { api } from '@/lib/api';

/** The part of GET /api/v1/meta that matters before creating an account. */
interface ApiMeta {
  features: { inMemoryDatabase: boolean };
}

export function useApiMeta() {
  return useQuery({
    queryKey: ['api-meta'],
    queryFn: ({ signal }) => api.get<ApiMeta>('/meta', { signal }),
    staleTime: 5 * 60_000,
    retry: false,
  });
}

/** Says what the API will do with an account. Silent when there is nothing unusual to say. */
export function ApiNote() {
  const { data, isError } = useApiMeta();
  const note = isError
    ? {
        icon: Unplug,
        text: 'The API is not answering, so accounts do not work right now. The sample workspace does.',
      }
    : data?.features.inMemoryDatabase
      ? {
          icon: DatabaseZap,
          text: 'This API keeps accounts in an in-memory database. They are erased each time it restarts.',
        }
      : null;

  return (
    <div role="status">
      {note && (
        <p className="flex animate-fade-in gap-2.5 text-[0.8125rem] leading-5 text-ink-muted">
          <note.icon aria-hidden className="mt-0.5 size-4 shrink-0" />
          {note.text}
        </p>
      )}
    </div>
  );
}
