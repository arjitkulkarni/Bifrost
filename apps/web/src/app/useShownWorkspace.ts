import { useEffect, useMemo } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { SAMPLE_VIEW, type WorkspaceView } from '@/data/view';
import { useAuth } from './auth';
import { authHref } from './redirect';
import { chooseSample, useSampleChoice, withoutSampleParam } from './workspaceChoice';

/** What the pages under /app have to show for this visitor, right now. */
export type ShownWorkspace =
  | { kind: 'workspace'; view: WorkspaceView; /** Changes with the data's owner. */ key: string }
  /** The session is being checked. Showing the sample until then would look like lost data. */
  | { kind: 'checking' }
  /** There may be a session, but nobody can say whose while the API does not answer. */
  | { kind: 'unreachable' }
  | { kind: 'leave'; to: string };

export function useShownWorkspace(): ShownWorkspace {
  const { status, me, unreachable, ended, acknowledgeEnd } = useAuth();
  const { pathname, search } = useLocation();
  const asked = useSampleParam();
  const sample = useSampleChoice() || asked;

  // Looking at the sample, nobody has to be told that a session ended.
  useEffect(() => {
    if (sample && ended) acknowledgeEnd();
  }, [sample, ended, acknowledgeEnd]);

  const live = useMemo<WorkspaceView | null>(() => {
    if (!me) return null;
    const { id, name, email } = me.user;
    const membership = me.memberships.find((m) => m.organizationId === me.activeOrganizationId);
    return {
      kind: 'live',
      organizationId: me.activeOrganizationId,
      organizationName: membership?.organizationName ?? 'Your organisation',
      actor: { id, name, email, role: me.role, sample: false },
    };
  }, [me]);

  if (sample) return { kind: 'workspace', view: SAMPLE_VIEW, key: 'sample' };
  if (status === 'loading') return { kind: 'checking' };
  if (me && live)
    return { kind: 'workspace', view: live, key: `${me.user.id}:${me.activeOrganizationId}` };
  if (ended)
    return {
      kind: 'leave',
      to: ended === 'expired' ? authHref('/login', pathname + search) : '/login',
    };
  if (unreachable) return { kind: 'unreachable' };
  return { kind: 'workspace', view: SAMPLE_VIEW, key: 'sample' };
}

/** Turns ?workspace=sample into the choice of this tab, and takes it out of the address. */
function useSampleParam(): boolean {
  const { pathname, search, hash, state } = useLocation();
  const navigate = useNavigate();
  const rest = withoutSampleParam(search);
  useEffect(() => {
    if (rest === null) return;
    chooseSample(true);
    void navigate(
      { pathname, search: rest, hash },
      { replace: true, state: state as unknown, preventScrollReset: true },
    );
  }, [rest, navigate, pathname, hash, state]);
  return rest !== null;
}
