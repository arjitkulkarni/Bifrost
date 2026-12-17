import { lazy, Suspense, type ReactNode } from 'react';
import { Building2, FlaskConical } from 'lucide-react';
import { Link, useNavigate } from 'react-router';
import { Button, Popover } from '@/components/ui';
import { useWorkspaceView, type LiveView } from '@/data/view';
import { cn } from '@/lib/cn';
import { useAuth } from './auth';
import { chooseSample } from './workspaceChoice';

const ResetWorkspace = lazy(() => import('./ResetWorkspace'));

/**
 * Always-visible statement of whose data is on the screen, and the way to the other workspace. The
 * dashed outline of the sample is the same mark the kit uses for results that do not exist yet.
 */
export function WorkspaceBadge() {
  const view = useWorkspaceView();
  return view.kind === 'live' ? <LiveBadge view={view} /> : <SampleBadge />;
}

function LiveBadge({ view }: { view: LiveView }) {
  const open = useOpenWorkspace();
  return (
    <Badge
      title="About this workspace"
      label={`${view.organizationName}: about this workspace`}
      icon={<Building2 aria-hidden />}
      text={<span className="max-w-36 truncate max-sm:sr-only">{view.organizationName}</span>}
    >
      <p className="font-semibold text-ink">{view.organizationName}</p>
      <p className="mt-2 text-[0.8125rem] leading-5 text-ink-4">
        These are the repositories, pull requests and decisions of your organisation. They come from
        the API, and everybody in the organisation sees the same.
      </p>
      <div className="mt-4 border-t border-line pt-4">
        <Button size="sm" icon={<FlaskConical aria-hidden />} onClick={() => open('sample')}>
          Open the sample workspace
        </Button>
        <p className="mt-2 text-[0.8125rem] leading-5 text-ink-muted">
          A made-up company where you can try anything without touching your own data.
        </p>
      </div>
    </Badge>
  );
}

function SampleBadge() {
  const { me } = useAuth();
  const open = useOpenWorkspace();
  const own = me?.memberships.find((m) => m.organizationId === me.activeOrganizationId);
  return (
    <Badge
      dashed
      title="About the sample workspace"
      label="Sample workspace: about this workspace"
      icon={<FlaskConical aria-hidden />}
      text={
        <span>
          Sample<span className="hidden sm:inline"> workspace</span>
        </span>
      }
    >
      <p className="font-semibold text-ink">You are looking at sample data</p>
      <p className="mt-2 text-[0.8125rem] leading-5 text-ink-4">
        A made-up company, prepared so that every screen has something to show. Its decisions are
        calculated in this browser, by the same scoring code the API uses.
      </p>
      <p className="mt-2 text-[0.8125rem] leading-5 text-ink-4">
        Change anything you like. It is saved in this browser only, and nobody else sees it.
      </p>
      <div className="mt-4 flex flex-wrap gap-2 border-t border-line pt-4">
        {me ? (
          <Button
            size="sm"
            variant="primary"
            icon={<Building2 aria-hidden />}
            onClick={() => open('own')}
          >
            Go to {own?.organizationName ?? 'your organisation'}
          </Button>
        ) : (
          <>
            <Button asChild size="sm" variant="primary">
              <Link to="/register">Create an account</Link>
            </Button>
            <Button asChild size="sm">
              <Link to="/login">Sign in</Link>
            </Button>
          </>
        )}
      </div>
      {!me && (
        <p className="mt-2 text-[0.8125rem] leading-5 text-ink-muted">
          With an account you get a workspace for your own repositories.
        </p>
      )}
      <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-line pt-3 text-[0.8125rem]">
        <Link to="/tryme" className="font-medium text-accent-fg underline-offset-4 hover:underline">
          Guided tour
        </Link>
        <Link
          to="/#built"
          className="font-medium text-accent-fg underline-offset-4 hover:underline"
        >
          Read what is built
        </Link>
        <Suspense>
          <ResetWorkspace />
        </Suspense>
      </div>
    </Badge>
  );
}

/** The two workspaces share no ids, so changing between them starts at the overview. */
function useOpenWorkspace() {
  const navigate = useNavigate();
  return (which: 'sample' | 'own') => {
    chooseSample(which === 'sample');
    void navigate('/app');
  };
}

function Badge({
  title,
  label,
  icon,
  text,
  dashed = false,
  children,
}: {
  title: string;
  label: string;
  icon: ReactNode;
  text: ReactNode;
  dashed?: boolean;
  children: ReactNode;
}) {
  return (
    <Popover
      label={title}
      className="w-[22rem]"
      trigger={
        <button
          type="button"
          aria-label={label}
          className={cn(
            'flex h-8 min-w-8 shrink-0 items-center justify-center gap-1.5 rounded-md border border-(--ui-control-line) px-2 text-[0.8125rem] text-ink-muted [&_svg]:size-3.5 [&_svg]:shrink-0',
            'transition-colors duration-150 hover:border-(--ui-control-line-hover) hover:text-ink data-[state=open]:border-(--ui-control-line-hover) data-[state=open]:text-ink',
            dashed && 'border-dashed',
          )}
        >
          {icon}
          {text}
        </button>
      }
    >
      {children}
    </Popover>
  );
}
