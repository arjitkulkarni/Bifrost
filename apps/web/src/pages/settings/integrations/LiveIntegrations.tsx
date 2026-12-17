import { ErrorState, Skeleton } from '@/components/ui';
import { useAllRepositories, useIntegrations } from '@/data/hooks';
import { GithubSection } from './GithubSection';
import { VercelSection } from './VercelSection';
import { XaiSection } from './XaiSection';

/** The services of the signed-in organisation, as the API has last seen them. */
export function LiveIntegrations() {
  const integrations = useIntegrations();
  // Only says how much depends on a connection, so the page does not wait for it.
  const repositories = useAllRepositories();

  if (integrations.isError) {
    return (
      <ErrorState
        title="Could not load the integrations"
        error={integrations.error}
        onRetry={() => void integrations.refetch()}
      />
    );
  }
  if (!integrations.data) {
    return (
      <div aria-busy className="space-y-6">
        <Skeleton className="h-72" />
        <Skeleton className="h-40" />
        <Skeleton className="h-40" />
      </div>
    );
  }
  const of = (provider: string) => integrations.data.find((i) => i.provider === provider);
  const github = of('github');
  const vercel = of('vercel');
  const xai = of('xai');
  return (
    <>
      {github && <GithubSection integration={github} repositories={repositories.data} />}
      {vercel && <VercelSection integration={vercel} repositories={repositories.data} />}
      {xai && <XaiSection integration={xai} />}
    </>
  );
}
