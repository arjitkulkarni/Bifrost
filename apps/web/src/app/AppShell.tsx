import { lazy, Suspense, useEffect, useRef } from 'react';
import { RotateCw, Unplug } from 'lucide-react';
import { Navigate, Outlet, useNavigate } from 'react-router';
import { Button, Skeleton } from '@/components/ui';
import { setActingUser } from '@/data/actor';
import { useUnansweredRefresh } from '@/data/unanswered';
import { SAMPLE_VIEW, WorkspaceViewProvider } from '@/data/view';
import { useTour } from '@/tour/session';
import { useAuth } from './auth';
import { NavList } from './NavList';
import { TopBar } from './TopBar';
import { useShownWorkspace, type ShownWorkspace } from './useShownWorkspace';
import { chooseSample } from './workspaceChoice';

const TourLayer = lazy(() => import('@/tour/TourLayer'));

/**
 * Frame around every /app page: left rail (a drawer below 1024px), top bar, content. It also
 * decides which workspace the pages read, see useShownWorkspace.
 *
 * The window itself scrolls and the rail and bar are sticky, so scroll restoration, browser find
 * and mobile address bars behave as on any page. Pages render inside a padded, width-limited
 * <main> and only need to bring their own PageHeader.
 */
export default function AppShell() {
  const shown = useShownWorkspace();
  useSampleIdentity();
  useLeaveOldAddress(shown);
  const touring = useTour() !== null;
  if (shown.kind === 'leave') return <Navigate to={shown.to} replace />;

  return (
    <WorkspaceViewProvider view={shown.kind === 'workspace' ? shown.view : SAMPLE_VIEW}>
      <div className="min-h-dvh lg:grid lg:grid-cols-[14.5rem_minmax(0,1fr)]">
        <a
          href="#main"
          className="fixed top-2 left-2 z-50 -translate-y-16 rounded-md bg-ink px-3 py-2 text-sm font-medium text-surface focus-visible:translate-y-0"
        >
          Skip to content
        </a>
        <aside className="sticky top-0 hidden h-dvh border-r border-line lg:block">
          <NavList />
        </aside>
        <div className="flex min-w-0 flex-col">
          <TopBar ready={shown.kind === 'workspace'} />
          <OutOfDate />
          <main
            id="main"
            tabIndex={-1}
            className="mx-auto w-full max-w-[84rem] flex-1 scroll-mt-16 px-4 pt-6 pb-16 outline-none sm:px-6 lg:px-8 lg:pt-8"
          >
            {shown.kind === 'checking' ? (
              <Checking />
            ) : shown.kind === 'unreachable' ? (
              <Unreachable />
            ) : (
              // A new owner of the data is a new page: filters, open rows and drafts stay behind.
              <Outlet key={shown.key} />
            )}
          </main>
        </div>
      </div>
      {touring && shown.kind === 'workspace' && shown.view.kind !== 'live' && (
        <Suspense>
          <TourLayer />
        </Suspense>
      )}
    </WorkspaceViewProvider>
  );
}

/**
 * In the sample a signed-in person acts under their own name, and as its owner whatever their role
 * is in their organisation: everything there is meant to be tried.
 */
function useSampleIdentity() {
  const { me } = useAuth();
  useEffect(() => {
    setActingUser(me && { ...me.user, role: 'owner' });
  }, [me]);
}

/** The ids in the address belong to one organisation, so another one starts at its overview. */
function useLeaveOldAddress(shown: ShownWorkspace) {
  const navigate = useNavigate();
  const owner = shown.kind === 'workspace' && shown.view.kind === 'live' ? shown.key : null;
  const before = useRef(owner);
  useEffect(() => {
    if (owner === null) return;
    const changed = before.current !== null && before.current !== owner;
    before.current = owner;
    if (changed) void navigate('/app', { replace: true });
  }, [owner, navigate]);
}

/** The pages keep the last answer on screen when a refresh fails, so somebody has to say so. */
function OutOfDate() {
  const unanswered = useUnansweredRefresh();
  return (
    <div role="status">
      {unanswered && (
        <p className="flex items-center gap-2 border-b border-line bg-warning-tint px-4 py-2 text-sm text-warning-fg sm:px-6 lg:px-8">
          <Unplug aria-hidden className="size-4 shrink-0" />
          The API is not answering. This page may be out of date until it does.
        </p>
      )}
    </div>
  );
}

const Checking = () => (
  <div role="status" aria-busy>
    <span className="sr-only">Checking your session</span>
    <Skeleton className="h-9 w-64 max-w-full" />
    <Skeleton className="mt-3 h-5 w-96 max-w-full" />
    <Skeleton className="mt-8 h-80 rounded-xl" />
  </div>
);

function Unreachable() {
  const { refresh } = useAuth();
  return (
    <div className="mx-auto max-w-xl py-16">
      <h1 className="display-title text-[2rem]">The API is not answering</h1>
      <p className="mt-3 text-ink-4">
        You may still be signed in, but that cannot be checked right now, so your workspace cannot
        be shown. The sample workspace runs in this browser and works without the API.
      </p>
      <div className="mt-6 flex flex-wrap gap-2">
        <Button variant="primary" icon={<RotateCw aria-hidden />} onClick={() => void refresh()}>
          Try again
        </Button>
        <Button onClick={() => chooseSample(true)}>Open the sample workspace</Button>
      </div>
    </div>
  );
}
