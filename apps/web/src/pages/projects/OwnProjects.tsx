import { Building2 } from 'lucide-react';
import { Link, useNavigate } from 'react-router';
import { useAuth } from '@/app/auth';
import { authHref } from '@/app/redirect';
import { chooseSample } from '@/app/workspaceChoice';
import { Button } from '@/components/ui';

const PROJECTS = '/app/projects';

/**
 * From a project of the sample to the place where real repositories can be connected: the projects
 * of the own organisation, or the account that comes with one.
 */
export function OwnProjects() {
  const { me } = useAuth();
  const navigate = useNavigate();
  if (me) {
    const own = me.memberships.find((m) => m.organizationId === me.activeOrganizationId);
    return (
      <Button
        size="sm"
        icon={<Building2 aria-hidden />}
        onClick={() => {
          // First the page, because this project does not exist in the other workspace.
          void navigate(PROJECTS);
          chooseSample(false);
        }}
      >
        Open {own?.organizationName ?? 'your organisation'}
      </Button>
    );
  }
  return (
    <>
      <Button asChild size="sm" variant="primary">
        <Link to={authHref('/register', PROJECTS)}>Create an account</Link>
      </Button>
      <Button asChild size="sm">
        <Link to={authHref('/login', PROJECTS)}>Sign in</Link>
      </Button>
    </>
  );
}
