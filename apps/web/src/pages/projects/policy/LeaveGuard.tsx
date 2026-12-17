import { useEffect, useRef } from 'react';
import { useBlocker } from 'react-router';
import { ConfirmDialog } from '@/components/ui';

/** Asks before an unsaved draft is lost. Tabs and filters only change the query, so they pass. */
export function LeaveGuard({ active }: { active: boolean }) {
  const leaving = useRef(false);
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) =>
      active && currentLocation.pathname !== nextLocation.pathname,
  );

  useEffect(() => {
    if (!active) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [active]);

  return (
    <ConfirmDialog
      open={blocker.state === 'blocked'}
      onOpenChange={(open) => {
        if (open || leaving.current) return;
        blocker.reset?.();
      }}
      title="Leave without saving the policy?"
      description="Your changes to the risk policy have not been saved. Leaving this page discards them."
      confirmLabel="Discard and leave"
      cancelLabel="Keep editing"
      onConfirm={() => {
        leaving.current = true;
        blocker.proceed?.();
      }}
    />
  );
}
