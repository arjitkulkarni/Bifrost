import { Link2, Lock } from 'lucide-react';
import { Link } from 'react-router';
import { RoleNote, useIsAdmin } from '@/components/domain/permissions';
import { Button, EmptyState, ErrorState, PageHeader, Skeleton } from '@/components/ui';
import { useAuditChain } from '@/data/hooks';
import { ChainWorkbench } from './ChainWorkbench';

export default function AuditPage() {
  const isAdmin = useIsAdmin();
  return (
    <>
      <PageHeader
        title="Audit log"
        description="Who changed what, and when. Every entry is hashed together with the hash of the entry before it, so changing an old one breaks the chain."
      />
      {/* Nothing is asked for before the role is known to be enough: the API would only refuse. */}
      {isAdmin ? <TheLog /> : <ForAdmins />}
    </>
  );
}

function TheLog() {
  const chain = useAuditChain();
  if (chain.isError) {
    return (
      <ErrorState
        title="Could not load the audit log"
        error={chain.error}
        onRetry={() => void chain.refetch()}
      />
    );
  }
  if (!chain.data) {
    return (
      <div aria-busy className="space-y-6">
        <Skeleton className="h-16 w-2/3" />
        <Skeleton className="h-80" />
        <Skeleton className="h-64" />
      </div>
    );
  }
  if (chain.data.entries.length === 0) {
    return (
      <EmptyState
        icon={<Link2 aria-hidden />}
        title="Nothing has been recorded yet"
        description="The first entry is written when somebody changes something in this workspace."
      />
    );
  }
  return <ChainWorkbench {...chain.data} />;
}

function ForAdmins() {
  return (
    <div className="border-t border-line">
      <EmptyState
        icon={<Lock aria-hidden />}
        title="The audit log is for admins"
        description={
          <>
            <p>
              It records who signed in and from which address, and everything that was changed in
              the organisation. What happened to one pull request is also in the timeline of its
              report, which everybody can read.
            </p>
            <RoleNote className="mt-3 justify-center" what="Reading the audit log" />
          </>
        }
        action={
          <Button asChild>
            <Link to="/app/pull-requests">Open pull requests</Link>
          </Button>
        }
      />
    </div>
  );
}
