import { createContext, useContext, type ReactNode } from 'react';
import { useSampleActor, type Actor } from './actor';

/**
 * Which workspace the screens show: the sample in this browser, or the organisation the visitor is
 * signed in to. Screens call the same hooks for both. Each hook in data/hooks names where its
 * answer comes from in either case.
 */

/** The first part of every query key that belongs to a real organisation. */
export const LIVE_ROOT = 'live';

export interface LiveView {
  kind: 'live';
  organizationId: string;
  organizationName: string;
  /** The signed-in person with their role in this organisation. */
  actor: Actor;
}
export type WorkspaceView = { kind: 'sample' } | LiveView;

export const SAMPLE_VIEW: WorkspaceView = { kind: 'sample' };

const ViewContext = createContext<WorkspaceView>(SAMPLE_VIEW);

/** Set by the app shell. Without it, everything below reads the sample workspace. */
export function WorkspaceViewProvider({
  view,
  children,
}: {
  view: WorkspaceView;
  children: ReactNode;
}) {
  return <ViewContext value={view}>{children}</ViewContext>;
}

export const useWorkspaceView = (): WorkspaceView => useContext(ViewContext);

export const useIsLive = (): boolean => useWorkspaceView().kind === 'live';

/** Who the next change will be recorded as, and the role that decides what they may do. */
export function useActingUser(): Actor {
  const view = useWorkspaceView();
  const sample = useSampleActor();
  return view.kind === 'live' ? view.actor : sample;
}
