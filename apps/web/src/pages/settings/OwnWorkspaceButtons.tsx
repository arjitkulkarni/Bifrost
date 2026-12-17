import { Building2 } from 'lucide-react';
import { Link, useLocation } from 'react-router';
import { useAuth } from '@/app/auth';
import { authHref } from '@/app/redirect';
import { chooseSample } from '@/app/workspaceChoice';
import { Button } from '@/components/ui';

/**
 * The way from a page of the sample to the same page with real data: into the own organisation,
 * or to the account that comes with one. Unlike a report, these pages exist in both workspaces, so
 * nobody has to start again at the overview.
 */
export function OwnWorkspaceButtons() {
  const { me } = useAuth();
  const { pathname, search } = useLocation();
  if (me) {
    const own = me.memberships.find((m) => m.organizationId === me.activeOrganizationId);
    return (
      <Button size="sm" icon={<Building2 aria-hidden />} onClick={() => chooseSample(false)}>
        Open {own?.organizationName ?? 'your organisation'}
      </Button>
    );
  }
  const from = pathname + search;
  return (
    <>
      <Button asChild size="sm" variant="primary">
        <Link to={authHref('/register', from)}>Create an account</Link>
      </Button>
      <Button asChild size="sm">
        <Link to={authHref('/login', from)}>Sign in</Link>
      </Button>
    </>
  );
}
