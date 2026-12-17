import { ErrorState, Skeleton } from '@/components/ui';
import { useIsLive, useOrganization } from '@/data/hooks';
import { SourceNote } from '../SourceNote';
import { OrganisationForm } from './OrganisationForm';

export function OrganisationTab() {
  const live = useIsLive();
  const organization = useOrganization();
  if (organization.isError) {
    return (
      <ErrorState
        title="Could not load the organisation"
        error={organization.error}
        onRetry={() => void organization.refetch()}
      />
    );
  }
  if (!organization.data) {
    return (
      <div aria-busy className="space-y-6">
        <Skeleton className="h-32" />
        <Skeleton className="h-56" />
      </div>
    );
  }
  return (
    <>
      {!live && (
        <SourceNote kind="sample" className="mb-7">
          organisation, saved in this browser. You can change everything, but nothing is deleted
          when the time is up and no model writes an explanation here.
        </SourceNote>
      )}
      <OrganisationForm organization={organization.data} />
    </>
  );
}
